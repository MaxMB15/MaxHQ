// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What was said in every conversation on this device, indexed so a search
//! doesn't read their transcripts. It's a database of its own, `search.db`
//! in the data dir: a write to it never holds up `maxd`'s own database,
//! and it can be thrown away, since all it holds can be read again. One
//! thread writes it, from what the manager hands over, so nothing an agent
//! does waits for it. Each search reads it through a connection of its own.
//!
//! A message is kept as its row shows it, with its secrets masked, and a
//! search goes through all of them. What was said is a small part of a
//! transcript, so for two gigabytes of them that takes about a tenth of a
//! second. A full-text index would save some of it, but its writes cost
//! more, its file is bigger, and it misses short words or parts of words.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use maxhq_core::conversation_find::{self, Query};
use maxhq_core::db::{self, OpenError};
use maxhq_protocol::conversations::{
    ConversationHit, ConversationSearch, Fit, Speaker, MAX_HITS, MAX_HITS_PER_AGENT,
};
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemId, TimelineItem};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Transaction};
use rusqlite_migration::{Migrations, M};
use tokio::sync::oneshot;
use tracing::{info, warn};

/// The index's file name in the data dir.
pub const FILE: &str = "search.db";

/// The most bytes of messages the index keeps. Past it the oldest go. It
/// bounds how long a search takes as well as the file.
const LIMIT: u64 = 128 << 20;

/// How long a search looks through the messages before it answers with the
/// best so far, on a device too busy to finish.
const LOOK_FOR: Duration = Duration::from_secs(2);

/// How many messages one transaction writes at most.
const BATCH: usize = 2000;

/// Every schema change, oldest first. One that changes how a message is
/// read or folded empties `talks` and `said`, so everything is read again.
fn migrations() -> Migrations<'static> {
    Migrations::new(vec![
        // talks: each conversation, with whether it's in whole and its
        // messages come in as they're said, or else how its transcript was
        // when it was read. said: each message, with a hash of its source,
        // which tells whether it changed, and the text its row shows. Both
        // go with the agent, and the oldest messages past the limit.
        // facts: one row, the bytes of every text and when the newest
        // message the limit dropped was from.
        M::up(
            "CREATE TABLE talks (
                 id INTEGER PRIMARY KEY,
                 agent TEXT NOT NULL UNIQUE,
                 live INTEGER NOT NULL DEFAULT 0,
                 bytes INTEGER,
                 changed INTEGER
             );
             CREATE TABLE said (
                 id INTEGER PRIMARY KEY,
                 talk INTEGER NOT NULL REFERENCES talks (id),
                 item TEXT NOT NULL,
                 at INTEGER NOT NULL,
                 by_you INTEGER NOT NULL,
                 source INTEGER NOT NULL,
                 text TEXT NOT NULL,
                 UNIQUE (talk, item)
             );
             CREATE INDEX said_by_time ON said (at);
             CREATE TABLE facts (
                 id INTEGER PRIMARY KEY CHECK (id = 0),
                 bytes INTEGER NOT NULL,
                 dropped_to INTEGER NOT NULL
             );
             INSERT INTO facts VALUES (0, 0, 0);",
        ),
    ])
}

/// How a transcript was when it was read: its length and when it last
/// changed. One that differs is read again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    /// Its length in bytes.
    pub bytes: u64,
    /// When it last changed, in milliseconds.
    pub changed: u64,
}

impl Stamp {
    /// The stamp of the file at `path`, or none when it can't be looked at.
    pub fn of(path: &Path) -> Option<Self> {
        let facts = std::fs::metadata(path).ok()?;
        let changed = facts.modified().ok()?;
        let since = changed.duration_since(std::time::UNIX_EPOCH).ok()?;
        Some(Self {
            bytes: facts.len(),
            changed: u64::try_from(since.as_millis()).ok()?,
        })
    }
}

/// A message to index, as the CLI wrote it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    item: ItemId,
    at: Option<Timestamp>,
    by: Speaker,
    text: String,
}

/// The messages among `items`, which come oldest first. One whose CLI
/// didn't say when it was written takes the time of the one before it.
pub fn lines<'a>(items: impl IntoIterator<Item = &'a TimelineItem>) -> Vec<Line> {
    let mut last = None;
    items
        .into_iter()
        .filter_map(|item| {
            last = item.started_at.or(item.completed_at).or(last);
            let said = conversation_find::said(item)?;
            Some(Line {
                item: item.id.clone(),
                at: last,
                by: said.by,
                text: said.text.to_owned(),
            })
        })
        .collect()
}

