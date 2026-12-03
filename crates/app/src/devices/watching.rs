// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which agents someone looks at in this app: on the desktop, the ones
//! whose panes show in the window with focus, and on the phone, the one in
//! front while the app is active. Every device hears it, again each time
//! its link comes back, and frees the CLI of an agent nobody looks at once
//! it idles, while its timeline stays open for the view. Until the app
//! first says, a device counts every timeline it has open, as it does for
//! an app from before [`WATCHING_SINCE`].
//!
//! [`WATCHING_SINCE`]: maxhq_protocol::message::WATCHING_SINCE

use std::sync::{Arc, Mutex};

use maxhq_protocol::ids::{AgentId, LinkId};
use maxhq_protocol::ClientMessage;

use super::push::reads;
use super::{connected, lock, Connector, Core, Devices, LinkControl};

/// What the app says it watches.
#[derive(Default)]
pub(super) struct Watching {
    /// What it last said, sorted, or `None` before it first said.
    agents: Mutex<Option<Vec<AgentId>>>,
    /// Lets one report out at a time, so the last a device gets is the
    /// newest.
    turn: tokio::sync::Mutex<()>,
}

impl<C: Connector> Devices<C> {
    /// Says which agents someone looks at now. Every device the app links
    /// to hears it when it changed.
    pub fn set_watching(&self, agents: impl IntoIterator<Item = AgentId>) {
        if self.core.keep_watching(agents) {
            let core = Arc::clone(&self.core);
            self.core
                .runtime
                .spawn(async move { core.send_watching(None).await });
        }
    }
}

impl<L: LinkControl> Core<L> {
    /// Keeps what the app watches, and says whether that changed.
    pub(super) fn keep_watching(&self, agents: impl IntoIterator<Item = AgentId>) -> bool {
        let mut agents: Vec<_> = agents.into_iter().collect();
        agents.sort_unstable();
        agents.dedup();
        let before = lock(&self.watching.agents).replace(agents.clone());
        before.as_ref() != Some(&agents)
    }

    /// Tells the devices on the links up now, or just link `only`'s, what
    /// the app watches. Each send reads it once it has its turn, so one
    /// that waited never lands after a newer one. A `maxd` too old to read
    /// it doesn't get it, and keeps counting every open timeline.
    pub(super) async fn send_watching(&self, only: Option<LinkId>) {
        let _turn = self.watching.turn.lock().await;
        let Some(agents) = lock(&self.watching.agents).clone() else {
            return;
        };
        let message = ClientMessage::Watching { agents };
        let ids = match only {
            Some(id) => vec![id],
            None => lock(&self.links).keys().copied().collect(),
        };
        let ids: Vec<_> = self.view.read(|merge| {
            ids.into_iter()
                .filter(|id| connected(merge, *id) && reads(merge, *id, &message))
                .collect()
        });
        for id in ids {
            let Some(link) = self.link(id) else { continue };
            if let Err(error) = link.send(message.clone()).await {
                tracing::debug!(%id, %error, "a device didn't hear which agents the app watches");
            }
        }
    }

