// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Watches Codex sessions on this device. Every 2 seconds it lists the
//! Codex processes `maxd` didn't start, asks which rollout files each holds
//! open, and reads what was added to those files since the last look. Each
//! open rollout is one thread, so one agent.
//!
//! A terminal may run its one thread itself, but since 0.157 most hand it
//! to a background server that every terminal shares, and editors and the
//! ChatGPT app have servers of their own. So one process can hold many
//! threads, and closing a terminal closes its thread about a minute later.

mod clock;
mod process;
pub(crate) mod rollout;

use std::collections::{HashMap, HashSet};
use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_core::names;
use maxhq_protocol::ids::{AccountId, AgentId, DeviceId};
use maxhq_protocol::model::{Activity, Agent, AgentLink, Control, Vendor};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use serde::Deserialize;
use tokio::time::MissedTickBehavior;

use super::once_found;
use crate::hub::{FirstPass, Hub};
use crate::usage::codex::{self as usage, limits::Reading, Home};
use clock::SystemClock;
use process::{Held, Looks};
use rollout::{Rollout, Source, Tail, Tailed};

/// How often the observer looks.
pub const POLL_EVERY: Duration = Duration::from_secs(2);

/// The title of a session with no name and no prompt yet.
const UNTITLED: &str = "Codex";

/// How deep sub-agents can nest before the observer stops following
/// parents. Codex allows far fewer.
const MAX_DEPTH: usize = 16;

/// Reports what it sees to the hub until the process exits, and says so
/// through `first` after its first pass, or at once when this device has
/// nothing to watch yet.
pub async fn run(hub: Hub, mut first: FirstPass) {
    if usage::homes().is_empty() {
        first.done();
    }
    let homes = once_found(usage::homes).await;
    let mut watcher = Some(Watcher::new(homes));
    let mut ticks = tokio::time::interval(POLL_EVERY);
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        ticks.tick().await;
        let Some(mut current) = watcher.take() else {
            return;
        };
        let hub = hub.clone();
        // Asking the system about processes blocks, so each pass runs off
        // the async threads.
        let pass = tokio::task::spawn_blocking(move || {
            let result = std::panic::catch_unwind(AssertUnwindSafe(|| {
                current.pass(&hub, Timestamp::now());
            }));
            if result.is_err() {
                tracing::warn!("codex observer pass panicked");
            }
            (current, result.is_ok())
        });
        match pass.await {
            Ok((current, passed)) => {
                watcher = Some(current);
                if passed {
                    first.done();
                }
            }
            // Only a runtime shutting down cancels a blocking task.
            Err(_) => return,
        }
    }
}

/// One rollout a process holds open.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Open {
    /// The rollout file.
    path: PathBuf,
    /// The process that holds it.
    pid: u32,
    /// When that process started, when the system says.
    started: Option<Timestamp>,
    /// That process's working folder.
    cwd: Option<PathBuf>,
    /// Whether that process serves threads to other programs.
    served: bool,
    /// Whether the ChatGPT desktop app runs it.
    in_chatgpt: bool,
}

/// Each open thread's rollout and the process holding it, by thread ID.
type Threads<'a> = HashMap<String, (&'a Open, &'a Rollout)>;

/// A rollout being read.
#[derive(Debug, Default)]
struct Tracked {
    /// Where the last read stopped.
    tail: Tail,
    /// What the lines so far say.
    rollout: Rollout,
}

/// The thread names in one home's `session_index.jsonl`, which Codex
/// appends to when you name a thread.
#[derive(Debug, Default)]
struct Titles {
    /// Where the last read stopped.
    tail: Tail,
    /// Each thread's latest name, by thread ID.
    names: HashMap<String, String>,
}

/// One line of `session_index.jsonl`.
#[derive(Deserialize)]
struct IndexLine {
    /// The thread ID.
    id: String,
    /// The name you gave it.
    thread_name: Option<String>,
}

/// Reads what was added to each rollout of `open` into `rollouts`, and
/// forgets the closed ones.
fn read_into(rollouts: &mut HashMap<PathBuf, Tracked>, open: &[Open], clock: SystemClock) {
    let wanted: HashSet<&Path> = open.iter().map(|entry| entry.path.as_path()).collect();
    rollouts.retain(|path, _| wanted.contains(path.as_path()));
    for entry in open {
        let tracked = rollouts.entry(entry.path.clone()).or_default();
        let read = tracked.tail.read(&entry.path, |read| match read {
            Tailed::Restart => tracked.rollout = Rollout::default(),
            Tailed::Line(text) => tracked.rollout.read_line(text, &clock),
        });
        if let Err(error) = read {
            tracing::debug!(path = %entry.path.display(), %error, "couldn't read a rollout");
            rollouts.remove(&entry.path);
        }
    }
}

