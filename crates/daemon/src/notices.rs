// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The notification log: every alert about this device's own agents, by
//! the rules the Mac's notifications and the phone pushes share, each
//! notice before a banked reset expires, and each run that waits on your
//! review that this device watched, kept in `maxd.db` so the app's
//! inbox can list what came before. The newest [`NOTICES_KEPT`] stay. A
//! client lists, marks read and clears them with
//! [`ClientMessage::Notices`](maxhq_protocol::ClientMessage::Notices).

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use maxhq_core::notify::{project_name, Alert, Notification, NotificationSender, Notifier, Panes};
use maxhq_core::store::Store;
use maxhq_protocol::attention::{show_hidden, AttentionEvent, AttentionKind};
use maxhq_protocol::clis::CliUpdateNotice;
use maxhq_protocol::disks::LowDisk;
use maxhq_protocol::ids::{AgentId, DeviceId};
use maxhq_protocol::message::{
    ActionOutcome, ACTIONS_SINCE, CLEAN_UP_SINCE, CLI_UPDATES_SINCE, LOW_DISKS_SINCE,
    MERGE_WAIT_SINCE, RESET_NOTICE_SINCE, RESTART_NOTICES_SINCE, RUN_GATES_SINCE, STATUSES_SINCE,
};
use maxhq_protocol::model::{Agent, DeviceRestart};
use maxhq_protocol::notices::{Notice, NoticeCall, NoticeKind, NoticePage, NOTICES_KEPT};
use maxhq_protocol::notify::StarterNote;
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::pulls::MergeWait;
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast::error::RecvError;
use tracing::warn;

use crate::db::Db;
use crate::hub::{Hub, Start, StarterAlert};

/// What a finished turn's notification says when it left nothing running,
/// which the log's own words for the kind say already.
const FINISHED: &str = "Finished.";

/// The refusal for a log on another device.
const OTHER_DEVICE: &str = "This device keeps only its own notifications.";

/// What a row keeps besides its agent and times. JSON, so it can grow
/// without a migration.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Record {
    kind: NoticeKind,
    title: String,
    project: Option<String>,
    summary: Option<String>,
    /// The agents a restart cut off, for a restart's notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    restart: Option<DeviceRestart>,
    /// Which CLI updated to what, for an update's notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cli_update: Option<CliUpdateNotice>,
    /// The disk that runs short of room, for its notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    disk: Option<LowDisk>,
    /// The PR that waits for another yes, for its notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    merge_wait: Option<MergeWait>,
}

/// A notice before it has a row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Raised {
    /// The agent it's about, or none for one about an account.
    agent: Option<AgentId>,
    at: Timestamp,
    record: Record,
}

impl Raised {
    /// A notice of `kind` about `agent` in `project`, such as an action
    /// that closed by itself, which no alert raised.
    pub fn about(
        agent: &Agent,
        project: Option<String>,
        kind: NoticeKind,
        summary: Option<String>,
        at: Timestamp,
    ) -> Self {
        Self {
            agent: Some(agent.id),
            at,
            record: Record {
                kind,
                title: show_hidden(&maxhq_core::notify::title(agent)),
                project: project.map(|name| show_hidden(&name)),
                summary: summary.map(|summary| show_hidden(summary.trim())),
                restart: None,
                cli_update: None,
                disk: None,
                merge_wait: None,
            },
        }
    }

    /// A notice that a run waits on your review: `title` names the run
    /// and the environment, and `summary` its jobs and who started it.
    pub fn run_gate(title: String, summary: String, at: Timestamp) -> Self {
        Self {
            agent: None,
            at,
            record: Record {
                kind: NoticeKind::RunGate,
                title: show_hidden(&title),
                project: None,
                summary: Some(show_hidden(&summary)),
                restart: None,
                cli_update: None,
                disk: None,
                merge_wait: None,
            },
        }
    }