    /// Tells a device that came up on link `id` what the app watches, once
    /// the app has said. Its `maxd` counts every open timeline until then.
    pub(super) fn watching_came_up(self: &Arc<Self>, id: LinkId) {
        if lock(&self.watching.agents).is_none() {
            return;
        }
        let core = Arc::clone(self);
        self.runtime
            .spawn(async move { core.send_watching(Some(id)).await });
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use maxhq_client::{LinkEvent, LinkSpec};
    use maxhq_protocol::ids::{AgentId, LinkId};
    use maxhq_protocol::link::LinkState;
    use maxhq_protocol::message::WATCHING_SINCE;
    use maxhq_protocol::ClientMessage;

    use crate::devices::tests::{harness, wait_until, Call, Harness};
    use crate::merge::tests::{connected, link_state, unreachable};
    use crate::registry::Registry;
    use crate::tests::block_on;
    use crate::view::Shown;

    /// Has `spec`'s link report `state`, from a `maxd` at `protocol`.
    fn report(h: &Harness, spec: &LinkSpec, state: LinkState, protocol: u32) {
        let LinkEvent::Link(mut link) = link_state(spec, state) else {
            unreachable!("link_state reports a link");
        };
        link.protocol = Some(protocol);
        h.report(spec.id, LinkEvent::Link(link));
    }

    /// What each link heard about watching since the last call.
    fn heard(h: &Harness) -> Vec<(LinkId, Vec<AgentId>)> {
        h.fake
            .calls()
            .into_iter()
            .filter_map(|(id, call)| match call {
                Call::Send(ClientMessage::Watching { agents }) => Some((id, agents)),
                _ => None,
            })
            .collect()
    }

    /// Waits for a link to hear what the app watches, and gives the last
    /// one that did.
    fn next(h: &Harness) -> (LinkId, Vec<AgentId>) {
        wait_until("no device heard what the app watches", || {
            h.fake
                .record()
                .calls
                .iter()
                .any(|(_, call)| matches!(call, Call::Send(ClientMessage::Watching { .. })))
        });
        heard(h).pop().expect("a report came")
    }

    /// The agents of the next report.
    fn agents(h: &Harness) -> Vec<AgentId> {
        next(h).1
    }

    /// `agents` sorted, as the app sends them.
    fn sorted<const N: usize>(mut agents: [AgentId; N]) -> Vec<AgentId> {
        agents.sort_unstable();
        agents.to_vec()
    }

    fn shown(focused: Option<AgentId>, visible: &[AgentId], active: bool) -> Shown {
        Shown {
            focused,
            visible: visible.to_vec(),
            active,
        }
    }

    #[test]
    fn only_panes_in_a_window_with_focus_count_as_watched() {
        let registry = Registry::in_memory().unwrap();
        let a = registry.add("dev@devbox").unwrap();
        let h = harness(registry, None);
        h.fake.record().up.insert(a.id);
        report(&h, &a, connected(), WATCHING_SINCE);
        let (one, two) = (AgentId::derive("one"), AgentId::derive("two"));
        let say = |window: &str, shown: Shown| {
            h.view.set_shown(window, shown);
            h.devices.set_watching(h.view.watching());
        };

        // A window with focus counts every pane it shows, not just the one
        // with focus.
        say("main", shown(Some(one), &[one, two], true));
        assert_eq!(agents(&h), sorted([one, two]));

        // The same window without focus counts nothing.
        say("main", shown(None, &[one, two], false));
        assert!(agents(&h).is_empty());

        // A second window that takes focus counts its own panes only.
        say("other", shown(None, &[two], true));
        assert_eq!(agents(&h), [two]);

        // A hidden window shows nothing, even when it had focus.
        say("other", Shown::default());
        assert!(agents(&h).is_empty());

        // The first window takes focus back, and then closes.
        say("main", shown(Some(one), &[one], true));
        assert_eq!(agents(&h), [one]);
        h.view.forget_window("main");
        h.devices.set_watching(h.view.watching());
        assert!(agents(&h).is_empty());

        // Saying the same again sends nothing.
        h.devices.set_watching([]);
        std::thread::sleep(Duration::from_millis(100));
        assert!(heard(&h).is_empty());
    }

    #[test]
    fn the_newest_window_to_take_focus_wins() {
        let registry = Registry::in_memory().unwrap();
        let h = harness(registry, None);
        let (one, two) = (AgentId::derive("one"), AgentId::derive("two"));

        // The main window's blur hasn't come in, but the other has focus.
        h.view.set_shown("main", shown(None, &[one], true));
        h.view.set_shown("other", shown(None, &[two], true));
        assert_eq!(h.view.watching(), [two]);
    }

    #[test]
    fn a_device_hears_it_when_its_link_comes_back_and_an_old_one_never_does() {
        let registry = Registry::in_memory().unwrap();
        let new = registry.add("dev@devbox").unwrap();
        let old = registry.add("dev@ws-alpha").unwrap();
        let h = harness(registry, None);
        for spec in [&new, &old] {
            h.fake.record().up.insert(spec.id);
        }

        // Before the app says, a link that comes up hears nothing, so its
        // maxd counts every open timeline.
        report(&h, &new, connected(), WATCHING_SINCE);
        std::thread::sleep(Duration::from_millis(100));
        assert!(heard(&h).is_empty());

        let one = AgentId::derive("one");
        h.devices.set_watching([one]);
        assert_eq!(next(&h), (new.id, vec![one]));

        // A link that drops and comes back hears it again.
        report(&h, &new, unreachable(), WATCHING_SINCE);
        report(&h, &new, connected(), WATCHING_SINCE);
        assert_eq!(next(&h), (new.id, vec![one]));

        // A maxd from before never hears it, as it comes up or after.
        report(&h, &old, connected(), WATCHING_SINCE - 1);
        h.devices.set_watching([]);
        assert_eq!(next(&h), (new.id, Vec::new()));
        std::thread::sleep(Duration::from_millis(100));
        assert!(heard(&h).is_empty());
    }

    #[test]
    fn the_phone_watches_what_is_in_front_while_the_app_is_active() {
        let registry = Registry::in_memory().unwrap();
        let a = registry.add("dev@devbox").unwrap();
        let h = harness(registry, None);
        h.fake.record().up.insert(a.id);
        report(&h, &a, connected(), WATCHING_SINCE);
        let (agent, dispatcher) = (AgentId::derive("agent"), AgentId::derive("dispatcher"));

        // Open, the agent on screen and the dispatcher's sheet both count.
        block_on(h.devices.set_foreground(true));
        assert!(agents(&h).is_empty());
        h.devices.show_agent(Some(agent));
        assert_eq!(agents(&h), [agent]);
        h.devices.show_dispatcher(Some(dispatcher));
        assert_eq!(agents(&h), sorted([agent, dispatcher]));

        // In the background nothing does, by the time it returns.
        block_on(h.devices.set_foreground(false));
        assert_eq!(heard(&h).pop(), Some((a.id, Vec::new())));

        // Back in front, both count again.
        block_on(h.devices.set_foreground(true));
        assert_eq!(agents(&h), sorted([agent, dispatcher]));
    }
}