/// What the observer remembers between passes.
struct Watcher {
    /// The `CODEX_HOME` folders `maxd` has accounts for.
    homes: Vec<Home>,
    /// `maxd` itself, whose app-servers aren't sessions.
    own_pid: u32,
    /// The looks at what each process holds open.
    looks: Looks,
    /// The open rollouts, by path.
    rollouts: HashMap<PathBuf, Tracked>,
    /// The open ones that aren't shown, read only for their folders.
    unshown: HashMap<PathBuf, Tracked>,
    /// The thread names in each home that has an open rollout.
    titles: HashMap<PathBuf, Titles>,
    /// The agents the last pass reported, which this observer owns.
    reported: HashSet<AgentId>,
    /// Turns the local times in limit messages into instants.
    clock: SystemClock,
}

impl Watcher {
    /// A watcher that has seen nothing yet.
    fn new(homes: Vec<Home>) -> Self {
        Self {
            homes,
            own_pid: std::process::id(),
            looks: Looks::default(),
            rollouts: HashMap::new(),
            unshown: HashMap::new(),
            titles: HashMap::new(),
            reported: HashSet::new(),
            clock: SystemClock,
        }
    }

    /// Looks at the device once and reports what it found.
    fn pass(&mut self, hub: &Hub, now: Timestamp) {
        let open = self.open_rollouts();
        self.report_shown(hub, open, now);
    }

    /// Every rollout a Codex process holds open now.
    fn open_rollouts(&mut self) -> Vec<Open> {
        let codex = process::codex(&process::list(), self.own_pid);
        let pids: Vec<u32> = codex.iter().map(|codex| codex.pid).collect();
        let mut held = self.looks.look(&pids, &self.homes);
        let mut open: Vec<Open> = codex
            .into_iter()
            .filter_map(|codex| Some((codex, held.remove(&codex.pid)?)))
            .flat_map(|(codex, held)| {
                let Held {
                    started,
                    cwd,
                    served,
                    rollouts,
                } = held;
                rollouts.into_iter().map(move |path| Open {
                    path,
                    pid: codex.pid,
                    started,
                    cwd: cwd.clone(),
                    served,
                    in_chatgpt: codex.in_chatgpt,
                })
            })
            .collect();
        open.sort();
        open.dedup_by(|a, b| a.path == b.path);
        open
    }

    /// Reports the open rollouts this device's settings show.
    fn report_shown(&mut self, hub: &Hub, mut open: Vec<Open>, now: Timestamp) {
        let all = open.clone();
        if !shows_chatgpt(hub) {
            self.hide_chatgpt(hub, &mut open);
        }
        self.report(hub, &open, now);
        self.tell_unshown(hub, &all, &open);
    }

    /// Tells the hub which folders the open rollouts work in that no lead
    /// agent stands for: the ones a setting hides, the ones you deleted, and
    /// sub-agents, which can have a folder of their own. Someone works there
    /// all the same.
    fn tell_unshown(&mut self, hub: &Hub, all: &[Open], shown: &[Open]) {
        let hidden: Vec<Open> = (all.iter())
            .filter(|entry| !shown.contains(entry))
            .cloned()
            .collect();
        read_into(&mut self.unshown, &hidden, self.clock);
        let stands = |entry: &&Open| {
            rollout::thread_id(&entry.path).is_some_and(|thread| {
                let lead = names::agent(Vendor::Codex, &thread);
                hub.get(&EntityKey::Agent(lead)).is_some()
            })
        };
        let folder = |entry: &Open| {
            let read = self.rollouts.get(&entry.path);
            let said = read.or_else(|| self.unshown.get(&entry.path))?;
            let named = said.rollout.meta.as_ref()?.cwd.clone();
            named.or_else(|| entry.cwd.clone())
        };
        let folders = (all.iter())
            .filter(|entry| !stands(entry))
            .map(folder)
            .collect();
        hub.set_unshown(folders);
    }

    /// Leaves out the ChatGPT app's threads. The ones shown until now go at
    /// once: they didn't end, so they don't stay as ended agents.
    fn hide_chatgpt(&self, hub: &Hub, open: &mut Vec<Open>) {
        let shown = open
            .extract_if(.., |entry| entry.in_chatgpt)
            .filter_map(|entry| rollout::thread_id(&entry.path))
            .map(|thread| names::agent(Vendor::Codex, &thread))
            .filter(|agent| self.reported.contains(agent));
        hub.apply(shown.map(|agent| Change::Remove {
            key: EntityKey::Agent(agent),
        }));
    }