    /// A notice that `agent` on another device, called `title`, asks you
    /// what `summary` says.
    pub fn away(agent: AgentId, title: &str, summary: &str, at: Timestamp) -> Self {
        Self {
            agent: Some(agent),
            at,
            record: Record {
                kind: NoticeKind::Question,
                title: show_hidden(title),
                project: None,
                summary: Some(show_hidden(summary)),
                restart: None,
                cli_update: None,
                disk: None,
                merge_wait: None,
            },
        }
    }

    /// A notice that a banked reset of the account called `title` expires
    /// soon.
    pub fn reset_expiring(title: String, at: Timestamp) -> Self {
        Self {
            agent: None,
            at,
            record: Record {
                kind: NoticeKind::ResetExpiring,
                title,
                project: None,
                summary: None,
                restart: None,
                cli_update: None,
                disk: None,
                merge_wait: None,
            },
        }
    }

    /// A notice that the device called `title` cleaned up after finished
    /// work, or could, which `summary` says with the names of folders.
    pub fn clean_up(title: &str, summary: String, at: Timestamp) -> Self {
        Self {
            agent: None,
            at,
            record: Record {
                kind: NoticeKind::CleanUp,
                title: show_hidden(title),
                project: None,
                summary: Some(show_hidden(&summary)),
                restart: None,
                cli_update: None,
                disk: None,
                merge_wait: None,
            },
        }
    }

    /// The notice for the agents a restart of the device called `title`
    /// cut off, which `restart` lists and `summary` sums up.
    pub fn restart(title: &str, summary: String, restart: DeviceRestart) -> Self {
        Self {
            agent: None,
            at: restart.at,
            record: Record {
                kind: NoticeKind::Restart,
                title: show_hidden(title),
                project: None,
                summary: Some(show_hidden(&summary)),
                restart: Some(restart),
                cli_update: None,
                merge_wait: None,
                disk: None,
            },
        }
    }

    /// The notice for a `disk` that runs short of room: `title` names the
    /// device and `summary` says how much is left and what helps.
    pub fn low_disk(title: &str, summary: &str, disk: LowDisk, at: Timestamp) -> Self {
        Self {
            agent: None,
            at,
            record: Record {
                kind: NoticeKind::LowDisk,
                title: show_hidden(title),
                project: None,
                summary: Some(show_hidden(summary)),
                restart: None,
                cli_update: None,
                disk: Some(disk),
                merge_wait: None,
            },
        }
    }

    /// The notice for an `update` of an agent CLI: `title` names the CLI
    /// and the device, and `summary` says what happened, such as the models
    /// it brought or why it failed.
    pub fn cli_update(title: &str, summary: &str, update: CliUpdateNotice, at: Timestamp) -> Self {
        Self {
            agent: None,
            at,
            record: Record {
                kind: NoticeKind::CliUpdate,
                title: show_hidden(title),
                project: None,
                summary: Some(show_hidden(summary)),
                restart: None,
                cli_update: Some(update),
                disk: None,
                merge_wait: None,
            },
        }
    }

    /// The notice that a PR you had its forge merge by itself waits for
    /// another yes: `title` names the PR and `summary` says what happened.
    pub fn merge_wait(title: &str, summary: &str, wait: MergeWait, at: Timestamp) -> Self {
        Self {
            agent: None,
            at,
            record: Record {
                kind: NoticeKind::MergeWait,
                title: show_hidden(title),
                project: None,
                summary: Some(show_hidden(summary)),
                restart: None,
                cli_update: None,
                disk: None,
                merge_wait: Some(wait),
            },
        }
    }
}

/// Keeps the notice of the disk at `at` in place of the one it had, or with
/// none takes that out, so the log holds one while the disk is short. One
/// that's no news comes in as read.
pub(crate) fn record_disk(
    conn: &Connection,
    at: Option<&str>,
    raised: Option<&Raised>,
    news: bool,
) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM notices WHERE json_extract(record, '$.kind') = 'low_disk' \
         AND json_extract(record, '$.disk.at') IS ?1",
        params![at],
    )?;
    let Some(raised) = raised else {
        return Ok(());
    };
    record(conn, raised)?;
    if !news {
        conn.execute(
            "UPDATE notices SET read_at = at WHERE id = last_insert_rowid()",
            [],
        )?;
    }
    Ok(())
}

