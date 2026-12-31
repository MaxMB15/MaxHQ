// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Saves the files of an agent's checkout around each of its turns, through
//! [`crate::saves`], and keeps which save belongs to which turn.
//!
//! A message that starts a turn waits for the save before it, but never for
//! longer than [`HOLD`]. Past that it goes, and the save goes on. Whatever
//! else you ask of the agent meanwhile sends the message on at once, so
//! nothing overtakes it. A save that fails or is slow changes nothing about
//! the turn.
//!
//! A turn's changes are what differs between its two saves. They count as
//! nobody's in particular when the first save may already hold some of them,
//! when the last one came long after the turn, or when `maxd` wasn't there
//! for all of it. The other agents that worked in the checkout meanwhile are
//! named.
//!
//! Some turns start without a message from here: the vendor's CLI starts the
//! next one of its own queue, or wakes for a command that ended. Those save
//! as soon as they show, which is in time as long as the turn hasn't run a
//! tool yet.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use maxhq_protocol::ids::{AgentId, DeviceId, IdempotencyKey, WorkspaceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Activity, Agent};
use maxhq_protocol::saves::SavedFilesSettings;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{Delivery, ItemBody, TimelineEvent, TimelineItem, TurnId};
use tokio::sync::oneshot;
use tracing::warn;

use super::held::{is_busy, Target};
use super::holders::Checkout;
use super::timeline::is_tool;
use super::{refused, Input, Manager};
use crate::drive::{Action, ActionKey, PlaceHost};
use crate::hub::Moved;
use crate::saves::{self, Limits, NotSaved, Save, Saves, TurnSaves};

/// The longest a message waits for the save before it.
pub(super) const HOLD: Duration = Duration::from_secs(2);

/// How long after a turn ended its last save may be done. One that's done
/// later can hold changes you made since.
const SOON: Duration = Duration::from_secs(5);

/// How long a message that went to the CLI has to start a turn. The next one
/// sent within that time doesn't take a save of its own.
const STARTS_WITHIN: Duration = Duration::from_secs(30);

/// How long a folder that isn't in a checkout isn't looked at again.
const PLAIN_FOR: Duration = Duration::from_secs(10 * 60);

/// What a request about another device's saved files hears.
const ELSEWHERE: &str = "Those files are on another device.";

/// How many ended turns of an agent are remembered, so a late word about
/// one isn't taken for a new turn.
const ENDED_KEPT: usize = 64;

/// Who a save before a turn is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Who {
    /// An agent, by its lead.
    Agent(AgentId),
    /// A Codex agent that doesn't exist until its thread does, by the
    /// request that starts it.
    New(IdempotencyKey),
}

/// What the manager keeps of the saves around turns.
pub(super) struct TurnFiles {
    saves: Saves,
    /// The messages that wait for a save, with what came after each.
    back: HashMap<Who, Back>,
    /// The saves taken for a turn that hasn't shown yet.
    ready: HashMap<Who, Ready>,
    /// The turns whose saves aren't both in.
    turns: Vec<Turn>,
    /// The newest turns of each agent that ended.
    ended: HashMap<AgentId, VecDeque<TurnId>>,
    /// The folders whose last save took longer than a message waits. The
    /// next message there goes at once.
    slow: HashSet<PathBuf>,
    /// The folders that weren't in a checkout, with when that was seen.
    plain: HashMap<PathBuf, Instant>,
    /// Counts the saves asked for.
    asked: u64,
    /// The settings it goes by, once they're read.
    settings: Option<SavedFilesSettings>,
    /// Who waits for the saves of an agent's turns to be in.
    landing: Vec<(AgentId, oneshot::Sender<()>)>,
}

/// A message held back.
struct Back {
    /// When it goes whatever the save does.
    until: Instant,
    /// The message, then what was asked of the agent since.
    actions: Vec<(Target, Action)>,
}

/// A save for a turn that hasn't shown yet.
struct Ready {
    /// The message it was taken for, or none when the CLI started the turn.
    key: Option<IdempotencyKey>,
    /// When that message went to the CLI.
    sent: Option<Instant>,
    first: First,
    cwd: PathBuf,
}