/// What the index's thread is told.
enum Feed {
    /// Messages that are new or may have changed.
    Put(AgentId, Vec<Line>),
    /// Messages that went.
    Drop(AgentId, Vec<ItemId>),
    /// A conversation is in whole. With every item it has now, the others
    /// go. The stamp is of the transcript it was read from, or none for a
    /// conversation whose messages come in as they're said.
    Whole(AgentId, Option<HashSet<ItemId>>, Option<Stamp>),
    /// The agent was deleted or went to another device.
    Forget(AgentId),
    /// Every lead agent there is, so the other conversations go.
    Only(HashSet<AgentId>),
    /// Answers once everything before it is in.
    Flush(oneshot::Sender<()>),
}

/// The index, which clones share. Its thread ends with the last of them.
#[derive(Clone)]
pub struct Index {
    path: PathBuf,
    /// None when the index couldn't be opened.
    feed: Option<mpsc::Sender<Feed>>,
    /// The conversations that are in whole, with each new message coming
    /// in as it's said.
    live: Arc<Mutex<HashSet<AgentId>>>,
}

impl Index {
    /// Opens the index at `path`, or makes it anew when it can't be read,
    /// and starts its thread. `maxd` runs without one that can't be made.
    pub fn open(path: PathBuf) -> Self {
        Self::limited(path, LIMIT)
    }

    /// Like [`Index::open`], keeping at most `limit` bytes of messages.
    fn limited(path: PathBuf, limit: u64) -> Self {
        let opened = Writer::open(&path, limit).or_else(|err| {
            warn!(%err, "couldn't open the search index, so maxd makes it anew");
            remove(&path);
            Writer::open(&path, limit)
        });
        let (feed, live) = match opened {
            Ok((writer, live)) => {
                let (tx, rx) = mpsc::channel();
                let started = thread::Builder::new()
                    .name("search-index".into())
                    .spawn(move || writer.run(&rx));
                match started {
                    Ok(_) => (Some(tx), live),
                    Err(err) => {
                        warn!(%err, "couldn't start the search index's thread");
                        (None, live)
                    }
                }
            }
            Err(err) => {
                warn!(%err, "couldn't make the search index");
                (None, HashSet::new())
            }
        };
        Self {
            path,
            feed,
            live: Arc::new(Mutex::new(live)),
        }
    }

    fn send(&self, feed: Feed) {
        if let Some(tx) = &self.feed {
            let _ = tx.send(feed);
        }
    }

    fn live(&self) -> std::sync::MutexGuard<'_, HashSet<AgentId>> {
        self.live.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether the conversation is in whole, and stays so as each message
    /// is put in.
    pub fn is_live(&self, agent: AgentId) -> bool {
        self.live().contains(&agent)
    }

    /// Takes in messages that are new or may have changed.
    pub fn put(&self, agent: AgentId, lines: Vec<Line>) {
        if !lines.is_empty() {
            self.send(Feed::Put(agent, lines));
        }
    }

    /// Drops messages that went.
    pub fn drop_items(&self, agent: AgentId, items: Vec<ItemId>) {
        self.send(Feed::Drop(agent, items));
    }

    /// Says that everything said so far is in, and that each new message
    /// is put in as it's said. With `items` the conversation has only
    /// those.
    pub fn whole(&self, agent: AgentId, items: Option<HashSet<ItemId>>) {
        self.live().insert(agent);
        self.send(Feed::Whole(agent, items, None));
    }

    /// Says that a conversation read from a transcript has only `items`,
    /// and how the transcript was.
    pub fn read(&self, agent: AgentId, items: HashSet<ItemId>, stamp: Stamp) {
        self.live().remove(&agent);
        self.send(Feed::Whole(agent, Some(items), Some(stamp)));
    }

    /// Forgets a conversation.
    pub fn forget(&self, agent: AgentId) {
        self.live().remove(&agent);
        self.send(Feed::Forget(agent));
    }

    /// Forgets every conversation but those of `agents`.
    pub fn keep_only(&self, agents: HashSet<AgentId>) {
        self.live().retain(|agent| agents.contains(agent));
        self.send(Feed::Only(agents));
    }

    /// Finishes once what was handed over before is in.
    pub async fn flushed(&self) {
        let (tx, rx) = oneshot::channel();
        self.send(Feed::Flush(tx));
        let _ = rx.await;
    }

    /// A connection that only reads.
    fn reader(&self) -> rusqlite::Result<Connection> {
        let conn = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(Duration::from_secs(1))?;
        Ok(conn)
    }

