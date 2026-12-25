// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The notifications of an agent that go to the agent that started it. One
//! that asked for them with `notify` hears each as a message, with the
//! kind, title and text you would have seen, so it can test notifications
//! or run helpers without you hearing from them. Who hears what is
//! [`maxhq_core::notify::audience`]'s to say: the notification log runs the
//! rules and hands what's for a starter to [`crate::hub::Hub::tell_starter`].
//!
//! A starter that also wakes when the agent finishes gets one message for
//! both: the wake waits a moment for the notification of the same turn. The
//! notification may never come, as when it would have repeated the last
//! one, and then the wake goes by itself.
//!
//! Something that waits on you never ends with an agent that can't hear it.
//! The hub sees that for a starter on this device, and the device of one
//! elsewhere answers whether it got through, so otherwise it comes to you.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use maxhq_core::hooks::template::inert;
use maxhq_core::notify::audience;
use maxhq_core::notify::Alert;
use maxhq_protocol::agents::{Actor, AgentOrigin, PeerWake, WakeTurn};
use maxhq_protocol::ids::{AgentId, AttentionId, DeviceId};
use maxhq_protocol::model::Inbox;
use maxhq_protocol::notices::NoticeKind;
use maxhq_protocol::notify::{NotifyAsk, NotifyLevel, StarterNote};
use maxhq_protocol::processes::AgentWait;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::tasks::Maker;
use serde_json::json;
use tracing::{debug, warn};

use super::agent_tools::{framed_title, Calling, DATA_TITLE};
use super::Manager;
use crate::hub::StarterAlert;

/// How long another device has to take a notification that waits on you,
/// before it comes to you instead.
const REACHED_WITHIN: Duration = Duration::from_secs(60);

/// How long a wake waits for the notification of the same turn. The log
/// raises it as soon as the hub shows the turn's end.
const TOGETHER: Duration = Duration::from_secs(2);

/// The wakes that wait for their notification, by the agent they're about.
#[derive(Debug, Default)]
pub(super) struct Starters {
    held: HashMap<AgentId, Held>,
}

/// A wake that waits.
#[derive(Debug)]
struct Held {
    until: Instant,
    /// The device its caller is on.
    device: DeviceId,
    wake: PeerWake,
}

impl Starters {
    /// When the next wake has waited long enough.
    pub(super) fn deadline(&self) -> Option<Instant> {
        self.held.values().map(|held| held.until).min()
    }
}

/// Whether the caller that asked for `asked` gets a notification as well
/// when the agent's turn ends as `turn` says.
fn comes_along(asked: NotifyAsk, turn: WakeTurn) -> bool {
    let alert = match turn {
        WakeTurn::Finished => Alert::Done,
        // Which prompt it is makes no difference to who hears it.
        WakeTurn::NeedsInput => Alert::NeedsInput(AttentionId::derive("")),
        WakeTurn::Stopped => return false,
    };
    audience::reaches_starter(asked, alert)
}

impl Manager {
    /// What a new agent is started with for its notifications: what its
    /// caller asks for, but never louder than the caller is itself.
    pub(super) fn notify_passed_on(&self, caller: Calling, asked: NotifyAsk) -> NotifyAsk {
        let Some(lead) = caller.agent else {
            return asked;
        };
        let own = self.hub.inbox(lead).notify;
        let started = self.held.get(&lead).and_then(|held| held.origin);
        started
            .map(|origin| origin.notify)
            .unwrap_or_default()
            .passed_on(own, asked)
    }

    /// What a fork of the agent, or the one it goes on as on another
    /// device, keeps of who hears it.
    pub(super) fn notify_taken_along(&self, agent: AgentId) -> Option<NotifyLevel> {
        match self.hub.get(&EntityKey::Agent(agent)) {
            Some(Entity::Agent(agent)) => audience::taken_along(&agent),
            _ => None,
        }
    }

    /// Keeps `level` as your pick for an agent that takes over another
    /// one's.
    pub(super) fn keep_notify(&mut self, agent: AgentId, level: Option<NotifyLevel>) {
        if level.is_some() {
            let inbox = Inbox {
                notify: level,
                ..self.hub.inbox(agent)
            };
            self.write_inbox(agent, inbox);
        }
    }