/// The save before a turn: asked for, or in.
#[derive(Clone)]
enum First {
    Asked(u64),
    In(Result<Save, NotSaved>, Timestamp),
}

/// A turn whose saves aren't both in.
struct Turn {
    agent: AgentId,
    turn: TurnId,
    /// When it showed.
    at: Timestamp,
    cwd: PathBuf,
    first: First,
    /// The save after it, once it ended, and when that was.
    last: Option<(u64, Timestamp)>,
    /// When its first tool started.
    worked: Option<Timestamp>,
    saves: TurnSaves,
}

/// What came back for the saves.
pub(super) enum Later {
    /// A save is done, or can't be.
    Saved {
        /// Which one.
        asked: u64,
        cwd: PathBuf,
        /// How long it took, from when it was asked for.
        took: Duration,
        result: Result<Save, NotSaved>,
    },
    /// These agents work in the checkout of an agent's turn.
    Others {
        agent: AgentId,
        turn: TurnId,
        others: Vec<AgentId>,
    },
}

impl TurnFiles {
    pub(super) fn new(saves: Saves) -> Self {
        Self {
            saves,
            back: HashMap::new(),
            ready: HashMap::new(),
            turns: Vec::new(),
            ended: HashMap::new(),
            slow: HashSet::new(),
            plain: HashMap::new(),
            asked: 0,
            settings: None,
            landing: Vec::new(),
        }
    }

    /// The saves on this device.
    pub(super) fn saves(&self) -> &Saves {
        &self.saves
    }

    /// Whether a message to `lead` waits for a save, so its CLI has to stay.
    pub(super) fn holds_back(&self, lead: AgentId) -> bool {
        self.back.contains_key(&Who::Agent(lead))
    }

    /// The agents a message is on its way to, each with its folder. One
    /// that's still being started has no ID yet.
    pub(super) fn about_to_work(&self, now: Instant) -> Vec<(Option<AgentId>, PathBuf)> {
        (self.ready.iter())
            .filter(|(_, ready)| {
                (ready.sent).is_none_or(|sent| now.duration_since(sent) < STARTS_WITHIN)
            })
            .map(|(who, ready)| {
                let agent = match who {
                    Who::Agent(agent) => Some(*agent),
                    Who::New(_) => None,
                };
                (agent, ready.cwd.clone())
            })
            .collect()
    }

    /// Says when the saves of every turn of `agent` are in, or none when
    /// they are already.
    pub(super) fn landed(&mut self, agent: AgentId) -> Option<oneshot::Receiver<()>> {
        self.turns.iter().find(|turn| turn.agent == agent)?;
        let (tell, landed) = oneshot::channel();
        self.landing.push((agent, tell));
        Some(landed)
    }

    /// Tells those who wait for an agent's saves that they're in.
    fn tell_landed(&mut self) {
        let turns = &self.turns;
        let in_now = (self.landing).extract_if(.., |(agent, _)| {
            turns.iter().all(|turn| turn.agent != *agent)
        });
        for (_, tell) in in_now {
            let _ = tell.send(());
        }
    }

    /// The turn of `agent` that runs.
    fn running(&mut self, agent: AgentId) -> Option<&mut Turn> {
        self.turns
            .iter_mut()
            .find(|turn| turn.agent == agent && turn.last.is_none())
    }
}

impl Manager {
    /// When the next message held back goes.
    pub(super) fn saves_deadline(&self) -> Option<Instant> {
        let back = self.files_saved.back.values();
        back.map(|back| back.until).min()
    }

    /// Sends on the messages that waited long enough.
    pub(super) fn saves_due(&mut self) {
        let now = self.clock.now();
        let due: Vec<Who> = (self.files_saved.back.iter())
            .filter(|(_, back)| back.until <= now)
            .map(|(who, _)| *who)
            .collect();
        for who in due {
            let cwd = (self.files_saved.ready.get(&who)).map(|ready| ready.cwd.clone());
            if cwd.as_deref().is_some_and(|cwd| self.files_change_in(cwd)) {
                // An agent's files go back there, and its work would get
                // mixed up with them. The save comes right after.
                if let Some(back) = self.files_saved.back.get_mut(&who) {
                    back.until = now + HOLD;
                }
                continue;
            }
            self.files_saved.slow.extend(cwd);
            self.send_on(who);
        }
    }