    /// How each conversation's transcript was when it was read, or none
    /// for one whose messages come in as they're said. It blocks.
    pub fn stamps(&self) -> rusqlite::Result<HashMap<AgentId, Option<Stamp>>> {
        let conn = self.reader()?;
        let mut query = conn.prepare("SELECT agent, bytes, changed FROM talks")?;
        let rows = query.query_map([], |row| {
            let stamp = match (row.get::<_, Option<i64>>(1)?, row.get::<_, Option<i64>>(2)?) {
                (Some(bytes), Some(changed)) => Some(Stamp {
                    bytes: bytes as u64,
                    changed: changed as u64,
                }),
                _ => None,
            };
            Ok((row.get::<_, String>(0)?, stamp))
        })?;
        let mut stamps = HashMap::new();
        for row in rows {
            let (agent, stamp) = row?;
            if let Ok(agent) = agent.parse() {
                stamps.insert(agent, stamp);
            }
        }
        Ok(stamps)
    }

    /// Searches the conversations of `agents`. It blocks, and ends early
    /// once `stop` is set.
    pub fn search(
        &self,
        query: &Query,
        agents: &HashSet<AgentId>,
        stop: &AtomicBool,
    ) -> rusqlite::Result<ConversationSearch> {
        let conn = self.reader()?;
        // Messages change and go while it looks, so all of it reads the index
        // as it was at one moment. Otherwise one that matched may be gone
        // once its text is read.
        let moment = conn.unchecked_transaction()?;
        look(&moment, query, agents, stop)
    }
}

/// What a search answers when a newer one stopped it.
pub fn replaced() -> ConversationSearch {
    ConversationSearch {
        replaced: true,
        ..ConversationSearch::default()
    }
}

/// A message that matches, before its excerpt is made.
struct Match {
    fit: Fit,
    at: i64,
    id: i64,
    agent: AgentId,
}

/// Goes through every message, the last one indexed first, and gives the
/// best matches.
fn look(
    conn: &Connection,
    query: &Query,
    agents: &HashSet<AgentId>,
    stop: &AtomicBool,
) -> rusqlite::Result<ConversationSearch> {
    let start = Instant::now();
    let mut talks: HashMap<i64, AgentId> = HashMap::new();
    let mut rows = conn.prepare("SELECT id, agent FROM talks")?;
    let mut rows = rows.query([])?;
    while let Some(row) = rows.next()? {
        if let Ok(agent) = row.get_ref(1)?.as_str()?.parse()
            && agents.contains(&agent)
        {
            talks.insert(row.get(0)?, agent);
        }
    }
    let mut more = false;
    let mut matches: Vec<Match> = Vec::new();
    let mut said = conn.prepare("SELECT id, talk, at, text FROM said ORDER BY id DESC")?;
    let mut said = said.query([])?;
    while let Some(row) = said.next()? {
        if stop.load(Ordering::Relaxed) {
            return Ok(replaced());
        }
        if start.elapsed() > LOOK_FOR {
            more = true;
            break;
        }
        let Some(agent) = talks.get(&row.get(1)?) else {
            continue;
        };
        // One that can't be read, as in a damaged file, leaves out only itself.
        let Ok(text) = row.get_ref(3)?.as_str() else {
            continue;
        };
        if let Some(fit) = query.fit(&conversation_find::fold(text)) {
            matches.push(Match {
                fit,
                at: row.get(2)?,
                id: row.get(0)?,
                agent: *agent,
            });
        }
    }
    matches.sort_unstable_by_key(|found| Reverse((found.fit, found.at, found.id)));
    let mut given: HashMap<AgentId, usize> = HashMap::new();
    let mut hits = Vec::new();
    for found in matches {
        let of = given.entry(found.agent).or_default();
        if *of == MAX_HITS_PER_AGENT || hits.len() == MAX_HITS {
            more = true;
            continue;
        }
        if let Some(hit) = hit(conn, query, &found)? {
            *of += 1;
            hits.push(hit);
        }
    }
    let dropped_to: i64 = conn.query_row("SELECT dropped_to FROM facts", [], |row| row.get(0))?;
    Ok(ConversationSearch {
        hits,
        more,
        older_left_out: dropped_to > 0,
        ..ConversationSearch::default()
    })
}

