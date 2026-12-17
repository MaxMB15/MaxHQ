// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Search across every conversation on this device. The index in
//! [`crate::search`] holds what was said, so a search reads no transcript.
//! An agent MaxHQ runs gives each message to the index as it's said, and
//! its whole conversation when its timeline is read after a restart, which
//! covers the ones in containers too. A session you started in a terminal
//! has only its transcript, so a search looks whether that changed since
//! the index read it, and has it read again if so: one at a time off the
//! loop, and never more often than a small share of the time allows.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use maxhq_core::conversation_find::Query;
use maxhq_protocol::conversations::{ConversationSearch, MAX_QUERY};
use maxhq_protocol::ids::{AgentId, IdempotencyKey, WorkspaceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::WorkspaceLocation;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::timeline::TimelineEvent;
use tokio::sync::watch;
use tracing::{debug, warn};

use super::finds::TOO_LONG;
use super::holders::HolderPlaces;
use super::places;
use super::reads::{open_history, Source};
use super::timeline::Limits;
use super::vendors::Vendors;
use super::{refused, Input, Manager};
use crate::search::{self, Index, Stamp};

/// How long a search waits for transcripts to be read before it answers
/// with what the index has. The rest is read on, and a search a moment
/// later finds it.
const WAIT: Duration = Duration::from_millis(600);

/// How often a transcript is looked at for changes at most.
#[cfg(not(test))]
const LOOK_AGAIN: Duration = Duration::from_secs(5);
#[cfg(test)]
const LOOK_AGAIN: Duration = Duration::from_millis(20);

/// How many times the length of its last read passes before a transcript
/// is read again, so a long one a busy session writes to takes little of
/// the device's time.
const REST: u32 = 20;

/// The searches that run and the transcripts the index reads.
pub(super) struct Searches {
    index: Index,
    /// What stops the newest search of each connection.
    running: HashMap<u64, Arc<AtomicBool>>,
    reader: Arc<Reader>,
}

impl Searches {
    pub(super) fn new(index: Index) -> Self {
        Self {
            index,
            running: HashMap::new(),
            reader: Arc::new(Reader {
                state: Mutex::default(),
                left: watch::Sender::new(0),
            }),
        }
    }

    /// Stops the search a connection runs.
    pub(super) fn stop(&mut self, conn: u64) {
        if let Some(stop) = self.running.remove(&conn) {
            stop.store(true, Ordering::Relaxed);
        }
    }

    /// Forgets a conversation.
    pub(super) fn forget(&self, agent: AgentId) {
        self.index.forget(agent);
    }

    /// Takes in what an event says on the timeline of an agent MaxHQ runs.
    pub(super) fn event(&self, agent: AgentId, event: &TimelineEvent) {
        match event {
            TimelineEvent::Upsert { item } => self.index.put(agent, search::lines([item])),
            TimelineEvent::Remove { id } => self.index.drop_items(agent, vec![id.clone()]),
            // An item that's done comes whole.
            TimelineEvent::Append { .. } => {}
        }
    }

    /// The index, for a timeline read off the loop.
    pub(super) fn index(&self) -> Index {
        self.index.clone()
    }
}

/// Reads transcripts into the index, one at a time.
struct Reader {
    state: Mutex<Reading>,
    /// How many transcripts are still to be read.
    left: watch::Sender<u32>,
}

/// A conversation to read into the index.
struct Ask {
    agent: AgentId,
    source: Source,
    /// Whether MaxHQ runs the agent, so its messages from now on come in
    /// as they're said.
    held: bool,
}

#[derive(Default)]
struct Reading {
    queue: VecDeque<Ask>,
    /// The agents in the queue and the one being read.
    waiting: HashSet<AgentId>,
    /// When each transcript may be looked at again.
    next: HashMap<AgentId, Instant>,
    /// Whether the queue is being read.
    running: bool,
}

/// What reading a transcript needs.
#[derive(Clone)]
struct Tools {
    index: Index,
    vendors: Arc<dyn Vendors>,
    places: Arc<dyn HolderPlaces>,
}

impl Reader {
    fn lock(&self) -> std::sync::MutexGuard<'_, Reading> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Has the transcripts asked for looked at, those that are due, and
    /// those that changed read.
    fn ask(self: &Arc<Self>, asks: Vec<Ask>, tools: &Tools) {
        let now = Instant::now();
        let mut state = self.lock();
        for ask in asks {
            let due = state.next.get(&ask.agent).is_none_or(|at| *at <= now);
            if due && state.waiting.insert(ask.agent) {
                state.queue.push_back(ask);
            }
        }
        self.left.send_replace(state.waiting.len() as u32);
        if state.running || state.queue.is_empty() {
            return;
        }
        state.running = true;
        drop(state);
        let (reader, tools) = (self.clone(), tools.clone());
        tokio::task::spawn_blocking(move || reader.run(&tools));
    }

    /// Reads until the queue is empty.
    fn run(&self, tools: &Tools) {
        let stamps = tools.index.stamps().unwrap_or_else(|err| {
            warn!(%err, "couldn't read what the search index has");
            HashMap::new()
        });
        loop {
            let next = {
                let mut state = self.lock();
                let next = state.queue.pop_front();
                state.running = next.is_some();
                next
            };
            let Some(ask) = next else {
                return;
            };
            let start = Instant::now();
            read(&ask, stamps.get(&ask.agent).copied().flatten(), tools);
            let rest = LOOK_AGAIN.max(start.elapsed() * REST);
            let mut state = self.lock();
            state.waiting.remove(&ask.agent);
            state.next.insert(ask.agent, Instant::now() + rest);
            self.left.send_replace(state.waiting.len() as u32);
        }
    }

    /// Waits until everything asked for is read, up to [`WAIT`], and says
    /// how many conversations aren't.
    async fn settled(&self) -> u32 {
        let mut left = self.left.subscribe();
        let _ = tokio::time::timeout(WAIT, left.wait_for(|left| *left == 0)).await;
        *left.borrow()
    }
}

/// Reads a transcript into the index unless it's as it `was`.
fn read(ask: &Ask, was: Option<Stamp>, tools: &Tools) {
    let agent = ask.agent;
    // Like any lookup, it reads no more than an agent keeps by default.
    let bytes = Limits::default().disk;
    let opened = open_history(&*tools.vendors, &*tools.places, &ask.source, agent, bytes);
    // A session nobody wrote in yet has no transcript.
    let Some(mut history) = opened else {
        return;
    };
    // Looked at before the read, so what's written during it counts as a
    // change the next time.
    let now = history.stamp();
    if !ask.held && now.is_some() && now == was {
        return;
    }
    history.limit(bytes);
    history.leave_pictures();
    match history.read() {
        Ok(items) => {
            tools.index.put(agent, search::lines(&items));
            match now {
                Some(stamp) if !ask.held => {
                    let ids = items.into_iter().map(|item| item.id).collect();
                    tools.index.read(agent, ids, stamp);
                }
                // It may have said more since, so nothing goes.
                _ => tools.index.whole(agent, None),
            }
        }
        Err(err) => debug!(%err, %agent, "couldn't read the history to index"),
    }
}

impl Manager {
    /// Takes the conversation of an agent MaxHQ runs into the index, once
    /// its history was read into its timeline. What isn't on the timeline
    /// any more goes.
    pub(super) fn index_history(&self, agent: AgentId, said: Vec<search::Line>) {
        if !self.held.contains_key(&agent) {
            return;
        }
        let Some(timeline) = self.timelines.get(&agent) else {
            return;
        };
        self.searches.index.put(agent, said);
        let ids = timeline.ids().into_values().cloned().collect();
        self.searches.index.whole(agent, Some(ids));
    }

    /// Whether a workspace is a container, whose files this device can't
    /// read itself.
    fn in_container(&self, workspace: WorkspaceId) -> bool {
        matches!(
            self.hub.get(&EntityKey::Workspace(workspace)),
            Some(Entity::Workspace(found))
                if matches!(found.location, WorkspaceLocation::Container { .. })
        )
    }

    /// Answers `SearchConversations`: looks for the query in what was said
    /// in every lead agent's conversation on this device.
    pub(super) fn search_conversations(&mut self, conn: u64, key: IdempotencyKey, query: &str) {
        self.searches.stop(conn);
        if maxhq_core::timeline_find::utf16_len(query.trim()) > MAX_QUERY {
            return self.found(conn, key, refused(TOO_LONG));
        }
        let Some(query) = Query::read(query) else {
            let search = ConversationSearch::default();
            return self.found(conn, key, ActionOutcome::Conversations { search });
        };
        let mut agents = HashSet::new();
        let mut asks = Vec::new();
        let mut unread = 0;
        let mut left_out = 0;
        for lead in self.hub.leads() {
            let id = lead.id;
            // The dispatcher's chats have a search of their own.
            if self.device_of(lead.workspace) != Some(self.device) || self.in_home(id) {
                continue;
            }
            agents.insert(id);
            if let Some(held) = self.held.get(&id) {
                // One whose timeline is read now comes in with that.
                if self.searches.index.is_live(id) {
                    continue;
                }
                if self.loading.unread(id) {
                    unread += 1;
                } else {
                    asks.push(Ask {
                        agent: id,
                        source: places::source(held),
                        held: true,
                    });
                }
            } else if self.in_container(lead.workspace) {
                left_out += 1;
            } else if let Some(source) = self.outside_source(id) {
                asks.push(Ask {
                    agent: id,
                    source,
                    held: false,
                });
            }
        }
        if self.hub.observers_reported() {
            self.searches.index.keep_only(agents.clone());
        }
        let stop = Arc::new(AtomicBool::new(false));
        self.searches.running.insert(conn, stop.clone());
        let tools = Tools {
            index: self.searches.index.clone(),
            vendors: self.vendors.clone(),
            places: self.places.clone(),
        };
        let reader = self.searches.reader.clone();
        let tx = self.tx.clone();
        tokio::spawn(async move {
            reader.ask(asks, &tools);
            let mut unread = unread + reader.settled().await;
            // Right after a restart the index may still take them in.
            let flushed = tokio::time::timeout(WAIT, tools.index.flushed()).await;
            if flushed.is_err() {
                unread = unread.max(1);
            }
            let look = move || {
                if stop.load(Ordering::Relaxed) {
                    return Ok(search::replaced());
                }
                tools.index.search(&query, &agents, &stop)
            };
            let outcome = match tokio::task::spawn_blocking(look).await {
                Ok(Ok(search)) => ActionOutcome::Conversations {
                    search: ConversationSearch {
                        unread,
                        left_out,
                        ..search
                    },
                },
                Ok(Err(err)) => {
                    warn!(%err, "couldn't search the conversations");
                    refused("maxd couldn't read its search index. Its log says why.")
                }
                Err(err) => refused(format!("The search stopped: {err}")),
            };
            let _ = tx.send(Input::Found {
                conn,
                key,
                outcome: Box::new(outcome),
            });
        });
    }
}
