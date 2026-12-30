// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Your messages to sub-agents. One goes to the sub-agent itself while it
//! runs and its driver can reach it, which [`Agent::takes_messages`] says.
//! Any other goes to its lead, as one that names the sub-agent, so the lead
//! can pass it on. So does one its sub-agent never read, because it ended
//! first or its CLI did, or because `maxd` restarted: what waits is stored
//! with the lead in that form.
//!
//! Only a person writes to a sub-agent itself. It's told that such a message
//! is from the user, so an agent's tools never get to send one.

use maxhq_protocol::context::InlineRef;
use maxhq_protocol::ids::{AgentId, IdempotencyKey};
use maxhq_protocol::message::{SendMode, SUB_AGENT_MESSAGES_SINCE};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::timeline::{Delivery, ItemBody, ItemId, TimelineEvent, TimelineItem};

use super::timeline::Timeline;
use super::{is_queued, Manager};

/// What the ID of a message starts with that a sub-agent didn't read, while
/// it waits for the lead's CLI.
const FOR_LEAD: &str = "maxhq-sub-";

/// `text`, for the lead of the sub-agent called `title`.
fn for_lead(title: &str, text: &str) -> String {
    format!("For your sub-agent \"{title}\": {text}")
}

/// A message that waited for a sub-agent, as it waits for `lead`.
fn handed(lead: AgentId, title: &str, mut item: TimelineItem) -> TimelineItem {
    item.id = ItemId(format!("{FOR_LEAD}{}", item.id.0));
    item.agent = lead;
    item.ordinal = 0;
    if let ItemBody::UserMessage { text, .. } = &mut item.body {
        *text = for_lead(title, text);
    }
    item
}

impl Manager {
    /// The agent that gets the message `key` you wrote to `agent`, whose
    /// lead is `lead`. One the lead gets for a sub-agent says so in `text`.
    /// A slash command acts on the whole session, so the lead gets it as it
    /// is.
    pub(super) fn recipient(
        &self,
        key: IdempotencyKey,
        agent: AgentId,
        lead: AgentId,
        text: &mut String,
    ) -> AgentId {
        if agent == lead || self.is_command(lead, text) {
            return lead;
        }
        let Some(sub) = self.subs.get(&agent) else {
            return lead;
        };
        let knows = |protocol: &u32| *protocol >= SUB_AGENT_MESSAGES_SINCE;
        if sub.takes_messages && self.yours.get(&key).is_some_and(knows) {
            return agent;
        }
        *text = for_lead(&sub.title, text);
        lead
    }

    /// Whether `text` starts with one of the slash commands `lead`'s CLI
    /// lists.
    fn is_command(&self, lead: AgentId, text: &str) -> bool {
        let Some(name) = text
            .strip_prefix('/')
            .and_then(|rest| rest.split_whitespace().next())
        else {
            return false;
        };
        let Some(Entity::AgentCommands(listed)) = self.hub.get(&EntityKey::AgentCommands(lead))
        else {
            return false;
        };
        (listed.commands.iter())
            .any(|command| command.name == name || command.aliases.iter().any(|each| each == name))
    }

    /// The conversations with messages of yours to `lead`'s session: its own,
    /// and its sub-agents', which you can write to as well.
    pub(super) fn conversations_with(&self, lead: AgentId) -> impl Iterator<Item = &Timeline> {
        std::iter::once(lead)
            .chain(self.subs_of(lead))
            .filter_map(|agent| self.timelines.get(&agent))
    }

    /// The pills in `item`, when it's a message of yours that went to its
    /// agent. A sub-agent's timeline shows what its lead told it as sent, so
    /// there only one that joined its work is yours.
    pub(super) fn pills_of_yours<'a>(&self, item: &'a TimelineItem) -> &'a [InlineRef] {
        let sub = self.parents.contains_key(&item.agent);
        match &item.body {
            ItemBody::UserMessage { refs, delivery, .. }
                if *delivery == Delivery::Steer || (*delivery == Delivery::Sent && !sub) =>
            {
                refs
            }
            _ => &[],
        }
    }

    /// Hands a message its sub-agent never read to the sub-agent's lead.
    pub(super) fn hand_up(&mut self, item: TimelineItem) {
        let Some(title) = self.subs.get(&item.agent).map(|sub| sub.title.clone()) else {
            return;
        };
        let lead = self.lead_of(item.agent);
        let item = handed(lead, &title, item);
        self.timeline_events(vec![(lead, TimelineEvent::Upsert { item })]);
        self.send_handed(lead);
    }

    /// Sends a lead the messages its sub-agents didn't read. Without a CLI
    /// they wait with the rest of its queue, which goes once one is up.
    pub(super) fn send_handed(&mut self, lead: AgentId) {
        let up = self
            .held
            .get(&lead)
            .and_then(|held| self.session_of(held))
            .and_then(|session| self.holds.get(&session))
            .is_some_and(|hold| hold.exit.is_none());
        if up {
            self.send_queued(lead, SendMode::Steer, |item| item.0.starts_with(FOR_LEAD));
        }
    }

    /// The messages that wait for a lead's sub-agents, as the lead would get
    /// them, to store with it.
    pub(super) fn waiting_in_subs(&self, lead: AgentId) -> Vec<TimelineItem> {
        self.subs_of(lead)
            .iter()
            .filter_map(|agent| Some((self.subs.get(agent)?, self.timelines.get(agent)?)))
            .flat_map(|(sub, timeline)| {
                (timeline.kept().filter(|item| is_queued(item)))
                    .map(|item| handed(lead, &sub.title, item.clone()))
            })
            .collect()
    }
}