/// Keeps a restart's notice in place of any earlier one for the same boot,
/// as agents slow to come back make a later report that names the earlier
/// ones too, so the log holds one notice for each restart.
pub(crate) fn record_restart(conn: &Connection, raised: &Raised) -> rusqlite::Result<()> {
    if let Some(restart) = &raised.record.restart {
        conn.execute(
            "DELETE FROM notices WHERE json_extract(record, '$.kind') = 'restart' \
             AND json_extract(record, '$.restart.boot_id') = ?1",
            params![restart.boot_id.0],
        )?;
    }
    record(conn, raised)
}

/// Whether the log has a notice of `update`, whatever models it named: of
/// the CLI's update to that version, or of one that failed.
pub(crate) fn has_cli_update(
    conn: &Connection,
    update: &CliUpdateNotice,
) -> rusqlite::Result<bool> {
    let tool = serde_json::to_value(update.tool)
        .map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?;
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM notices \
         WHERE json_extract(record, '$.kind') = 'cli_update' \
         AND json_extract(record, '$.cli_update.tool') = ?1 \
         AND json_extract(record, '$.cli_update.version') = ?2 \
         AND (json_extract(record, '$.cli_update.failed') IS NOT NULL) = ?3)",
        params![tool.as_str(), update.version, update.failed.is_some()],
        |row| row.get(0),
    )
}

/// Keeps a notice, then drops the oldest past [`NOTICES_KEPT`]. One about
/// an account keeps an empty agent.
pub(crate) fn record(conn: &Connection, raised: &Raised) -> rusqlite::Result<()> {
    let record = serde_json::to_string(&raised.record)
        .map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?;
    let agent = raised
        .agent
        .map(|agent| agent.to_string())
        .unwrap_or_default();
    conn.execute(
        "INSERT INTO notices (agent, at, read_at, record) VALUES (?1, ?2, NULL, ?3)",
        params![agent, raised.at.0 as i64, record],
    )?;
    conn.execute(
        "DELETE FROM notices WHERE id NOT IN \
         (SELECT id FROM notices ORDER BY id DESC LIMIT ?1)",
        params![NOTICES_KEPT],
    )?;
    Ok(())
}

/// The newest `limit` notices, at most [`NOTICES_KEPT`], and how many the
/// log holds, for a client that speaks `protocol`. One from before notices
/// about an account, or before updates, can't read one, so it gets none.
/// A row that doesn't read is skipped.
fn page(
    conn: &Connection,
    device: DeviceId,
    limit: u32,
    protocol: u32,
) -> rusqlite::Result<NoticePage> {
    let mut hidden = Vec::new();
    if protocol < RESET_NOTICE_SINCE {
        hidden.push("agent != ''");
    }
    if protocol < STATUSES_SINCE {
        hidden.push("json_extract(record, '$.kind') IS NOT 'update'");
    }
    if protocol < ACTIONS_SINCE {
        hidden.push(
            "json_extract(record, '$.kind') NOT IN ('action', 'action_expired', 'action_fell_back')",
        );
    }
    if protocol < RUN_GATES_SINCE {
        hidden.push("json_extract(record, '$.kind') IS NOT 'run_gate'");
    }
    if protocol < RESTART_NOTICES_SINCE {
        hidden.push("json_extract(record, '$.kind') IS NOT 'restart'");
    }
    if protocol < CLI_UPDATES_SINCE {
        hidden.push("json_extract(record, '$.kind') IS NOT 'cli_update'");
    }
    if protocol < CLEAN_UP_SINCE {
        hidden.push("json_extract(record, '$.kind') IS NOT 'clean_up'");
    }
    if protocol < LOW_DISKS_SINCE {
        hidden.push("json_extract(record, '$.kind') IS NOT 'low_disk'");
    }
    if protocol < MERGE_WAIT_SINCE {
        hidden.push("json_extract(record, '$.kind') IS NOT 'merge_wait'");
    }
    let only = match hidden.is_empty() {
        true => String::new(),
        false => format!(" WHERE {}", hidden.join(" AND ")),
    };
    let (total, unread) = conn.query_row(
        &format!("SELECT COUNT(*), COUNT(*) - COUNT(read_at) FROM notices{only}"),
        [],
        |row| Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?)),
    )?;
    let mut query = conn.prepare(&format!(
        "SELECT id, agent, at, read_at, record FROM notices{only} ORDER BY id DESC LIMIT ?1"
    ))?;
    let rows = query.query_map(params![limit.min(NOTICES_KEPT)], |row| {
        Ok((
            row.get::<_, u32>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, Option<i64>>(3)?,
            row.get::<_, String>(4)?,
        ))
    })?;
    let mut notices = Vec::new();
    for row in rows {
        let (id, agent, at, read_at, record) = row?;
        let agent = match agent.as_str() {
            "" => Ok(None),
            agent => agent.parse().map(Some),
        };
        let (Ok(agent), Ok(record)) = (agent, serde_json::from_str::<Record>(&record)) else {
            continue;
        };
        let time = |ms: i64| Timestamp(u64::try_from(ms).unwrap_or(0));
        notices.push(Notice {
            id,
            device,
            agent,
            kind: record.kind,
            title: record.title,
            project: record.project,
            summary: record.summary,
            at: time(at),
            read_at: read_at.map(time),
            restart: record.restart,
            cli_update: record.cli_update,
            disk: record.disk,
            merge_wait: record.merge_wait,
        });
    }
    Ok(NoticePage {
        notices,
        total,
        unread,
    })
}