    /// Reads the open rollouts and makes the hub's Codex agents match them.
    fn report(&mut self, hub: &Hub, open: &[Open], now: Timestamp) {
        self.read_rollouts(open);
        self.read_titles();
        let agents = self.agents(hub, open, now);
        let ids: HashSet<AgentId> = agents.iter().map(|agent| agent.id).collect();
        // Other observers report Codex agents too, such as those in
        // containers, so only the ones this observer reported are its own.
        let owned: HashSet<AgentId> = self.reported.union(&ids).copied().collect();
        hub.replace_sessions(
            |entity| matches!(entity, Entity::Agent(agent) if owned.contains(&agent.id)),
            agents.into_iter().map(Entity::Agent),
        );
        self.reported = ids;
        self.report_usage(hub.device().id);
    }

    /// Reads what was added to each open rollout and forgets the closed
    /// ones.
    fn read_rollouts(&mut self, open: &[Open]) {
        read_into(&mut self.rollouts, open, self.clock);
    }

    /// Reads the thread names in each home that has an open rollout.
    fn read_titles(&mut self) {
        let homes: HashSet<PathBuf> = self
            .rollouts
            .keys()
            .filter_map(|path| home_of(path))
            .map(Path::to_path_buf)
            .collect();
        self.titles.retain(|home, _| homes.contains(home));
        for home in homes {
            let titles = self.titles.entry(home.clone()).or_default();
            let names = &mut titles.names;
            let read = titles
                .tail
                .read(&home.join("session_index.jsonl"), |read| match read {
                    Tailed::Restart => names.clear(),
                    Tailed::Line(text) => {
                        if let Ok(line) = serde_json::from_str::<IndexLine>(text) {
                            match line.thread_name.filter(|name| !name.trim().is_empty()) {
                                Some(name) => names.insert(line.id, name),
                                None => names.remove(&line.id),
                            };
                        }
                    }
                });
            if read.is_err() {
                // No index yet, so no thread has a name.
                *titles = Titles::default();
            }
        }
    }

    /// The agents the open rollouts stand for.
    fn agents(&self, hub: &Hub, open: &[Open], now: Timestamp) -> Vec<Agent> {
        let threads: Threads<'_> = open
            .iter()
            .filter_map(|entry| {
                let thread = rollout::thread_id(&entry.path)?;
                let tracked = self.rollouts.get(&entry.path)?;
                Some((thread, (entry, &tracked.rollout)))
            })
            .collect();
        let mut agents: Vec<Agent> = threads
            .keys()
            .filter_map(|thread| self.agent(hub, &threads, thread, now))
            .collect();
        agents.sort_by_key(|agent| agent.id);
        mark_waiting_parents(&mut agents);
        agents
    }

    /// The agent for one open thread. None for a helper, or a rollout that
    /// hasn't said what it is yet.
    fn agent(
        &self,
        hub: &Hub,
        threads: &Threads<'_>,
        thread: &str,
        now: Timestamp,
    ) -> Option<Agent> {
        let (entry, rollout) = *threads.get(thread)?;
        let meta = rollout.meta.as_ref()?;
        let parent = match &meta.source {
            Source::Helper => return None,
            Source::Lead => None,
            Source::Subagent { parent, .. } => Some(agent_id(parent, threads, 0)),
        };
        let id = match parent {
            Some(parent) => names::subagent(parent, thread),
            None => names::agent(Vendor::Codex, thread),
        };
        // The session's own folder, since `codex -C` doesn't change the
        // process's, and a server's is wherever it was started.
        let cwd = meta.cwd.as_deref().or(entry.cwd.as_deref())?;
        if entry.in_chatgpt && is_scratch(cwd) {
            return None;
        }
        let home = home_of(&entry.path);
        let named = home
            .and_then(|home| self.titles.get(home))
            .and_then(|titles| titles.names.get(thread))
            .cloned();
        let given = match &meta.source {
            Source::Subagent { nickname, role, .. } => nickname.clone().or_else(|| role.clone()),
            _ => None,
        };
        let title = named
            .or(given)
            .or_else(|| rollout.first_prompt.clone())
            .unwrap_or_else(|| UNTITLED.to_owned());
        let started_at = meta.started_at.or(rollout.active_at).unwrap_or(now);
        Some(Agent {
            id,
            workspace: hub.locate_folder(cwd),
            parent,
            vendor: Vendor::Codex,
            account: home.and_then(|home| self.account(home, hub.device().id)),
            model: None,
            permission: None,
            session: None,
            vendor_session_id: Some(thread.to_owned()),
            control: Control::Observed,
            // Whoever stops this process to take the session over would
            // end every other session it serves.
            pid: (parent.is_none() && !entry.served).then_some(entry.pid),
            link: AgentLink::Live,
            title,
            activity: if entry.started.is_some_and(|at| rollout.cut_off(at)) {
                Activity::Idle
            } else {
                rollout.activity(now)
            },
            context: rollout.context,
            started_at,
            last_activity_at: rollout.active_at.unwrap_or(started_at).max(started_at),
            branch: None,
            inbox: Default::default(),
            origin: None,
            pulls: Vec::new(),
            taking_over: false,
            asleep: false,
            effort: None,
            running: None,
            moved: None,
            local: None,
            usage: None,
            update: None,
            worktree: None,
            ended_with: None,
            cli: None,
            queued_switch: None,
            mcp: None,
            notify: None,
            takes_messages: false,
            route: None,
        })
    }