/// A match with its excerpt.
fn hit(
    conn: &Connection,
    query: &Query,
    found: &Match,
) -> rusqlite::Result<Option<ConversationHit>> {
    let mut row = conn.prepare_cached("SELECT item, by_you, text FROM said WHERE id = ?1")?;
    row.query_row([found.id], |row| {
        let Some(excerpt) = query.excerpt(row.get_ref(2)?.as_str()?) else {
            return Ok(None);
        };
        Ok(Some(ConversationHit {
            agent: found.agent,
            item: ItemId(row.get(0)?),
            at: (found.at > 0).then_some(Timestamp(found.at as u64)),
            by: if row.get(1)? {
                Speaker::User
            } else {
                Speaker::Agent
            },
            fit: found.fit,
            excerpt: excerpt.spans,
            text: excerpt.text,
            position: excerpt.position,
        }))
    })
}

/// Removes the index at `path` with its log.
fn remove(path: &Path) {
    for end in ["", "-wal", "-shm"] {
        let mut name = path.as_os_str().to_owned();
        name.push(end);
        let _ = std::fs::remove_file(PathBuf::from(name));
    }
}

/// A hash of a message's source, which tells whether it changed.
fn source_of(line: &Line) -> i64 {
    let mut hasher = DefaultHasher::new();
    (line.by == Speaker::User, &line.text).hash(&mut hasher);
    hasher.finish() as i64
}

/// What the index's thread keeps.
struct Writer {
    conn: Connection,
    /// The most bytes of messages to keep.
    limit: u64,
    /// The bytes of the messages kept.
    bytes: u64,
    /// When the newest message the limit dropped was from. None from
    /// before then comes back.
    dropped_to: i64,
}

impl Writer {
    /// Opens the index, and gives the conversations that are in whole.
    fn open(path: &Path, limit: u64) -> Result<(Self, HashSet<AgentId>), OpenError> {
        let conn = db::open(path, &migrations())?;
        // What's deleted leaves the file, not only the index.
        conn.pragma_update(None, "secure_delete", "ON")?;
        let (bytes, dropped_to) =
            conn.query_row("SELECT bytes, dropped_to FROM facts", [], |row| {
                Ok((row.get::<_, i64>(0)? as u64, row.get(1)?))
            })?;
        let mut live = HashSet::new();
        {
            let mut talks = conn.prepare("SELECT agent FROM talks WHERE live")?;
            let talks = talks.query_map([], |row| row.get::<_, String>(0))?;
            for agent in talks {
                live.extend(agent?.parse::<AgentId>());
            }
        }
        let writer = Self {
            conn,
            limit,
            bytes,
            dropped_to,
        };
        Ok((writer, live))
    }

    /// Takes in what comes until every [`Index`] is gone.
    fn run(mut self, rx: &mpsc::Receiver<Feed>) {
        while let Ok(feed) = rx.recv() {
            if let Err(err) = self.take(feed) {
                warn!(%err, "couldn't write to the search index");
            }
        }
    }

    fn take(&mut self, feed: Feed) -> rusqlite::Result<()> {
        match feed {
            Feed::Put(agent, lines) => {
                for lines in lines.chunks(BATCH) {
                    self.write(|tx, facts| put(tx, facts, agent, lines))?;
                }
                if self.bytes > self.limit {
                    self.make_room()?;
                }
                Ok(())
            }
            Feed::Drop(agent, items) => self.write(|tx, facts| {
                let Some(talk) = talk_of(tx, agent)? else {
                    return Ok(());
                };
                let mut find =
                    tx.prepare_cached("SELECT id FROM said WHERE talk = ?1 AND item = ?2")?;
                for item in items {
                    let id = find.query_row(params![talk, item.0], |row| row.get(0));
                    if let Some(id) = id.optional()? {
                        remove_message(tx, facts, id)?;
                    }
                }
                Ok(())
            }),
            Feed::Whole(agent, items, stamp) => {
                self.write(|tx, facts| whole(tx, facts, agent, items.as_ref(), stamp))
            }
            Feed::Forget(agent) => self.write(|tx, facts| forget(tx, facts, agent)),
            Feed::Only(agents) => self.write(|tx, facts| {
                let known: Vec<String> = tx
                    .prepare("SELECT agent FROM talks")?
                    .query_map([], |row| row.get(0))?
                    .collect::<Result<_, _>>()?;
                for agent in known.iter().filter_map(|agent| agent.parse().ok()) {
                    if !agents.contains(&agent) {
                        forget(tx, facts, agent)?;
                    }
                }
                Ok(())
            }),
            Feed::Flush(done) => {
                let _ = done.send(());
                Ok(())
            }
        }
    }