/// Marks the agent's unread notices read, or every one with no agent.
fn read(conn: &Connection, agent: Option<AgentId>, at: Timestamp) -> rusqlite::Result<()> {
    let at = at.0 as i64;
    match agent {
        Some(agent) => conn.execute(
            "UPDATE notices SET read_at = ?1 WHERE read_at IS NULL AND agent = ?2",
            params![at, agent.to_string()],
        ),
        None => conn.execute(
            "UPDATE notices SET read_at = ?1 WHERE read_at IS NULL",
            params![at],
        ),
    }
    .map(|_| ())
}

/// Answers a call on `device`'s log, which must be this one's, from a
/// client that speaks `protocol`.
pub async fn answer(
    db: Db,
    me: DeviceId,
    device: DeviceId,
    call: NoticeCall,
    protocol: u32,
) -> ActionOutcome {
    if device != me {
        return ActionOutcome::Refused {
            reason: OTHER_DEVICE.to_owned(),
        };
    }
    let run = move || {
        let conn = db.lock();
        match call {
            NoticeCall::List { limit } => {
                page(&conn, me, limit, protocol).map(|page| ActionOutcome::Notices { page })
            }
            NoticeCall::Read { agent } => {
                read(&conn, agent, Timestamp::now()).map(|()| ActionOutcome::Done)
            }
            NoticeCall::Clear => conn
                .execute("DELETE FROM notices", [])
                .map(|_| ActionOutcome::Done),
        }
    };
    match tokio::task::spawn_blocking(run).await {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(err)) => {
            warn!(%err, "couldn't read or change the notification log");
            ActionOutcome::Refused {
                reason: format!("This device couldn't reach its notification log: {err}"),
            }
        }
        Err(err) => {
            warn!(%err, "the notification log's call ended early");
            ActionOutcome::Refused {
                reason: "maxd couldn't finish that. Its log says why.".to_owned(),
            }
        }
    }
}

/// An alert the notifier raised: about which agent, what kind, and what
/// its notification said.
type Said = (AgentId, Alert, PushKind, String);

/// One for the agent that started the one it's about: what it says, its
/// title and place, and whether it reached you too.
#[derive(Clone, Debug)]
struct ForStarter {
    said: Said,
    title: String,
    place: Option<String>,
    yours_too: bool,
}

/// What the notifier raised since the last look.
#[derive(Default)]
struct Raising {
    said: Vec<Said>,
    starters: Vec<ForStarter>,
}

/// Collects the alerts the notifier raises.
#[derive(Clone, Default)]
struct Collect(Arc<Mutex<Raising>>);