    /// The account for a `CODEX_HOME`, when it's one `maxd` watches.
    fn account(&self, home: &Path, device: DeviceId) -> Option<AccountId> {
        self.homes
            .iter()
            .find(|known| known.is(home))
            .map(|known| known.account(device))
    }

    /// Passes the newest rate limits any rollout showed to the usage task
    /// for its account.
    fn report_usage(&self, device: DeviceId) {
        let mut newest: HashMap<AccountId, &Reading> = HashMap::new();
        for (path, tracked) in &self.rollouts {
            let Some(reading) = &tracked.rollout.rate_limits else {
                continue;
            };
            let Some(account) = home_of(path).and_then(|home| self.account(home, device)) else {
                continue;
            };
            let slot = newest.entry(account).or_insert(reading);
            if reading.checked_at > slot.checked_at {
                *slot = reading;
            }
        }
        for (account, reading) in newest {
            usage::report_rollout(account, reading.clone());
        }
    }
}

/// Whether this device shows the threads of the ChatGPT desktop app.
fn shows_chatgpt(hub: &Hub) -> bool {
    match hub.get(&EntityKey::DeviceSettings(hub.device().id)) {
        Some(Entity::DeviceSettings(settings)) => settings.chatgpt_sessions,
        _ => true,
    }
}

/// Whether a folder is one the ChatGPT app made for a chat that's in no
/// project, `~/Documents/Codex/<date>/<chat>`. Such a chat isn't work on
/// anything MaxHQ lists, and on a Mac a look inside its folder makes macOS
/// ask whether `maxd` may read Documents.
fn is_scratch(folder: &Path) -> bool {
    let name = |folder: &Path| Some(folder.file_name()?.to_str()?.to_owned());
    let dated = |day: &Path| {
        name(day).is_some_and(|day| day.parse::<jiff::civil::Date>().is_ok())
            && day.parent().and_then(name).as_deref() == Some("Codex")
    };
    folder.parent().is_some_and(dated)
}

/// The agent ID of a thread. A sub-agent's ID comes from its parent's, so
/// this follows the chain up.
fn agent_id(thread: &str, threads: &Threads<'_>, depth: usize) -> AgentId {
    let source = threads
        .get(thread)
        .and_then(|(_, rollout)| rollout.meta.as_ref())
        .map(|meta| &meta.source);
    match source {
        Some(Source::Subagent { parent, .. }) if depth < MAX_DEPTH => {
            names::subagent(agent_id(parent, threads, depth + 1), thread)
        }
        _ => names::agent(Vendor::Codex, thread),
    }
}

/// Shows an agent that's working while a sub-agent of its own also works
/// as busy in sub-agents.
fn mark_waiting_parents(agents: &mut [Agent]) {
    let parents: HashMap<AgentId, AgentId> = agents
        .iter()
        .filter_map(|agent| Some((agent.id, agent.parent?)))
        .collect();
    let mut waiting = HashSet::new();
    for agent in agents
        .iter()
        .filter(|agent| agent.activity == Activity::Busy)
    {
        let mut current = agent.parent;
        for _ in 0..MAX_DEPTH {
            let Some(parent) = current else {
                break;
            };
            if !waiting.insert(parent) {
                break;
            }
            current = parents.get(&parent).copied();
        }
    }
    for agent in agents {
        if agent.activity == Activity::Busy && waiting.contains(&agent.id) {
            agent.activity = Activity::BusyInSubagents;
        }
    }
}

/// The `CODEX_HOME` a rollout lives in, from its path
/// `<home>/sessions/YYYY/MM/DD/rollout-*.jsonl`.
fn home_of(rollout: &Path) -> Option<&Path> {
    let sessions = rollout.ancestors().nth(4)?;
    if sessions.file_name()? != "sessions" {
        return None;
    }
    sessions.parent()
}

#[cfg(test)]
mod tests {
    use super::*;
    use maxhq_protocol::ids::BootId;
    use maxhq_protocol::model::{ContextUsage, Device};
    use maxhq_protocol::state::Change;

