// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Taking an agent back to just before one of your messages. This takes
//! back the conversation only: files, commits and whatever else the agent
//! did stay, and the answer to `ReadRewind` names them first.
//!
//! The vendor's CLI copies its session up to there, the step a fork is
//! made with too. The first message of a session leaves nothing to copy,
//! so a new session starts.

use std::path::Path;

use maxhq_core::rewind::{self, Edited, Point};
use maxhq_core::{fs_ext, skills};
use maxhq_protocol::guest::{ForkEnd, SessionFork};
use maxhq_protocol::ids::{AgentId, IdempotencyKey};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Activity, Vendor};
use maxhq_protocol::processes::AgentWait;
use maxhq_protocol::rewind::{RewindPlan, RewindSession};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::timeline::{ItemBody, TimelineItem, TurnId};
use uuid::Uuid;

use super::fork::{blocking, load, Items};
use super::held::Held;
use super::idem::Outcome;
use super::timeline::Stored;
use super::{refused, Input, Manager};
use crate::drive::{Place, PlaceHost};
use crate::posix_path;

/// The refusal for a sub-agent.
const SUB_AGENT: &str = "A sub-agent can't go back. Take back the agent that started it.";

/// The refusal for the dispatcher, whose plans ran already.
const DISPATCHER: &str = "The dispatcher can't go back to a message.";

/// The refusal for an agent MaxHQ only sees running in a terminal.
const OUTSIDE: &str = "This agent runs in a terminal, so MaxHQ can't take it back. Continue it in \
                       MaxHQ first.";

/// The refusal for an agent that leaves for another device.
const MOVING: &str = "This agent is moving to another device.";

/// The refusal for an agent with messages that still wait for it.
const QUEUED: &str = "A message still waits for this agent. Take it back or let it go first.";

/// The refusal for an agent in a turn.
const WORKING: &str = "This agent is working. Wait for its turn to end or stop it first.";

/// The refusal for an agent whose CLI hasn't ended since you stopped it.
const STOPPING: &str = "This agent is still stopping. Try again once it has.";

/// The refusal for an agent whose sub-agents work.
const SUBS_WORKING: &str = "A sub-agent of this agent is working. Wait for it or stop the agent \
                            first.";

/// The refusal for an agent that asked you something.
const ASKS: &str = "This agent waits for your answer. Answer it or stop the turn first.";

/// The refusal for an agent that waits for its usage limit.
const LIMITED: &str = "This agent carries on once its usage limit resets. Stop it first.";

/// The refusal for an agent whose worktree went, or is being set up.
const NO_TREE: &str = "This agent's worktree isn't there right now. Send the agent a message, \
                       which makes it again, then go back.";

/// What came back for a rewind from off the loop.
pub(super) enum Later {
    /// What going back would do was read, or why the agent can't.
    Read {
        key: IdempotencyKey,
        result: Result<Box<RewindPlan>, String>,
    },
}

impl Manager {
    /// Takes in what came back for a rewind.
    pub(super) fn rewind_later(&mut self, later: Later) {
        match later {
            Later::Read { key, result } => {
                let outcome = match result {
                    Ok(plan) => ActionOutcome::Rewind { plan },
                    Err(reason) => refused(reason),
                };
                self.finish(key, Outcome::Action(outcome));
            }
        }
    }