    /// Runs `write` in a transaction, keeping the facts with it.
    fn write(
        &mut self,
        write: impl FnOnce(&Transaction<'_>, &mut Facts) -> rusqlite::Result<()>,
    ) -> rusqlite::Result<()> {
        let mut facts = Facts {
            bytes: self.bytes,
            dropped_to: self.dropped_to,
        };
        let tx = self.conn.transaction()?;
        write(&tx, &mut facts)?;
        if (facts.bytes, facts.dropped_to) != (self.bytes, self.dropped_to) {
            tx.execute(
                "UPDATE facts SET bytes = ?1, dropped_to = ?2",
                params![facts.bytes as i64, facts.dropped_to],
            )?;
        }
        tx.commit()?;
        self.bytes = facts.bytes;
        self.dropped_to = facts.dropped_to;
        Ok(())
    }

    /// Drops the oldest messages until there's room for more, so the next
    /// few don't each need some dropped.
    fn make_room(&mut self) -> rusqlite::Result<()> {
        let keep = self.limit - self.limit / 16;
        while self.bytes > keep {
            self.write(|tx, facts| {
                let oldest: Vec<(i64, i64)> = tx
                    .prepare("SELECT id, at FROM said ORDER BY at, id LIMIT ?1")?
                    .query_map([BATCH as i64], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<Result<_, _>>()?;
                for (id, at) in oldest {
                    if facts.bytes <= keep {
                        break;
                    }
                    remove_message(tx, facts, id)?;
                    facts.dropped_to = facts.dropped_to.max(at);
                }
                Ok(())
            })?;
        }
        info!("dropped the oldest messages from the search index, past what it keeps");
        Ok(())
    }
}

/// The `facts` row while a transaction changes it.
struct Facts {
    bytes: u64,
    dropped_to: i64,
}

/// A conversation's row, if it has one.
fn talk_of(tx: &Transaction<'_>, agent: AgentId) -> rusqlite::Result<Option<i64>> {
    tx.prepare_cached("SELECT id FROM talks WHERE agent = ?1")?
        .query_row([agent.to_string()], |row| row.get(0))
        .optional()
}

/// A conversation's row, made if it has none.
fn talk_for(tx: &Transaction<'_>, agent: AgentId) -> rusqlite::Result<i64> {
    if let Some(talk) = talk_of(tx, agent)? {
        return Ok(talk);
    }
    tx.execute("INSERT INTO talks (agent) VALUES (?1)", [agent.to_string()])?;
    Ok(tx.last_insert_rowid())
}

/// Takes in a conversation's messages, leaving those it has as they are.
fn put(
    tx: &Transaction<'_>,
    facts: &mut Facts,
    agent: AgentId,
    lines: &[Line],
) -> rusqlite::Result<()> {
    let talk = talk_for(tx, agent)?;
    let mut find =
        tx.prepare_cached("SELECT id, source FROM said WHERE talk = ?1 AND item = ?2")?;
    let mut newest = tx.prepare_cached("SELECT max(at) FROM said WHERE talk = ?1")?;
    for line in lines {
        let source = source_of(line);
        let known: Option<(i64, i64)> = find
            .query_row(params![talk, line.item.0], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        if known.is_some_and(|(_, was)| was == source) {
            continue;
        }
        let at = match line.at {
            Some(at) => i64::try_from(at.0).unwrap_or(i64::MAX),
            None => newest
                .query_row([talk], |row| row.get::<_, Option<i64>>(0))?
                .unwrap_or(0),
        };
        if let Some((id, _)) = known {
            remove_message(tx, facts, id)?;
        }
        if facts.dropped_to > 0 && at <= facts.dropped_to {
            continue;
        }
        let text = conversation_find::shown(conversation_find::Said {
            by: line.by,
            text: &line.text,
        });
        tx.prepare_cached(
            "INSERT INTO said (talk, item, at, by_you, source, text) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?
        .execute(params![
            talk,
            line.item.0,
            at,
            line.by == Speaker::User,
            source,
            text
        ])?;
        facts.bytes += text.len() as u64;
    }
    Ok(())
}

/// Drops the messages a conversation no longer has, and notes how its
/// transcript was.
fn whole(
    tx: &Transaction<'_>,
    facts: &mut Facts,
    agent: AgentId,
    items: Option<&HashSet<ItemId>>,
    stamp: Option<Stamp>,
) -> rusqlite::Result<()> {
    let talk = talk_for(tx, agent)?;
    let gone: Vec<i64> = if let Some(items) = items {
        let mut said = tx.prepare_cached("SELECT id, item FROM said WHERE talk = ?1")?;
        let said = said.query_map([talk], |row| Ok((row.get(0)?, ItemId(row.get(1)?))))?;
        said.filter(|row| !matches!(row, Ok((_, item)) if items.contains(item)))
            .map(|row| row.map(|(id, _)| id))
            .collect::<Result<_, _>>()?
    } else {
        Vec::new()
    };
    for id in gone {
        remove_message(tx, facts, id)?;
    }
    tx.prepare_cached("UPDATE talks SET live = ?2, bytes = ?3, changed = ?4 WHERE id = ?1")?
        .execute(params![
            talk,
            stamp.is_none(),
            stamp.map(|stamp| stamp.bytes as i64),
            stamp.map(|stamp| stamp.changed as i64)
        ])?;
    Ok(())
}

/// Drops a conversation with all its messages.
fn forget(tx: &Transaction<'_>, facts: &mut Facts, agent: AgentId) -> rusqlite::Result<()> {
    let Some(talk) = talk_of(tx, agent)? else {
        return Ok(());
    };
    let ids: Vec<i64> = tx
        .prepare_cached("SELECT id FROM said WHERE talk = ?1")?
        .query_map([talk], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    for id in ids {
        remove_message(tx, facts, id)?;
    }
    tx.execute("DELETE FROM talks WHERE id = ?1", [talk])?;
    Ok(())
}

/// Drops one message.
fn remove_message(tx: &Transaction<'_>, facts: &mut Facts, id: i64) -> rusqlite::Result<()> {
    let bytes: i64 = tx
        .prepare_cached("DELETE FROM said WHERE id = ?1 RETURNING length(CAST(text AS BLOB))")?
        .query_row([id], |row| row.get(0))?;
    facts.bytes = facts.bytes.saturating_sub(bytes as u64);
    Ok(())
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::timeline::{Delivery, ItemBody, ItemStatus};

    use super::*;
    use crate::testing::TempDir;

    const MIB: u64 = 1 << 20;

    fn agent(name: &str) -> AgentId {
        AgentId::derive(name)
    }

    fn message(id: &str, at: u64, by: Speaker, text: &str) -> TimelineItem {
        let body = match by {
            Speaker::User => ItemBody::UserMessage {
                text: text.into(),
                attachments: Vec::new(),
                refs: Vec::new(),
                delivery: Delivery::Sent,
            },
            Speaker::Agent => ItemBody::AssistantMessage {
                text: text.into(),
                streaming: false,
            },
        };
        TimelineItem {
            id: ItemId(id.into()),
            agent: agent("a"),
            turn: None,
            parent: None,
            ordinal: 0,
            status: ItemStatus::Completed,
            started_at: (at > 0).then_some(Timestamp(at)),
            completed_at: None,
            body,
        }
    }

    fn reply(id: &str, at: u64, text: &str) -> TimelineItem {
        message(id, at, Speaker::Agent, text)
    }

    /// An index in a folder of its own.
    struct Bench {
        dir: TempDir,
        index: Index,
    }

    impl Bench {
        fn new() -> Self {
            Self::limited(MIB)
        }

        fn limited(limit: u64) -> Self {
            let dir = TempDir::new();
            let index = Index::limited(dir.path().join(FILE), limit);
            Self { dir, index }
        }

        /// Opens the same file again, as a restarted `maxd` does.
        async fn reopen(self) -> Self {
            self.index.flushed().await;
            let Self { dir, index } = self;
            drop(index);
            let index = Index::limited(dir.path().join(FILE), MIB);
            Self { dir, index }
        }

        async fn search(&self, query: &str, agents: &[&str]) -> ConversationSearch {
            self.index.flushed().await;
            let agents = agents.iter().map(|name| agent(name)).collect();
            let query = Query::read(query).unwrap();
            let stop = AtomicBool::new(false);
            self.index.search(&query, &agents, &stop).unwrap()
        }

        async fn items(&self, query: &str, agents: &[&str]) -> Vec<String> {
            let found = self.search(query, agents).await;
            found.hits.into_iter().map(|hit| hit.item.0).collect()
        }
    }

    fn ids(items: &[&str]) -> HashSet<ItemId> {
        items.iter().map(|id| ItemId((*id).into())).collect()
    }

    #[tokio::test]
    async fn the_best_fit_comes_first_then_the_newest() {
        let bench = Bench::new();
        bench.index.put(
            agent("a"),
            lines(&[
                reply("inside", 50, "a relogin page"),
                reply("words", 40, "cache the login"),
                reply("other", 60, "nothing here"),
            ]),
        );
        let yours = message("phrase", 10, Speaker::User, "Fix the **Login cache** now");
        bench.index.put(agent("b"), lines([&yours]));
        bench
            .index
            .put(agent("c"), lines([&reply("newer", 45, "login and cache")]));
        assert_eq!(
            bench.items("login cache", &["a", "b", "c"]).await,
            ["phrase", "newer", "words"]
        );
        let found = bench.search("login cache", &["a", "b", "c"]).await;
        let hit = &found.hits[0];
        assert_eq!((hit.by, hit.at), (Speaker::User, Some(Timestamp(10))));
        assert_eq!((hit.text.as_str(), hit.position), ("Login cache", 8));
        // A word is found inside another, after the rest.
        assert_eq!(
            bench.items("login", &["a", "b", "c"]).await,
            ["newer", "words", "phrase", "inside"]
        );
        // Only the agents asked for count.
        assert_eq!(bench.items("login", &["c"]).await, ["newer"]);
    }

    #[tokio::test]
    async fn short_words_accents_and_odd_characters_are_found() {
        let bench = Bench::new();
        bench.index.put(
            agent("a"),
            lines(&[
                reply("cjk", 3, "修复了登录页面"),
                reply("accent", 2, "Le résumé du CI"),
                reply("odd", 1, "call `f(\"x\")` AND* NOT (this)"),
            ]),
        );
        assert_eq!(bench.items("登录", &["a"]).await, ["cjk"]);
        assert_eq!(bench.items("ci resume", &["a"]).await, ["accent"]);
        assert_eq!(bench.items("AND* NOT", &["a"]).await, ["odd"]);
        assert_eq!(bench.items("f('x", &["a"]).await, [""; 0]);
    }

    #[tokio::test]
    async fn one_agent_gives_at_most_three() {
        let bench = Bench::new();
        let many: Vec<TimelineItem> = (1..=9)
            .map(|n| reply(&format!("i{n}"), n, "the login"))
            .collect();
        bench.index.put(agent("a"), lines(&many));
        let found = bench.search("login", &["a"]).await;
        assert_eq!(found.hits.len(), MAX_HITS_PER_AGENT);
        assert!(found.more);
        assert_eq!(found.hits[0].item.0, "i9");
    }

    #[tokio::test]
    async fn changed_and_gone_messages_follow_the_conversation() {
        let bench = Bench::new();
        let a = agent("a");
        bench.index.put(
            a,
            lines(&[reply("one", 1, "the login"), reply("two", 2, "the cache")]),
        );
        bench
            .index
            .put(a, lines([&reply("one", 1, "the logout now")]));
        assert_eq!(bench.items("login", &["a"]).await, [""; 0]);
        assert_eq!(bench.items("logout", &["a"]).await, ["one"]);
        bench.index.drop_items(a, vec![ItemId("two".into())]);
        assert_eq!(bench.items("cache", &["a"]).await, [""; 0]);

        bench.index.put(a, lines([&reply("three", 3, "the menu")]));
        bench.index.whole(a, Some(ids(&["three"])));
        assert_eq!(bench.items("the", &["a"]).await, ["three"]);
        bench.index.forget(a);
        assert_eq!(bench.items("the", &["a"]).await, [""; 0]);
        assert!(!bench.index.is_live(a));
    }

    #[tokio::test]
    async fn a_deleted_message_leaves_the_files() {
        let bench = Bench::new();
        let a = agent("a");
        bench
            .index
            .put(a, lines([&reply("one", 1, "zanzibar is far")]));
        bench.index.forget(a);
        let bench = bench.reopen().await;
        assert_eq!(bench.items("zanzibar", &["a"]).await, [""; 0]);
        let conn = Connection::open(bench.dir.path().join(FILE)).unwrap();
        conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
            .unwrap();
        let bytes = std::fs::read(bench.dir.path().join(FILE)).unwrap();
        let held = |text: &[u8]| bytes.windows(text.len()).any(|part| part == text);
        assert!(!held(b"zanzibar"));
    }

    #[tokio::test]
    async fn a_restart_keeps_what_was_read_and_how() {
        let bench = Bench::new();
        let (held, outside) = (agent("held"), agent("outside"));
        let stamp = Stamp {
            bytes: 12,
            changed: 34,
        };
        bench.index.put(held, lines([&reply("h", 1, "the login")]));
        bench.index.whole(held, Some(ids(&["h"])));
        bench
            .index
            .put(outside, lines([&reply("o", 2, "the login")]));
        bench.index.read(outside, ids(&["o"]), stamp);
        let bench = bench.reopen().await;
        assert!(bench.index.is_live(held));
        assert!(!bench.index.is_live(outside));
        let stamps = bench.index.stamps().unwrap();
        assert_eq!(stamps[&held], None);
        assert_eq!(stamps[&outside], Some(stamp));
        assert_eq!(bench.items("login", &["held", "outside"]).await, ["o", "h"]);
        bench.index.keep_only(HashSet::from([held]));
        assert_eq!(bench.items("login", &["held", "outside"]).await, ["h"]);
    }

    #[tokio::test]
    async fn the_oldest_messages_go_past_the_limit_and_stay_gone() {
        let bench = Bench::limited(2_000);
        let a = agent("a");
        let many: Vec<TimelineItem> = (1..=30)
            .map(|n| reply(&format!("i{n}"), n, &format!("word{n} {}", "x".repeat(90))))
            .collect();
        bench.index.put(a, lines(&many));
        let found = bench.search("word30", &["a"]).await;
        assert_eq!(found.hits.len(), 1);
        assert!(found.older_left_out);
        assert_eq!(bench.items("word1", &["a"]).await.len(), 3, "word11 and on");
        assert_eq!(bench.items("word2 ", &["a"]).await.len(), 3);
        // A restart that reads it all again doesn't bring them back.
        bench.index.put(a, lines(&many[..5]));
        assert_eq!(bench.items("word5", &["a"]).await, [""; 0]);
    }

    #[tokio::test]
    async fn a_message_without_a_time_takes_the_one_before() {
        let bench = Bench::new();
        bench.index.put(
            agent("a"),
            lines(&[reply("one", 5, "a login"), reply("two", 0, "a login")]),
        );
        let found = bench.search("login", &["a"]).await;
        assert!(found.hits.iter().all(|hit| hit.at == Some(Timestamp(5))));
    }

    #[tokio::test]
    async fn a_stopped_search_says_a_newer_one_replaced_it() {
        let bench = Bench::new();
        bench
            .index
            .put(agent("a"), lines([&reply("one", 1, "the login")]));
        bench.index.flushed().await;
        let stop = AtomicBool::new(true);
        let agents = HashSet::from([agent("a")]);
        let query = Query::read("login").unwrap();
        let found = bench.index.search(&query, &agents, &stop).unwrap();
        assert!(found.replaced);
        assert!(found.hits.is_empty());
    }

    #[test]
    fn a_message_that_changes_while_it_looks_doesnt_stop_a_search() {
        let bench = Bench::new();
        let a = agent("a");
        // Every message is replaced with its next text, all in one go.
        for round in 0..200 {
            let said = (1..=50).map(|n| reply(&format!("i{n}"), n, &format!("the login, {round}")));
            bench.index.put(a, lines(&said.collect::<Vec<_>>()));
        }
        let index = bench.index.clone();
        let writing = thread::spawn(move || futures::executor::block_on(index.flushed()));
        let (query, agents) = (Query::read("login").unwrap(), HashSet::from([a]));
        let stop = AtomicBool::new(false);
        let mut found = Vec::new();
        while !writing.is_finished() {
            found.push(bench.index.search(&query, &agents, &stop).unwrap());
        }
        // At any moment it holds either nothing yet or all of them.
        let seen: HashSet<usize> = found.iter().map(|found| found.hits.len()).collect();
        assert!(
            seen.is_subset(&HashSet::from([0, MAX_HITS_PER_AGENT])),
            "{seen:?}"
        );
        assert!(
            seen.contains(&MAX_HITS_PER_AGENT),
            "it never looked in time"
        );
    }

    #[tokio::test]
    async fn a_message_that_cant_be_read_leaves_out_only_itself() {
        let bench = Bench::new();
        let said = [reply("one", 1, "the login"), reply("two", 2, "a login")];
        bench.index.put(agent("a"), lines(&said));
        bench.index.flushed().await;
        let conn = Connection::open(bench.dir.path().join(FILE)).unwrap();
        conn.execute("UPDATE said SET text = x'ff' WHERE item = 'one'", [])
            .unwrap();
        assert_eq!(bench.items("login", &["a"]).await, ["two"]);
    }

    #[tokio::test]
    async fn a_broken_index_is_made_anew() {
        let dir = TempDir::new();
        let path = dir.path().join(FILE);
        std::fs::write(&path, "not a database, and long enough to look at").unwrap();
        let index = Index::open(path);
        let bench = Bench { dir, index };
        bench
            .index
            .put(agent("a"), lines([&reply("one", 1, "the login")]));
        assert_eq!(bench.items("login", &["a"]).await, ["one"]);
    }
}