    const LEAD: &str = "0199f0a1-7c1e-7a52-9d1e-3f4a5b6c7d8e";
    const SUB: &str = "0199f0b2-1111-7222-8333-944455566677";
    const HELPER: &str = "0199f0d4-3333-7444-8555-b66677788899";

    fn hub() -> Hub {
        Hub::new(
            Device {
                id: DeviceId::derive("test"),
                name: "mac".into(),
                os: "macos".into(),
                boot_id: BootId("b".into()),
                maxd_version: "0.1.0".into(),
                winding_down_until: None,
                restart: None,
                workspace_host: None,
                build: None,
                target: None,
                wsl: None,
                mac_service: None,
                low_disks: Vec::new(),
                limits: None,
            },
            HashMap::new(),
        )
    }

    fn at(text: &str) -> Timestamp {
        clock::parse_utc(text).unwrap()
    }

    /// A `CODEX_HOME` in a temporary folder, removed afterward.
    struct TempHome {
        root: PathBuf,
        home: Home,
        day: PathBuf,
    }

    impl TempHome {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("maxd-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            let dir = root.join(".codex");
            let day = dir.join("sessions/2026/10/24");
            std::fs::create_dir_all(&day).unwrap();
            let real = dir.canonicalize().unwrap();
            let day = real.join("sessions/2026/10/24");
            Self {
                root,
                home: Home { dir, real },
                day,
            }
        }

        /// Writes a rollout for `thread` and returns its path, as `lsof`
        /// would show it.
        fn rollout(&self, time: &str, thread: &str, text: &str) -> PathBuf {
            let path = self
                .day
                .join(format!("rollout-2026-10-24T{time}-{thread}.jsonl"));
            std::fs::write(&path, text).unwrap();
            path
        }

        fn append(&self, path: &Path, text: &str) {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new().append(true).open(path).unwrap();
            file.write_all(text.as_bytes()).unwrap();
        }
    }

    impl Drop for TempHome {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn agents(hub: &Hub) -> Vec<Agent> {
        let mut agents: Vec<Agent> = hub
            .snapshot()
            .entities
            .into_iter()
            .filter_map(|entity| match entity {
                Entity::Agent(agent) => Some(agent),
                _ => None,
            })
            .collect();
        agents.sort_by_key(|agent| agent.title.clone());
        agents
    }

    fn open(path: &Path, pid: u32) -> Open {
        Open {
            path: path.to_path_buf(),
            pid,
            started: None,
            cwd: Some(PathBuf::from("/Users/dev")),
            served: false,
            in_chatgpt: false,
        }
    }

    /// A rollout the background server that terminals share holds open.
    fn served(path: &Path) -> Open {
        Open {
            served: true,
            ..open(path, 50200)
        }
    }

    /// A rollout the ChatGPT app's own server holds open.
    fn in_chatgpt(path: &Path) -> Open {
        Open {
            served: true,
            in_chatgpt: true,
            ..open(path, 50300)
        }
    }

    /// Writes a rollout under the ID its first line gives it.
    fn write(temp: &TempHome, text: &str) -> PathBuf {
        let meta: serde_json::Value = serde_json::from_str(text.lines().next().unwrap()).unwrap();
        let thread = meta["payload"]["id"].as_str().unwrap();
        temp.rollout("10-00-00", thread, text)
    }

    /// Each agent shown, as its title and whether it runs.
    fn shown(hub: &Hub) -> Vec<(String, bool)> {
        agents(hub)
            .into_iter()
            .map(|agent| (agent.title, agent.link == AgentLink::Live))
            .collect()
    }

    /// Turns the ChatGPT app's sessions on or off for the hub's device.
    fn show_chatgpt(hub: &Hub, on: bool) {
        let mut settings = crate::hub::default_settings(hub.device());
        settings.chatgpt_sessions = on;
        hub.apply([Change::Upsert {
            value: Entity::DeviceSettings(settings),
        }]);
    }