    /// Picks up the turns a previous run left under way. `maxd` didn't watch
    /// them meanwhile.
    pub(super) fn load_turn_saves(&mut self) {
        let busy: Vec<(AgentId, PathBuf)> = (self.held.iter())
            .filter(|(_, held)| is_busy(&held.agent.activity) && held.guest.is_none())
            .map(|(lead, held)| (*lead, held.cwd.clone()))
            .collect();
        for (agent, cwd) in busy {
            let (turn, at, mut saves) = match self.db.unfinished_turn_saves(agent) {
                Ok(Some(unfinished)) => unfinished,
                Ok(None) => continue,
                Err(err) => {
                    warn!(%err, %agent, "couldn't read the saves of the agent's turn");
                    continue;
                }
            };
            saves.unwatched = true;
            let first = match (&saves.before, &saves.problem) {
                (Some(save), _) => Ok(save.clone()),
                (None, Some(problem)) => Err(problem.clone()),
                (None, None) => Err(NotSaved::Stopped),
            };
            self.files_saved.turns.push(Turn {
                agent,
                turn,
                at,
                cwd,
                first: First::In(first, at),
                last: None,
                worked: None,
                saves,
            });
        }
    }

    /// The folder to save around the turns of `lead`, or none when it isn't
    /// saved, as in a container or the dispatcher's own.
    fn saved_folder(&self, lead: AgentId) -> Option<(PathBuf, Limits)> {
        let held = self.held.get(&lead)?;
        if held.guest.is_some() || self.is_dispatcher(lead) {
            return None;
        }
        self.folder_to_save(&held.cwd, held.agent.workspace)
    }

    /// `cwd` with how much of it to save, or none when the settings say not
    /// to or it wasn't in a checkout a moment ago.
    fn folder_to_save(&self, cwd: &Path, workspace: WorkspaceId) -> Option<(PathBuf, Limits)> {
        let seen = self.files_saved.plain.get(cwd);
        if seen.is_some_and(|at| self.clock.now().duration_since(*at) < PLAIN_FOR) {
            return None;
        }
        Some((cwd.to_owned(), self.saves_limits(workspace)?))
    }

    /// How much to save of a checkout in `workspace`, or none for nothing.
    pub(super) fn saves_limits(&self, workspace: WorkspaceId) -> Option<Limits> {
        let settings = self.device_settings().saved_files.in_range();
        if !settings.on {
            return None;
        }
        let project = self.workspace_settings(workspace);
        let files = if project.is_some_and(|project| project.save_large) {
            usize::MAX
        } else {
            settings.max_files as usize
        };
        Some(Limits {
            files,
            bytes: saves::most_bytes(&settings),
        })
    }

    /// Goes by `settings` from now on. What they no longer keep goes soon.
    pub(super) fn keep_saves_to(&mut self, settings: SavedFilesSettings) {
        let before = self.files_saved.settings.replace(settings);
        let Some(before) = before.filter(|before| *before != settings) else {
            return;
        };
        let saves = self.files_saved.saves.clone();
        saves.try_again();
        self.files_saved.slow.clear();
        if settings.keep_days < before.keep_days || settings.max_mib < before.max_mib {
            let now = self.clock.wall();
            tokio::task::spawn_blocking(move || saves.keep_to(&settings, now));
        }
    }

    /// Answers `ReadSavedFiles`.
    pub(super) fn read_saved(&mut self, conn: u64, key: IdempotencyKey, device: DeviceId) {
        if device != self.device {
            return self.found(conn, key, refused(ELSEWHERE));
        }
        let saves = self.files_saved.saves.clone();
        self.answer_off_the_loop(conn, key, move || ActionOutcome::SavedFiles {
            space: saves.space(),
        });
    }