impl Collect {
    fn lock(&self) -> MutexGuard<'_, Raising> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take(&self) -> Raising {
        std::mem::take(&mut *self.lock())
    }
}

/// What `notification` said, as the log keeps it.
fn said(notification: &Notification, alert: Alert, kind: PushKind) -> Said {
    (notification.agent, alert, kind, notification.body.clone())
}

impl NotificationSender for Collect {
    // Only alerts about agents go in the log.
    fn deliver(&self, _: &Notification) {}

    fn alert(&self, notification: &Notification, alert: Alert, kind: PushKind) {
        self.lock().said.push(said(notification, alert, kind));
    }

    fn starter(&self, notification: &Notification, alert: Alert, kind: PushKind, yours_too: bool) {
        self.lock().starters.push(ForStarter {
            said: said(notification, alert, kind),
            title: notification.title.clone(),
            place: notification.subtitle.clone(),
            yours_too,
        });
    }

    // The log keeps what was said, whatever cleared since.
    fn remove(&self, _: &[String]) {}

    fn remove_all(&self) {}
}

/// What a change raised: notices for the log, and notifications for the
/// agents that started the ones they're about.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Heard {
    /// For the log.
    pub raised: Vec<Raised>,
    /// For starters.
    pub starters: Vec<StarterAlert>,
}

/// The rules, run on a copy of the hub's state, as the pushes run them.
pub struct Log {
    device: DeviceId,
    store: Store,
    notifier: Notifier,
    said: Collect,
}

impl Log {
    /// Starts with nothing seen, for `device`'s own agents.
    pub fn new(device: DeviceId) -> Self {
        let said = Collect::default();
        Self {
            device,
            store: Store::new(0),
            notifier: Notifier::new(Box::new(said.clone())),
            said,
        }
    }

    /// Takes the whole state, and what it raised, or nothing when `quiet`.
    pub fn reset(&mut self, entities: Vec<Entity>, quiet: bool) -> Heard {
        if let Some(delta) = self.store.replace(|_| true, entities) {
            self.notifier
                .observe(&delta, &self.store, &Panes::default());
        }
        let heard = self.heard();
        if quiet {
            Heard::default()
        } else {
            heard
        }
    }

    /// Takes a change to the state, and what it raised.
    pub fn observe(&mut self, changes: Vec<Change>) -> Heard {
        if let Some(delta) = self.store.apply(changes) {
            self.notifier
                .observe(&delta, &self.store, &Panes::default());
        }
        self.heard()
    }

    /// What the notifier raised about this device's agents.
    fn heard(&self) -> Heard {
        let Raising { said, starters } = self.said.take();
        let at = Timestamp::now();
        let raised = (said.iter())
            .filter_map(|said| self.notice(said, at))
            .collect();
        let starters = starters
            .into_iter()
            .filter_map(|one| {
                let (id, alert, kind, text) = one.said;
                self.own_agent(id)?;
                let kind = notice_kind(alert, kind, self.prompt(alert));
                let note = StarterNote {
                    kind,
                    title: one.title,
                    place: one.place,
                    text,
                    yours_too: one.yours_too,
                };
                Some(StarterAlert { agent: id, note })
            })
            .collect();
        Heard { raised, starters }
    }

    /// The agent, when it runs on this device. A peer's agents are its own
    /// to log.
    fn own_agent(&self, agent: AgentId) -> Option<&Agent> {
        let Some(Entity::Agent(agent)) = self.store.get(&EntityKey::Agent(agent)) else {
            return None;
        };
        match self.store.get(&EntityKey::Workspace(agent.workspace)) {
            Some(Entity::Workspace(workspace)) if workspace.device == self.device => Some(agent),
            _ => None,
        }
    }

    /// The prompt or action an alert is about, if it's about one.
    fn prompt(&self, alert: Alert) -> Option<&AttentionEvent> {
        let (Alert::NeedsInput(id) | Alert::Action(id)) = alert else {
            return None;
        };
        match self.store.get(&EntityKey::Attention(id)) {
            Some(Entity::Attention(event)) => Some(event),
            _ => None,
        }
    }