    #[test]
    fn open_rollouts_become_agents_and_closed_ones_go() {
        let temp = TempHome::new("codex-observe");
        let lead = temp.rollout("09-12-03", LEAD, include_str!("codex/fixtures/lead.jsonl"));
        let sub = temp.rollout(
            "09-30-41",
            SUB,
            include_str!("codex/fixtures/subagent.jsonl"),
        );
        // A review helper the sub-agent's rollout stands in for.
        let helper_text = include_str!("codex/fixtures/subagent.jsonl").replacen(
            &format!(
                r#""source":{{"subagent":{{"thread_spawn":{{"parent_thread_id":"{LEAD}","depth":1,"agent_path":null,"agent_nickname":"Ada","agent_role":"explorer"}}}}}}"#
            ),
            r#""source":{"subagent":"review"}"#,
            1,
        );
        assert!(helper_text.contains(r#""source":{"subagent":"review"}"#));
        let helper = temp.rollout("09-31-00", HELPER, &helper_text);
        std::fs::write(
            temp.home.real.join("session_index.jsonl"),
            include_str!("codex/fixtures/session_index.jsonl"),
        )
        .unwrap();
        // The lead starts a new turn and waits on its sub-agent.
        temp.append(
            &lead,
            "{\"timestamp\":\"2026-10-24T13:30:40.000Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"model_context_window\":258400}}\n",
        );

        let hub = hub();
        let device = hub.device().id;
        // Another observer's Codex agent, which this one must leave alone.
        let elsewhere = AgentId::derive("in a container");
        let other = Agent {
            id: elsewhere,
            workspace: hub.locate_folder(Path::new("/srv/other")),
            parent: None,
            vendor: Vendor::Codex,
            account: None,
            model: None,
            permission: None,
            session: None,
            vendor_session_id: Some("x".into()),
            control: Control::Observed,
            pid: Some(7),
            link: AgentLink::Live,
            title: "Elsewhere".into(),
            activity: Activity::Idle,
            context: None,
            started_at: Timestamp(1),
            last_activity_at: Timestamp(1),
            branch: None,
            inbox: Default::default(),
            origin: None,
            pulls: Vec::new(),
            taking_over: false,
            asleep: false,
            effort: None,
            running: None,
            moved: None,
            local: None,
            usage: None,
            update: None,
            worktree: None,
            ended_with: None,
            cli: None,
            queued_switch: None,
            mcp: None,
            notify: None,
            takes_messages: false,
            route: None,
        };
        hub.apply([Change::Upsert {
            value: Entity::Agent(other.clone()),
        }]);

        let mut watcher = Watcher::new(vec![temp.home.clone()]);
        let now = at("2026-10-24T13:31:00Z");
        watcher.report(
            &hub,
            &[open(&lead, 50100), open(&sub, 50100), open(&helper, 50100)],
            now,
        );

        let lead_id = names::agent(Vendor::Codex, LEAD);
        let account = temp.home.account(device);
        let workspace = hub.locate_folder(Path::new("/Users/dev/src/my app"));
        let shown = agents(&hub);
        let titles: Vec<&str> = shown.iter().map(|agent| agent.title.as_str()).collect();
        assert_eq!(
            titles,
            ["Ada", "Dark mode toggle", "Elsewhere"],
            "the helper is hidden"
        );

        let [sub_agent, lead_agent, still_other] = &shown[..] else {
            unreachable!()
        };
        assert_eq!(lead_agent.id, lead_id);
        assert_eq!(lead_agent.parent, None);
        assert_eq!(lead_agent.pid, Some(50100));
        assert_eq!(lead_agent.account, Some(account));
        assert_eq!(lead_agent.workspace, workspace);
        assert_eq!(lead_agent.control, Control::Observed);
        assert_eq!(lead_agent.vendor_session_id.as_deref(), Some(LEAD));
        assert_eq!(lead_agent.activity, Activity::BusyInSubagents);
        assert_eq!(lead_agent.started_at, at("2026-10-24T13:12:03.100Z"));
        assert_eq!(lead_agent.last_activity_at, at("2026-10-24T13:30:40Z"));

        assert_eq!(sub_agent.id, names::subagent(lead_id, SUB));
        assert_eq!(sub_agent.parent, Some(lead_id));
        assert_eq!(sub_agent.pid, None);
        assert_eq!(sub_agent.account, Some(account));
        assert_eq!(sub_agent.activity, Activity::Busy);
        assert_eq!(
            sub_agent.context,
            Some(ContextUsage {
                used_tokens: 9_100,
                window_tokens: 128_000,
            })
        );
        assert_eq!(still_other, &other);

        // The sub-agent's rate limits are newer than the lead's, so they
        // go to the usage task.
        let reading = usage::rollout_reading(account).map(|reading| reading.checked_at);
        assert_eq!(reading, Some(at("2026-10-24T13:30:44Z")));

        // The lead finishes. The sub-agent's thread closes, and its
        // rollout with it.
        temp.append(
            &lead,
            "{\"timestamp\":\"2026-10-24T13:31:10.000Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\"}}\n",
        );
        let later = at("2026-10-24T13:31:12Z");
        watcher.report(&hub, &[open(&lead, 50100)], later);
        let shown = agents(&hub);
        let titles: Vec<&str> = shown.iter().map(|agent| agent.title.as_str()).collect();
        assert_eq!(titles, ["Dark mode toggle", "Elsewhere"]);
        assert_eq!(
            shown[0].activity,
            Activity::DoneUnread,
            "a finished turn you haven't seen"
        );

        // The process exits. The lead stays, ended, so you can continue
        // it.
        watcher.report(&hub, &[], later);
        let shown = agents(&hub);
        assert_eq!(shown.len(), 2);
        assert_eq!(shown[0].id, lead_id);
        assert!(matches!(shown[0].link, AgentLink::Down { .. }));
        assert_eq!(shown[0].pid, None);
        assert_eq!(shown[1], other);
    }

    #[test]
    fn sessions_of_every_kind_show_and_codexs_own_threads_do_not() {
        let temp = TempHome::new("codex-kinds");
        let shared = write(&temp, include_str!("codex/fixtures/shared.jsonl"));
        let exec = write(&temp, include_str!("codex/fixtures/exec.jsonl"));
        let editor = write(&temp, include_str!("codex/fixtures/editor.jsonl"));
        let chatgpt = write(&temp, include_str!("codex/fixtures/chatgpt.jsonl"));
        let scratch = write(&temp, include_str!("codex/fixtures/chatgpt-scratch.jsonl"));
        let internal = write(&temp, include_str!("codex/fixtures/internal.jsonl"));
        let hub = hub();
        let mut watcher = Watcher::new(vec![temp.home.clone()]);
        watcher.report(
            &hub,
            &[
                served(&shared),
                served(&internal),
                open(&exec, 50100),
                Open {
                    pid: 50400,
                    ..served(&editor)
                },
                in_chatgpt(&chatgpt),
                in_chatgpt(&scratch),
            ],
            at("2026-10-24T14:00:30Z"),
        );
        let found: Vec<(String, Option<u32>)> = agents(&hub)
            .into_iter()
            .map(|agent| (agent.title, agent.pid))
            .collect();
        // Only a process that runs one session can be stopped for it.
        assert_eq!(
            found,
            [
                ("Explain this query".to_owned(), None),
                ("Fix the login page".to_owned(), None),
                ("Sort the orders by date".to_owned(), None),
                ("Write the release notes".to_owned(), Some(50100)),
            ]
        );
    }

    #[test]
    fn a_session_that_ends_in_a_shared_server_stays_while_others_go_on() {
        let temp = TempHome::new("codex-shared");
        let first = write(&temp, include_str!("codex/fixtures/shared.jsonl"));
        let second = write(&temp, include_str!("codex/fixtures/editor.jsonl"));
        let hub = hub();
        let mut watcher = Watcher::new(vec![temp.home.clone()]);
        let now = at("2026-10-24T14:01:00Z");
        watcher.report(&hub, &[served(&first), served(&second)], now);
        watcher.report(&hub, &[served(&second)], now);
        assert_eq!(
            shown(&hub),
            [
                ("Explain this query".to_owned(), true),
                ("Sort the orders by date".to_owned(), false),
            ]
        );
        // One terminal that runs its own session has only replaced it, as
        // `/new` does.
        let alone = |path: &Path| open(path, 50100);
        let hub = self::hub();
        let mut watcher = Watcher::new(vec![temp.home.clone()]);
        watcher.report(&hub, &[alone(&first)], now);
        watcher.report(&hub, &[alone(&second)], now);
        assert_eq!(shown(&hub), [("Explain this query".to_owned(), true)]);
    }

    #[test]
    fn the_chatgpt_apps_sessions_go_and_come_with_the_setting() {
        let temp = TempHome::new("codex-chatgpt");
        let chatgpt = write(&temp, include_str!("codex/fixtures/chatgpt.jsonl"));
        let shared = write(&temp, include_str!("codex/fixtures/shared.jsonl"));
        let open = [in_chatgpt(&chatgpt), served(&shared)];
        let hub = hub();
        let mut watcher = Watcher::new(vec![temp.home.clone()]);
        let now = at("2026-10-24T14:01:00Z");
        let mut look = |hub: &Hub| {
            watcher.report_shown(hub, open.to_vec(), now);
            shown(hub)
        };
        let app = ("Fix the login page".to_owned(), true);
        let terminal = ("Sort the orders by date".to_owned(), true);
        assert_eq!(look(&hub), [app.clone(), terminal.clone()], "on by default");
        assert_eq!(hub.unshown(), Some(Vec::new()));
        show_chatgpt(&hub, false);
        // It didn't end, so it doesn't stay as a session that did.
        assert_eq!(look(&hub), std::slice::from_ref(&terminal));
        assert_eq!(look(&hub), std::slice::from_ref(&terminal));
        // Someone works in its folder all the same.
        assert_eq!(
            hub.unshown(),
            Some(vec![PathBuf::from("/Users/dev/src/api")])
        );
        show_chatgpt(&hub, true);
        assert_eq!(look(&hub), [app, terminal]);
        assert_eq!(hub.unshown(), Some(Vec::new()));
    }

    #[test]
    fn a_session_that_doesnt_say_where_it_is_is_somewhere() {
        let temp = TempHome::new("codex-nowhere");
        let empty = write(&temp, include_str!("codex/fixtures/shared.jsonl"));
        std::fs::write(&empty, "").unwrap();
        let hub = hub();
        let mut watcher = Watcher::new(vec![temp.home.clone()]);
        watcher.report_shown(&hub, vec![served(&empty)], at("2026-10-24T14:01:00Z"));
        assert_eq!(hub.unshown(), None);
    }

    #[test]
    fn a_turn_a_crash_cut_off_isnt_busy_once_you_resume_the_session() {
        let temp = TempHome::new("codex-crash");
        let text = include_str!("codex/fixtures/exec.jsonl");
        // Codex dies after your prompt, and the file says no more.
        let cut: String = text
            .lines()
            .take(4)
            .map(|line| format!("{line}\n"))
            .collect();
        let path = write(&temp, &cut);
        let hub = hub();
        let mut watcher = Watcher::new(vec![temp.home.clone()]);
        let mut activity = |started: &str| {
            let entry = Open {
                started: Some(at(started)),
                ..open(&path, 50100)
            };
            watcher.report(&hub, &[entry], at("2026-10-24T14:30:00Z"));
            agents(&hub)[0].activity.clone()
        };
        // A long step writes nothing for minutes, and it's still running.
        assert_eq!(activity("2026-10-24T14:00:00Z"), Activity::Busy);
        assert_eq!(activity("2026-10-24T14:20:00Z"), Activity::Idle);
        // The next turn runs in the new process.
        temp.append(
            &path,
            "{\"timestamp\":\"2026-10-24T14:25:00.000Z\",\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n",
        );
        assert_eq!(activity("2026-10-24T14:20:00Z"), Activity::Busy);
    }

    #[test]
    fn a_chat_in_no_project_is_told_by_its_folder() {
        for (folder, scratch) in [
            ("/Users/dev/Documents/Codex/2026-10-24/a-soup-for", true),
            ("/Users/dev/Documents/Codex/2026-10-24", false),
            ("/Users/dev/Documents/Codex/site/2026-10-24", false),
            ("/Users/dev/Documents/notes/2026-10-24/a", false),
            ("/Users/dev/src/codex", false),
            ("/", false),
        ] {
            assert_eq!(is_scratch(Path::new(folder)), scratch, "{folder}");
        }
    }

    #[test]
    fn a_rollout_names_its_home() {
        assert_eq!(
            home_of(Path::new("/h/.codex/sessions/2026/10/24/rollout-x.jsonl")),
            Some(Path::new("/h/.codex"))
        );
        assert_eq!(
            home_of(Path::new("/h/.codex/archived/2026/10/24/rollout-x.jsonl")),
            None
        );
        assert_eq!(home_of(Path::new("/rollout-x.jsonl")), None);
    }

    /// Runs one pass against this device and prints what it found, with no
    /// titles, prompts or paths. Run it with
    /// `cargo test -p maxd -- --ignored real_codex_sessions --nocapture`.
    #[test]
    #[ignore = "reads this device's processes and Codex rollouts"]
    fn real_codex_sessions() {
        let processes = process::list();
        let codex = process::codex(&processes, std::process::id());
        let pids: Vec<u32> = codex.iter().map(|codex| codex.pid).collect();
        let held = Looks::default().look(&pids, &usage::homes());
        println!("processes: {}, Codex: {}", processes.len(), codex.len());
        for codex in &codex {
            let held = held.get(&codex.pid);
            println!(
                "  {} in ChatGPT {}, a server {:?}, open rollouts {}",
                codex.pid,
                codex.in_chatgpt,
                held.map(|held| held.served),
                held.map_or(0, |held| held.rollouts.len())
            );
        }
        let hub = hub();
        let mut watcher = Watcher::new(usage::homes());
        watcher.pass(&hub, Timestamp::now());
        for agent in agents(&hub) {
            println!(
                "agent: sub-agent {}, {:?}, process {:?}, context {:?}, account {}",
                agent.parent.is_some(),
                agent.activity,
                agent.pid,
                agent.context,
                agent.account.is_some()
            );
        }
        let passes = 50;
        let started = std::time::Instant::now();
        for _ in 0..passes {
            watcher.pass(&hub, Timestamp::now());
        }
        println!("a pass takes {:?}", started.elapsed() / passes);
    }
}