    /// Answers `DeleteSavedFiles`. Turns under way end with no save before
    /// them.
    pub(super) fn delete_saved(&mut self, conn: u64, key: IdempotencyKey, device: DeviceId) {
        if device != self.device {
            return self.found(conn, key, refused(ELSEWHERE));
        }
        for turn in &mut self.files_saved.turns {
            turn.first = First::In(Err(NotSaved::Stopped), self.clock.wall());
            turn.saves.before = None;
            turn.saves.problem = Some(NotSaved::Stopped);
        }
        for ready in self.files_saved.ready.values_mut() {
            if matches!(ready.first, First::In(..)) {
                ready.first = First::In(Err(NotSaved::Stopped), self.clock.wall());
            }
        }
        let saves = self.files_saved.saves.clone();
        self.answer_off_the_loop(conn, key, move || match saves.delete_all() {
            Ok(()) => ActionOutcome::Done,
            Err(reason) => refused(format!("Not everything was deleted: {reason}")),
        });
    }

    /// Answers a connection with what `work` gives, which may take a while.
    fn answer_off_the_loop(
        &self,
        conn: u64,
        key: IdempotencyKey,
        work: impl FnOnce() -> ActionOutcome + Send + 'static,
    ) {
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let _ = tx.send(Input::Found {
                conn,
                key,
                outcome: Box::new(work()),
            });
        });
    }

    /// Whether a message to `lead` starts a turn rather than joining one.
    fn starts_turn(&self, lead: AgentId) -> bool {
        self.held
            .get(&lead)
            .is_some_and(|held| !is_busy(&held.agent.activity))
    }

    /// `action`, unless it's a message that starts a turn and has to wait for
    /// the save of the files before it, or comes after one that does. Those
    /// come back through the work list.
    pub(super) fn save_first(&mut self, target: Target, action: Action) -> Option<Action> {
        let key = action.key();
        let (who, folder) = match (&action, target) {
            (
                Action::Start {
                    place,
                    first: Some(_),
                    agent,
                    ..
                },
                _,
            ) => {
                let who = agent.map_or(Who::New(key), Who::Agent);
                let here = place.host == PlaceHost::Local && !place.dispatcher;
                let folder = here
                    .then(|| self.folder_to_save(&place.cwd, place.workspace))
                    .flatten();
                (who, folder)
            }
            (_, Target::Agent(agent)) => {
                let lead = self.lead_of(agent);
                let starts = matches!(&action, Action::Send { agent, .. } if *agent == lead)
                    && self.starts_turn(lead);
                let folder = starts.then(|| self.saved_folder(lead)).flatten();
                (Who::Agent(lead), folder)
            }
            (_, Target::Codex(_)) => return Some(action),
        };
        if let Some(back) = self.files_saved.back.get_mut(&who) {
            let message = matches!(action, Action::Send { .. });
            back.actions.push((target, action));
            // Stopping the agent or changing its mode doesn't wait, and then
            // the message ahead of it doesn't either.
            if !message {
                self.send_on(who);
            }
            return None;
        }
        let Some((cwd, limits)) = folder else {
            return Some(action);
        };
        let now = self.clock.now();
        if let Some(ready) = self.files_saved.ready.get(&who) {
            let just_sent = ready
                .sent
                .is_some_and(|sent| now.duration_since(sent) < STARTS_WITHIN);
            if ready.key == Some(key) || just_sent {
                return Some(action);
            }
        }
        // A start that failed leaves the save before it behind.
        self.files_saved.ready.retain(|who, ready| {
            let old = (ready.sent).is_some_and(|sent| now.duration_since(sent) >= STARTS_WITHIN);
            matches!(who, Who::Agent(_)) || !old
        });
        let ready = Ready {
            key: Some(key),
            sent: None,
            first: First::Asked(self.ask_save(&cwd, limits)),
            cwd: cwd.clone(),
        };
        self.files_saved.ready.insert(who, ready);
        if self.files_saved.slow.contains(&cwd) && !self.files_change_in(&cwd) {
            return Some(action);
        }
        let back = Back {
            until: now + HOLD,
            actions: vec![(target, action)],
        };
        self.files_saved.back.insert(who, back);
        None
    }

    /// Notes that the driver took the action `key`. One it `wrote` nothing
    /// for waits with the driver, so the save before it would be old once it
    /// goes.
    pub(super) fn save_used(&mut self, key: IdempotencyKey, wrote: bool) {
        let now = self.clock.now();
        self.files_saved.ready.retain(|_, ready| {
            if ready.key == Some(key) {
                ready.sent = Some(now);
                return wrote;
            }
            true
        });
    }

    /// The agent that the request `key` started exists now, and the save
    /// before its first turn is its.
    pub(super) fn save_started(&mut self, key: IdempotencyKey, agent: AgentId) {
        if let Some(ready) = self.files_saved.ready.remove(&Who::New(key)) {
            self.files_saved.ready.insert(Who::Agent(agent), ready);
        }
    }

    /// Puts the messages held back for `who` first in the work list, in the
    /// order they came.
    fn send_on(&mut self, who: Who) {
        if let Some(back) = self.files_saved.back.remove(&who) {
            for action in back.actions.into_iter().rev() {
                self.work.push_front(action);
            }
        }
    }

    /// Sends every message on that's held back, as before `maxd` stops.
    pub(super) fn send_all_on(&mut self) {
        let all: Vec<Who> = self.files_saved.back.keys().copied().collect();
        for who in all {
            self.send_on(who);
        }
    }

    /// Asks for a save of the checkout around `cwd`, whose result comes back
    /// with the number this gives.
    fn ask_save(&mut self, cwd: &Path, limits: Limits) -> u64 {
        self.files_saved.asked += 1;
        let asked = self.files_saved.asked;
        let saved = self.files_saved.saves.save(cwd, limits);
        let cwd = cwd.to_owned();
        let tx = self.tx.clone();
        // By the clock a message waits by, so the two agree on what's slow.
        let clock = self.clock.clone();
        let from = clock.now();
        tokio::spawn(async move {
            let result = saved.await;
            let _ = tx.send(Input::Saves(Box::new(Later::Saved {
                asked,
                cwd,
                took: clock.now().duration_since(from),
                result,
            })));
        });
        asked
    }

    /// Something came back for the saves.
    pub(super) fn saves_later(&mut self, later: Later) {
        match later {
            Later::Saved {
                asked,
                cwd,
                took,
                result,
            } => {
                let files = &mut self.files_saved;
                if result == Err(NotSaved::NoCheckout) {
                    files.plain.insert(cwd, self.clock.now());
                } else if took > HOLD {
                    files.slow.insert(cwd);
                } else {
                    files.slow.remove(&cwd);
                }
                self.save_landed(asked, result);
                self.files_saved.tell_landed();
            }
            Later::Others {
                agent,
                turn,
                others,
            } => self.others_worked(agent, &turn, &others),
        }
    }

    /// Hands a finished save to whoever waits for it.
    fn save_landed(&mut self, asked: u64, result: Result<Save, NotSaved>) {
        let now = self.clock.wall();
        let files = &mut self.files_saved;
        let waits = |first: &First| matches!(first, First::Asked(one) if *one == asked);
        if let Some((who, ready)) = files.ready.iter_mut().find(|(_, one)| waits(&one.first)) {
            let who = *who;
            ready.first = First::In(result, now);
            return self.send_on(who);
        }
        if let Some(at) = files.turns.iter().position(|turn| waits(&turn.first)) {
            let who = Who::Agent(files.turns[at].agent);
            if result == Err(NotSaved::NoCheckout) {
                files.turns.remove(at);
            } else {
                files.turns[at].begin_with(result, now);
                self.store_turn(at);
            }
            return self.send_on(who);
        }
        let last =
            (files.turns.iter()).position(|turn| turn.last.is_some_and(|(one, _)| one == asked));
        if let Some(at) = last {
            self.files_saved.turns[at].end_with(result, now);
            self.store_turn(at);
            self.files_saved.turns.remove(at);
            return;
        }
        // Its agent went, so nobody will name it.
        if let Ok(save) = result {
            let saves = self.files_saved.saves.clone();
            tokio::task::spawn_blocking(move || saves.let_go(save));
        }
    }

    /// Stores what's known of the turn at `at` in the list.
    fn store_turn(&self, at: usize) {
        let turn = &self.files_saved.turns[at];
        if let Err(err) = self
            .db
            .put_turn_saves(turn.agent, &turn.turn, turn.at, &turn.saves)
        {
            warn!(%err, agent = %turn.agent, "couldn't store the saves of the agent's turn");
        }
    }

    /// Follows the turns of an agent through what its driver puts on the
    /// timeline: which one runs, and when it ran its first tool.
    pub(super) fn turn_event(&mut self, agent: AgentId, event: &TimelineEvent) {
        let TimelineEvent::Upsert { item } = event else {
            return;
        };
        if self.files_saved.ready.is_empty() && self.files_saved.turns.is_empty() {
            return;
        }
        let lead = self.lead_of(agent);
        if agent == lead
            && let Some(turn) = &item.turn
        {
            self.follow_turn(lead, turn, item);
        }
        let started = item.started_at.unwrap_or_else(|| self.clock.wall());
        if is_tool(&item.body)
            && let Some(running) = self.files_saved.running(lead)
            && (agent != lead || item.turn.as_ref().is_some_and(|turn| running.is(turn)))
        {
            running.worked = Some(running.worked.map_or(started, |at| at.min(started)));
        }
    }

    /// Takes in that `item` of `lead` came in `turn`, which starts that turn
    /// the first time, joins it to the one that runs, or says nothing new.
    fn follow_turn(&mut self, lead: AgentId, turn: &TurnId, item: &TimelineItem) {
        let started = item.started_at.unwrap_or_else(|| self.clock.wall());
        let steers = |item: &TimelineItem| {
            matches!(
                item.body,
                ItemBody::UserMessage {
                    delivery: Delivery::Steer,
                    ..
                }
            )
        };
        let files = &mut self.files_saved;
        let ready = files.ready.get(&Who::Agent(lead));
        let goes_on = ready.is_some_and(|ready| ready.key.is_none());
        let next = ready.is_some();
        let ended = files
            .ended
            .get(&lead)
            .is_some_and(|ended| ended.contains(turn));
        let next = match files.running(lead) {
            Some(running) if running.is(turn) => return,
            // Claude gives a message that steers a turn an ID of its own, and
            // what comes after it has that one.
            Some(running) if !ended && steers(item) => {
                running.saves.joined.push(turn.clone());
                return;
            }
            // A message starts the next turn right after the last one. A
            // late word about an older turn's tool doesn't.
            Some(running) => {
                matches!(item.body, ItemBody::UserMessage { .. }) || started >= running.at
            }
            None => next,
        };
        match (ended, next) {
            (false, true) => self.turn_began(lead, turn.clone()),
            // The CLI goes on with a turn that seemed over, as when a limit
            // it waited for resets.
            (true, true) if goes_on => self.turn_goes_on(lead, turn),
            _ => {}
        }
    }

    /// A turn of `lead` showed.
    fn turn_began(&mut self, lead: AgentId, turn: TurnId) {
        self.turn_over(lead);
        let (first, cwd) = match self.files_saved.ready.remove(&Who::Agent(lead)) {
            Some(ready) => (ready.first, ready.cwd),
            None => {
                let Some((cwd, limits)) = self.saved_folder(lead) else {
                    return;
                };
                (First::Asked(self.ask_save(&cwd, limits)), cwd)
            }
        };
        if matches!(first, First::In(Err(NotSaved::NoCheckout), _)) {
            return;
        }
        let mut turn = Turn {
            agent: lead,
            turn,
            at: self.clock.wall(),
            cwd,
            first: first.clone(),
            last: None,
            worked: None,
            saves: TurnSaves::default(),
        };
        if let First::In(result, at) = first {
            turn.begin_with(result, at);
        }
        self.look_for_others(&turn);
        self.files_saved.turns.push(turn);
        self.store_turn(self.files_saved.turns.len() - 1);
    }

    /// A turn of `lead` that had ended runs again. What changed in between
    /// may be anyone's.
    fn turn_goes_on(&mut self, lead: AgentId, turn: &TurnId) {
        self.files_saved.ready.remove(&Who::Agent(lead));
        if let Some(ended) = self.files_saved.ended.get_mut(&lead) {
            ended.retain(|one| one != turn);
        }
        let waiting =
            (self.files_saved.turns.iter_mut()).find(|one| one.agent == lead && one.turn == *turn);
        if let Some(one) = waiting {
            one.last = None;
            one.saves.late = true;
            return;
        }
        let Some((cwd, _)) = self.saved_folder(lead) else {
            return;
        };
        let Ok(Some(mut saves)) = self.db.turn_saves(lead, turn) else {
            return;
        };
        saves.late = true;
        let at = self.clock.wall();
        let first = saves.before.clone().ok_or(NotSaved::Stopped);
        self.files_saved.turns.push(Turn {
            agent: lead,
            turn: turn.clone(),
            at,
            cwd,
            first: First::In(first, at),
            last: None,
            worked: None,
            saves,
        });
    }

    /// The turn of `lead` that runs, if one does, ended.
    fn turn_over(&mut self, lead: AgentId) {
        let Some(running) = self.files_saved.running(lead) else {
            return;
        };
        let turn = running.turn.clone();
        let joined = running.saves.joined.clone();
        let folder = self.saved_folder(lead);
        let asked = folder.map(|(cwd, limits)| self.ask_save(&cwd, limits));
        let now = self.clock.wall();
        match (asked, self.files_saved.running(lead)) {
            (Some(asked), Some(running)) => running.last = Some((asked, now)),
            // Saving was turned off during the turn.
            _ => (self.files_saved.turns).retain(|one| one.agent != lead || one.turn != turn),
        }
        let ended = self.files_saved.ended.entry(lead).or_default();
        ended.push_back(turn);
        ended.extend(joined);
        while ended.len() > ENDED_KEPT {
            ended.pop_front();
        }
    }

    /// Follows what a lead's driver says it does: when its turn ends, and
    /// when the CLI starts one by itself.
    pub(super) fn turn_reported(&mut self, lead: AgentId, was: &Activity, now: &Activity) {
        let who = Who::Agent(lead);
        match (is_busy(was), is_busy(now)) {
            (worked, false) => {
                self.turn_over(lead);
                // What it was busy with came and went without a turn.
                if worked {
                    self.files_saved.ready.retain(|one, ready| {
                        *one != who || (ready.key.is_some() && ready.sent.is_none())
                    });
                }
            }
            (false, true) => {
                if self.files_saved.ready.contains_key(&who)
                    || self.files_saved.running(lead).is_some()
                {
                    return;
                }
                if let Some((cwd, limits)) = self.saved_folder(lead) {
                    let ready = Ready {
                        key: None,
                        sent: None,
                        first: First::Asked(self.ask_save(&cwd, limits)),
                        cwd,
                    };
                    self.files_saved.ready.insert(who, ready);
                }
            }
            (true, true) => {}
        }
    }

    /// Follows a change of any lead agent's activity: one that stopped
    /// without its driver saying so, and one that starts to work in the
    /// checkout of another's turn.
    pub(super) fn turn_moved(&mut self, moved: &Moved) {
        let agent = moved.agent;
        if self.starts_turn(agent) && self.files_saved.running(agent).is_some() {
            self.turn_over(agent);
        }
        let starts = is_busy(&moved.to) && !moved.from.as_ref().is_some_and(is_busy);
        if starts {
            self.files_give_way(agent);
        }
        if !starts
            || self
                .files_saved
                .turns
                .iter()
                .all(|turn| turn.agent == agent)
        {
            return;
        }
        let Some(folder) = self
            .hub
            .reported(agent)
            .and_then(|agent| self.folder_here(&agent))
        else {
            return;
        };
        let turns: Vec<(AgentId, TurnId, PathBuf)> = (self.files_saved.turns.iter())
            .filter(|turn| turn.agent != agent)
            .map(|turn| (turn.agent, turn.turn.clone(), turn.cwd.clone()))
            .collect();
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let Some(root) = top_of(&folder) else { return };
            for (lead, turn, cwd) in turns {
                if top_of(&cwd).as_ref() == Some(&root) {
                    let _ = tx.send(Input::Saves(Box::new(Later::Others {
                        agent: lead,
                        turn,
                        others: vec![agent],
                    })));
                }
            }
        });
    }

    /// Looks off the loop for the agents that work in the checkout of `turn`
    /// as it starts, sessions in your own terminals included.
    fn look_for_others(&self, turn: &Turn) {
        let busy: Vec<(AgentId, PathBuf)> = (self.hub.leads().into_iter())
            .filter(|agent| agent.id != turn.agent && is_busy(&agent.activity))
            .filter_map(|agent| Some((agent.id, self.folder_here(&agent)?)))
            .collect();
        if busy.is_empty() {
            return;
        }
        let (agent, id, cwd) = (turn.agent, turn.turn.clone(), turn.cwd.clone());
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let Some(root) = top_of(&cwd) else { return };
            let others: Vec<AgentId> = busy
                .into_iter()
                .filter(|(_, folder)| top_of(folder).as_ref() == Some(&root))
                .map(|(agent, _)| agent)
                .collect();
            if !others.is_empty() {
                let _ = tx.send(Input::Saves(Box::new(Later::Others {
                    agent,
                    turn: id,
                    others,
                })));
            }
        });
    }

    /// The folder an agent works in, when it's on this device itself.
    pub(super) fn folder_here(&self, agent: &Agent) -> Option<PathBuf> {
        match self.checkout(agent)? {
            Checkout::Folder(folder) => Some(folder),
            Checkout::Container { .. } => None,
        }
    }

    /// Names the agents that worked in the checkout during a turn.
    fn others_worked(&mut self, agent: AgentId, turn: &TurnId, others: &[AgentId]) {
        let add = |saves: &mut TurnSaves| {
            for other in others {
                if !saves.others.contains(other) {
                    saves.others.push(*other);
                }
            }
        };
        let open =
            (self.files_saved.turns.iter()).position(|one| one.agent == agent && one.turn == *turn);
        if let Some(at) = open {
            add(&mut self.files_saved.turns[at].saves);
            return self.store_turn(at);
        }
        // Its last save was quicker than this look.
        if let Ok(Some(mut saves)) = self.db.turn_saves(agent, turn) {
            add(&mut saves);
            if let Err(err) = self
                .db
                .put_turn_saves(agent, turn, self.clock.wall(), &saves)
            {
                warn!(%err, %agent, "couldn't store who else worked in the checkout");
            }
        }
    }

    /// Forgets the turns of a lead that `maxd` no longer holds. Messages
    /// held back go on to say that it's gone.
    pub(super) fn drop_turns(&mut self, lead: AgentId) {
        self.send_on(Who::Agent(lead));
        self.files_saved.ready.remove(&Who::Agent(lead));
        self.files_saved.turns.retain(|turn| turn.agent != lead);
        self.files_saved.tell_landed();
        self.files_saved.ended.remove(&lead);
        self.forget_lists(lead);
    }

    /// Lets go of every save of an agent you deleted.
    pub(super) fn forget_saves(&self, lead: AgentId) {
        let saves = self.files_saved.saves.clone();
        tokio::task::spawn_blocking(move || saves.forget_agent(lead));
    }
}