    /// An alert about one of this device's agents, as the log keeps it.
    fn notice(&self, (agent, alert, kind, body): &Said, at: Timestamp) -> Option<Raised> {
        let (alert, agent) = (*alert, self.own_agent(*agent)?);
        let prompt = self.prompt(alert);
        let kind = notice_kind(alert, *kind, prompt);
        // A prompt says what it asks, an update what it says, and
        // a finished turn what it left running.
        let summary = match (alert, prompt) {
            (_, Some(event)) => Some(event.summary.trim().to_owned()),
            (Alert::Update, _) => agent
                .update
                .as_ref()
                .map(|update| update.message.trim().to_owned()),
            (Alert::Done, _) => Some(body.clone()).filter(|body| body != FINISHED),
            _ => None,
        }
        .map(|summary| show_hidden(&summary))
        .filter(|summary| !summary.is_empty());
        Some(Raised {
            agent: Some(agent.id),
            at,
            record: Record {
                kind,
                title: show_hidden(&maxhq_core::notify::title(agent)),
                project: project_name(agent, &self.store).map(|name| show_hidden(&name)),
                summary,
                restart: None,
                cli_update: None,
                disk: None,
                merge_wait: None,
            },
        })
    }
}

/// The kind of notice for an alert of `kind`, about `prompt` if it's about
/// one.
fn notice_kind(alert: Alert, kind: PushKind, prompt: Option<&AttentionEvent>) -> NoticeKind {
    match (alert, kind, prompt.map(|event| event.kind)) {
        (_, PushKind::Error, _) => NoticeKind::Error,
        (Alert::Action(_), _, _) => NoticeKind::Action,
        (Alert::NeedsInput(_), _, Some(AttentionKind::Question)) => NoticeKind::Question,
        (Alert::NeedsInput(_), _, Some(AttentionKind::Permission)) => NoticeKind::Permission,
        (Alert::NeedsInput(_), _, _) => NoticeKind::Input,
        (Alert::Done, _, _) => NoticeKind::Finished,
        (Alert::Limit, _, _) => NoticeKind::Limit,
        (Alert::Resume, _, _) => NoticeKind::Resumed,
        (Alert::Update, _, _) => NoticeKind::Update,
    }
}

/// Keeps every notice raised, and hands on what's for the agents that
/// started others, until the hub stops. Only the first state is quiet: what
/// was waiting when `maxd` started went in the log the run before.
pub async fn watch(hub: Hub, db: Db) {
    let mut log = Log::new(hub.device().id);
    let mut quiet = true;
    loop {
        let subscription = hub.subscribe(None);
        let heard = match subscription.start {
            Start::Snapshot(snapshot) => vec![log.reset(snapshot.entities, quiet)],
            Start::Deltas(deltas) => (deltas.into_iter())
                .map(|delta| log.observe(delta.changes))
                .collect(),
        };
        quiet = false;
        for heard in heard {
            pass_on(&hub, &db, heard).await;
        }
        let mut deltas = subscription.deltas;
        loop {
            match deltas.recv().await {
                Ok(delta) => pass_on(&hub, &db, log.observe(delta.changes)).await,
                // Missed deltas: start again from the whole state.
                Err(RecvError::Lagged(_)) => break,
                Err(RecvError::Closed) => return,
            }
        }
    }
}

/// Hands each notification to who it's for: the log, or the agent that
/// started the one it's about.
async fn pass_on(hub: &Hub, db: &Db, heard: Heard) {
    for alert in heard.starters {
        hub.tell_starter(alert);
    }
    keep(db, heard.raised).await;
}

/// Writes notices to the log.
async fn keep(db: &Db, raised: Vec<Raised>) {
    if raised.is_empty() {
        return;
    }
    let db = db.clone();
    let write = move || {
        let conn = db.lock();
        raised.iter().try_for_each(|raised| record(&conn, raised))
    };
    match tokio::task::spawn_blocking(write).await {
        Ok(Ok(())) => {}
        Ok(Err(err)) => warn!(%err, "couldn't keep a notification in the log"),
        Err(err) => warn!(%err, "couldn't keep a notification in the log"),
    }
}

#[cfg(test)]
mod tests;