    /// Sends a wake to its caller, on `device`. One whose notification goes
    /// to the caller too waits for it first.
    pub(super) fn wake_or_hold(&mut self, device: DeviceId, asked: NotifyAsk, wake: PeerWake) {
        if !comes_along(asked, wake.turn) {
            return self.send_wake(device, wake);
        }
        if device == self.device {
            // The caller goes on waiting meanwhile, not done.
            self.reply_sent(wake.parent, AgentWait::Agents { count: 1 });
        }
        let held = Held {
            until: self.clock.now() + TOGETHER,
            device,
            wake,
        };
        if let Some(before) = self.starters.held.insert(held.wake.agent, held) {
            debug!(agent = %before.wake.agent, "a newer turn's wake took the place of one that waited");
        }
    }

    /// Sends the wakes whose notification didn't come.
    pub(super) fn wakes_due(&mut self) {
        let now = self.clock.now();
        let due: Vec<AgentId> = (self.starters.held.iter())
            .filter(|(_, held)| held.until <= now)
            .map(|(agent, _)| *agent)
            .collect();
        for agent in due {
            if let Some(held) = self.starters.held.remove(&agent) {
                self.send_wake(held.device, held.wake);
            }
        }
    }

    /// Hands a notification to the agent that started the one it's about,
    /// with the wake that waited for it.
    pub(super) fn starter_alert(&mut self, alert: StarterAlert) {
        let StarterAlert { agent, note } = alert;
        let Some(origin) = self.held.get(&agent).and_then(|held| held.origin) else {
            return;
        };
        let held = self.starters.held.remove(&agent).map(|held| held.wake);
        let Some((device, parent)) = self.starter_of(&origin) else {
            debug!(%agent, "nobody here started this agent, so nobody hears its notification");
            if waits(note.kind) {
                self.hub.starter_reached(agent, false);
            }
            return;
        };
        if device == self.device && !self.held.contains_key(&parent) {
            return;
        }
        let wake = held.or_else(|| {
            let view = self.agent_now(agent)?;
            Some(PeerWake {
                permission: origin.permission,
                parent,
                agent,
                title: view.title,
                vendor: view.vendor,
                device_name: self.hub.device().name.clone(),
                turn: if waits(note.kind) {
                    WakeTurn::NeedsInput
                } else {
                    WakeTurn::Finished
                },
                note: None,
            })
        });
        if let Some(wake) = wake {
            let note = Some(Box::new(note));
            self.send_wake(device, PeerWake { note, ..wake });
        }
    }

    /// The agent that started one with `origin`, and its device: for a
    /// task's run, the agent that made the task, as far as this device keeps
    /// the task.
    fn starter_of(&self, origin: &AgentOrigin) -> Option<(DeviceId, AgentId)> {
        match origin.by {
            Actor::Agent { agent } => Some((origin.device, agent)),
            Actor::Task { task } => match self.task_maker(task)? {
                Maker::Tools {
                    origin:
                        AgentOrigin {
                            by: Actor::Agent { agent },
                            device,
                            ..
                        },
                } => Some((device, agent)),
                _ => None,
            },
            Actor::Key { .. } => None,
        }
    }

    /// Sends a wake to its caller, on `device`.
    pub(super) fn send_wake(&mut self, device: DeviceId, wake: PeerWake) {
        if device == self.device {
            self.reply_sent(wake.parent, AgentWait::Agents { count: 1 });
            return self.queue_wake(&wake);
        }
        // The caller is on another device, which gets the wake over its
        // link. A lost one is only a missed nudge, as read_agent still works,
        // but what waits on you mustn't get lost, so you hear that instead.
        let waits = wake.note.as_ref().is_some_and(|note| waits(note.kind));
        let agent = wake.agent;
        let (peers, hub) = (self.agent_tools.peers.clone(), self.hub.clone());
        tokio::spawn(async move {
            let sent = tokio::time::timeout(REACHED_WITHIN, peers.wake(device, wake)).await;
            let reached = match sent {
                Ok(Ok(())) => true,
                Ok(Err(err)) => {
                    warn!(%device, %err, "couldn't wake a caller on another device");
                    false
                }
                Err(_) => {
                    warn!(%device, "a caller's device didn't take its wake in time");
                    false
                }
            };
            if waits {
                hub.starter_reached(agent, reached);
            }
        });
    }
}