impl Turn {
    /// Whether `turn` is this one, or a message that steered it.
    fn is(&self, turn: &TurnId) -> bool {
        self.turn == *turn || self.saves.joined.contains(turn)
    }

    /// The save before it is in, as of `at`.
    fn begin_with(&mut self, result: Result<Save, NotSaved>, at: Timestamp) {
        self.first = First::In(result.clone(), at);
        match result {
            Ok(save) => self.saves.before = Some(save),
            Err(why) => self.saves.problem = Some(why),
        }
    }

    /// The save after it is in, as of `now`.
    fn end_with(&mut self, result: Result<Save, NotSaved>, now: Timestamp) {
        let first_late = match &self.first {
            First::In(_, done) => self.worked.is_some_and(|worked| worked <= *done),
            First::Asked(_) => true,
        };
        let last_late = self.last.is_some_and(|(_, ended)| now > ended.after(SOON));
        self.saves.late |= first_late || last_late;
        match result {
            Ok(save) => self.saves.after = Some(save),
            Err(why) => self.saves.problem = Some(why),
        }
    }
}

/// The top folder of the checkout around `folder`, with no links in its
/// path.
pub(super) fn top_of(folder: &Path) -> Option<PathBuf> {
    let checkout = maxhq_core::git::find_checkout(folder)?;
    checkout.root.canonicalize().ok()
}