    /// Reads what taking `agent` back to just before the message that
    /// started `turn` would do, off the loop.
    pub(super) fn read_rewind(
        &self,
        key: IdempotencyKey,
        agent: AgentId,
        turn: TurnId,
    ) -> Option<ActionOutcome> {
        let held = match self.can_go_back(agent) {
            Ok(held) => held,
            Err(outcome) => return Some(*outcome),
        };
        let vendor = held.vendor();
        let guest = held.guest;
        let place = self.place(held);
        let look = SessionFork {
            look: true,
            ..session_before(held, &turn, Uuid::nil())
        };
        // Only a copy needs the folder and the container.
        let copies = self.check_copy(agent, held);
        let items = self.stored_items(agent);
        // A CLI that isn't running remembers no answer it would lose.
        let asks_again = self.session_of(held).is_some();
        let running = self.view(agent).and_then(|agent| agent.running);
        let running = running.filter(|running| running.count > 0);
        let own = held.own_process();
        let (vendors, places) = (self.vendors.clone(), self.places.clone());
        let bytes = self.limits.disk;
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let result = async {
                let reading = (vendors.clone(), places.clone());
                let mut plan = blocking(move || {
                    let (vendors, places) = reading;
                    let items = load(Items::Held(items), &*vendors, &*places, agent, bytes)?;
                    let point = rewind::point(&items, &turn, can_copy(vendor))?;
                    Ok(plan(&items, &point, &place))
                })
                .await?;
                if plan.session == RewindSession::Copy {
                    copies?;
                    if vendor == Vendor::Claude {
                        match guest {
                            Some(workspace) => places.fork_session(workspace, look).await?,
                            None => blocking(move || vendors.claude_fork(&look)).await?,
                        }
                    }
                }
                plan.asks_again = asks_again && plan.session == RewindSession::Copy;
                plan.stays.running_stops = own && running.is_some();
                plan.stays.running = running;
                Ok(Box::new(plan))
            }
            .await;
            let _ = tx.send(Input::Rewind(Box::new(Later::Read { key, result })));
        });
        None
    }

    /// The agent to take back, or why it can't go anywhere now.
    fn can_go_back(&self, agent: AgentId) -> Result<&Held, Box<ActionOutcome>> {
        let refused = |reason: &str| Box::new(refused(reason));
        if self.lead_of(agent) != agent {
            return Err(refused(SUB_AGENT));
        }
        let Some(held) = self.held.get(&agent) else {
            return Err(match self.hub.get(&EntityKey::Agent(agent)) {
                Some(Entity::Agent(found)) if found.parent.is_some() => refused(SUB_AGENT),
                Some(_) => refused(OUTSIDE),
                None => Box::new(ActionOutcome::UnknownAgent),
            });
        };
        if self.is_dispatcher(agent) {
            return Err(refused(DISPATCHER));
        }
        if self.has_left(agent) {
            return Err(refused(MOVING));
        }
        if self.has_queued(agent) {
            return Err(refused(QUEUED));
        }
        let doing = self.view(agent).map(|agent| agent.activity);
        let reason = match doing {
            Some(Activity::BusyInSubagents) => Some(SUBS_WORKING.to_owned()),
            Some(Activity::NeedsInput { .. }) => Some(ASKS.to_owned()),
            Some(Activity::WaitingForLimitReset { .. }) => Some(LIMITED.to_owned()),
            Some(Activity::Waiting { on }) => Some(waits(&on)),
            // What its CLI last said it did ended when you stopped it.
            Some(Activity::Paused { .. }) => self.is_stopping(agent).then(|| STOPPING.to_owned()),
            // A message on its way counts too.
            _ => self.turn_runs(agent).then(|| WORKING.to_owned()),
        };
        match reason {
            Some(reason) => Err(refused(&reason)),
            None => Ok(held),
        }
    }

    /// Whether the agent's CLI can copy its session now: from its folder,
    /// and in its container when it runs in one.
    fn check_copy(&self, agent: AgentId, held: &Held) -> Result<(), String> {
        if self.awaits_worktree(agent) || self.worktree_went(agent) {
            return Err(NO_TREE.to_owned());
        }
        match held.guest {
            Some(guest) => self.check_container(guest),
            None => Ok(()),
        }
    }

    /// Every item of an agent's timeline, to read off the loop.
    fn stored_items(&self, agent: AgentId) -> Vec<Stored<'static>> {
        (self.timelines.get(&agent).into_iter())
            .flat_map(|timeline| timeline.stored())
            .map(Stored::into_owned)
            .collect()
    }
}