/// Whether a notification of this kind is about something that waits on
/// you.
pub(super) fn waits(kind: NoticeKind) -> bool {
    matches!(
        kind,
        NoticeKind::Question
            | NoticeKind::Permission
            | NoticeKind::Input
            | NoticeKind::Error
            | NoticeKind::Action
    )
}

/// What a caller reads of a notification it asked for: whose it is, whether
/// you got it, and the notification itself.
pub(super) fn note_text(wake: &PeerWake, note: &StarterNote) -> String {
    let who = match (note.yours_too, waits(note.kind)) {
        (true, _) => "The user got it too.",
        (false, true) => {
            "The user didn't get it. The agent waits on the user, who only finds it under Needs \
             you in MaxHQ, so tell them if it matters."
        }
        (false, false) => "The user didn't get it.",
    };
    let shown = json!({
        "kind": note.kind,
        "title": note.title,
        "place": note.place,
        "text": note.text,
    });
    let tag = format!("notification-{}", crate::hooks::deliver::frame());
    format!(
        "[MaxHQ] A notification from agent {} ({} on {}), which came to you as its `notify` \
         says. {who} Read the agent with read_agent, id {}. {DATA_TITLE} So does the \
         notification.\n\n<{tag}>\n{}\n</{tag}>",
        framed_title(&wake.title),
        wake.vendor.name(),
        wake.device_name,
        wake.agent,
        inert(&shown.to_string()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use maxhq_protocol::ids::PermissionId;
    use maxhq_protocol::model::Vendor;

    #[test]
    fn a_note_says_what_you_would_have_read_and_whether_you_did() {
        let wake = PeerWake {
            permission: PermissionId::derive("p"),
            parent: AgentId::derive("parent"),
            agent: AgentId::derive("child"),
            title: "Dummy".into(),
            vendor: Vendor::Claude,
            device_name: "devbox".into(),
            turn: WakeTurn::Finished,
            note: None,
        };
        let note = StarterNote {
            kind: NoticeKind::Finished,
            title: "Dummy".into(),
            place: Some("app on devbox".into()),
            text: "Finished: All \"green\".".into(),
            yours_too: false,
        };
        let text = note_text(&wake, &note);
        assert!(text.contains("The user didn't get it."), "{text}");
        assert!(!text.contains("Needs you"), "{text}");
        let shown = text.lines().nth(3).expect("the notification itself");
        let shown: serde_json::Value = serde_json::from_str(shown).expect("it's JSON");
        assert_eq!(shown["kind"], "finished");
        assert_eq!(shown["title"], "Dummy");
        assert_eq!(shown["place"], "app on devbox");
        assert_eq!(shown["text"], "Finished: All \"green\".");

        let asks = StarterNote {
            kind: NoticeKind::Permission,
            yours_too: false,
            ..note.clone()
        };
        assert!(note_text(&wake, &asks).contains("under Needs you"));
        let both = StarterNote {
            yours_too: true,
            ..asks
        };
        assert!(note_text(&wake, &both).contains("The user got it too."));
    }

    #[test]
    fn a_wake_waits_only_for_a_notification_that_comes() {
        use NotifyAsk::{NeedsOwner, None, Owner, Starter};
        use WakeTurn::{Finished, NeedsInput, Stopped};
        for (asked, turn, along) in [
            (Owner, Finished, false),
            (NeedsOwner, NeedsInput, false),
            (Starter, Finished, true),
            (Starter, NeedsInput, true),
            (Starter, Stopped, false),
            (None, Finished, false),
            (None, NeedsInput, true),
        ] {
            assert_eq!(comes_along(asked, turn), along, "{asked:?} {turn:?}");
        }
    }
}