/// Whether the vendor's CLI copies a session up to a turn.
fn can_copy(vendor: Vendor) -> bool {
    matches!(vendor, Vendor::Claude | Vendor::Codex)
}

/// Why an agent that waits on `on` can't go back.
fn waits(on: &AgentWait) -> String {
    match on {
        AgentWait::Agents { .. } => "This agent waits on agents it started. Wait for them or stop \
                                     it first."
            .to_owned(),
        AgentWait::Task { name } => {
            format!("This agent waits on {name}, which wakes it. Stop that first.")
        }
        AgentWait::Wakeup { .. } => {
            "This agent wakes by itself in a while. Stop it first.".to_owned()
        }
    }
}

/// The copy of a Claude agent's session up to just before `turn`.
fn session_before(held: &Held, turn: &TurnId, copy: Uuid) -> SessionFork {
    SessionFork {
        config_dir: held.config_dir.to_string_lossy().into_owned(),
        cwd: held.cwd.to_string_lossy().into_owned(),
        session: held.vendor_session.clone(),
        turn: turn.0.strip_prefix("claude:").unwrap_or(&turn.0).to_owned(),
        copy: copy.to_string(),
        busy: false,
        end: ForkEnd::Before,
        look: false,
    }
}

/// What going back to `point` does, but for what still runs.
fn plan(items: &[TimelineItem], point: &Point, place: &Place) -> RewindPlan {
    let gone = &items[point.at..];
    let (replies, messages) = rewind::counts(gone);
    let edited = edited(place);
    let (text, refs, attachments) = match &items[point.message].body {
        ItemBody::UserMessage {
            text,
            refs,
            attachments,
            ..
        } => (text.clone(), refs.clone(), attachments.clone()),
        _ => Default::default(),
    };
    RewindPlan {
        text,
        refs,
        attachments,
        replies,
        // The message itself goes back to the composer.
        messages: messages.saturating_sub(1),
        session: point.session,
        asks_again: false,
        stays: rewind::stays(gone, edited),
    }
}

/// Tells where a file is by the path an edit names, without looking at the
/// disk for the file: in the folder of the agent that runs at `place`, or
/// elsewhere. A container's paths are its own.
fn edited(place: &Place) -> impl Fn(&str) -> Edited {
    let cwd = place.cwd.clone();
    let guest = matches!(place.host, PlaceHost::Guest { .. });
    // A CLI can name the folder by its real path, as macOS's /tmp has.
    let real = (!guest).then(|| fs_ext::canonicalize(&cwd).ok()).flatten();
    move |path| {
        if guest {
            return edited_in_guest(&cwd, path);
        }
        let full = skills::normalize(&cwd.join(path));
        let below = [Some(&cwd), real.as_ref()]
            .into_iter()
            .flatten()
            .find_map(|root| full.strip_prefix(root).ok());
        match below {
            Some(below) => Edited::Inside(below.display().to_string()),
            None => Edited::Outside(full.display().to_string()),
        }
    }
}

/// [`edited`] for a path in a container.
fn edited_in_guest(cwd: &Path, path: &str) -> Edited {
    let cwd = cwd.to_string_lossy();
    let full = posix_path::join(&cwd, path);
    match posix_path::below(&full, &cwd) {
        Some(below) if !posix_path::climbs(&full) => Edited::Inside(below.join("/")),
        _ => Edited::Outside(full),
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    #[test]
    fn a_containers_files_are_judged_by_its_own_paths() {
        let cwd = PathBuf::from("/home/agent/work");
        let place = |path: &str| edited_in_guest(&cwd, path);
        assert_eq!(place("src/a.rs"), Edited::Inside("src/a.rs".into()));
        assert_eq!(
            place("/home/agent/work/./src/a.rs"),
            Edited::Inside("src/a.rs".into())
        );
        for path in [
            "/etc/hosts",
            "/home/agent/workshop/a",
            "/home/agent/work/../a",
        ] {
            assert_eq!(place(path), Edited::Outside(path.into()));
        }
    }
}
