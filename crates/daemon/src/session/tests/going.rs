// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Messages on their way from an agent's queue to its CLI as `maxd`
//! restarts. Each arrives once: one the CLI has isn't sent again, and one
//! it never got is.

use maxhq_protocol::switching::{SwitchAsk, SwitchChange};

use super::*;
use crate::drive::message_name;

/// How long an idle CLI has to show a message it may have, and a bit.
const SETTLED: Duration = Duration::from_secs(6);

/// Another message the agent's CLI shows as sent, at `at`.
fn shown(agent: AgentId, id: &str, text: &str, at: Timestamp) -> (AgentId, TimelineEvent) {
    let mut item = switch::said(agent, id, text);
    item.started_at = Some(at);
    upsert(agent, item)
}

/// What Codex calls its copy of the message that went with `key`.
fn named(key: IdempotencyKey) -> String {
    format!("codex:local:{}", message_name(Some(key)))
}

impl Harness {
    /// A Codex agent with `texts` on their way to its app-server, which
    /// hasn't answered. Gives the keys they went with.
    async fn unanswered(&mut self, texts: &[&str]) -> (AgentId, SessionId, Vec<IdempotencyKey>) {
        let (agent, server) = self.start_codex("thread-1").await;
        let change = SwitchChange::Effort {
            effort: Some("low".into()),
        };
        let ask = SwitchAsk::Queue { change };
        let outcome = self
            .act(|key| ClientMessage::SwitchAgent { key, agent, ask })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
        for text in texts {
            assert_eq!(self.send(agent, text).await, ActionOutcome::Done);
        }
        self.vendors.leave("send");
        self.idles(agent, server, Vec::new()).await;
        eventually("the messages on their way", || {
            self.vendors.left().len() == texts.len()
        })
        .await;
        (agent, server, self.vendors.left())
    }

    /// The app-server says the agent sits idle, and `timeline`.
    async fn idles(
        &self,
        agent: AgentId,
        server: SessionId,
        timeline: Vec<(AgentId, TimelineEvent)>,
    ) {
        let say = Say {
            agents: vec![self.codex_agent("thread-1", Activity::Idle)],
            timeline,
            ..Say::default()
        };
        assert_eq!(say.agents[0].id, agent);
        self.say(server, &say).await;
    }

    /// Restarts `maxd`, whose new run has the thread adopted again.
    async fn restarts(&mut self) {
        let adopts = self.count("adopt");
        self.boot();
        eventually("the thread adopted again", || self.count("adopt") > adopts).await;
        tokio::time::sleep(QUIET).await;
    }

    /// Lets an idle CLI's time to show a message pass.
    async fn settles(&self) {
        self.clock.advance(SETTLED);
        tokio::time::sleep(QUIET).await;
    }

    /// Waits until `text` went to a CLI `times` times, letting that time pass
    /// again while it hasn't, since the idle CLI's word can come in late.
    async fn goes(&self, text: &str, times: usize) {
        eventually("it goes again", || {
            self.clock.advance(SETTLED);
            self.times(text) >= times
        })
        .await;
        self.settles().await;
        assert_eq!(self.times(text), times, "{text} goes again, once");
    }

    /// How often the message `text` went to a CLI.
    fn times(&self, text: &str) -> usize {
        self.count(&format!("send {text}"))
    }
}

/// The messages that wait in the agent's queue, as stored.
fn waits(h: &Harness, agent: AgentId) -> usize {
    h.stored(agent).queued.len()
}

#[tokio::test]
async fn a_message_codex_has_but_didnt_answer_goes_once() {
    let mut h = Harness::new();
    let (agent, server, keys) = h.unanswered(&["Only once"]).await;
    let sent = h.clock.wall();
    h.stop().await;
    h.restarts().await;
    assert_eq!(
        h.times("Only once"),
        1,
        "nobody knows yet whether it's there"
    );
    assert_eq!(waits(&h, agent), 1);

    // Codex shows it, and no longer waits.
    let there = vec![shown(agent, &named(keys[0]), "Only once", sent)];
    h.idles(agent, server, there).await;
    eventually("an empty queue", || waits(&h, agent) == 0).await;
    h.settles().await;
    assert_eq!(h.times("Only once"), 1);
    assert!(h.stored(agent).going.is_empty());
}

#[tokio::test]
async fn only_messages_from_the_queue_are_named_after_their_action() {
    let mut h = Harness::new();
    let (agent, _, keys) = h.unanswered(&["Only once"]).await;
    // What the CLI names is what's stored to look for.
    assert_eq!(h.vendors.named(), keys);
    assert_eq!(h.stored(agent).going[0].key, keys[0]);
    // Your own message can come again under its key, and a CLI skips a name
    // it has seen.
    let key = IdempotencyKey::generate();
    h.phone.send(ClientMessage::SendInput {
        key,
        agent,
        input: UserInput {
            text: "And this".into(),
            attachments: Vec::new(),
            refs: Vec::new(),
        },
        mode: SendMode::Queue,
    });
    h.logged("send And this").await;
    assert_eq!(h.vendors.named(), keys);
}

#[tokio::test]
async fn a_message_codex_never_got_goes_again() {
    let mut h = Harness::new();
    let (agent, server, _) = h.unanswered(&["Only once"]).await;
    h.stop().await;
    // A turn that runs may still be about to show it.
    h.restarts().await;
    let busy = Say {
        agents: vec![h.codex_agent("thread-1", Activity::Busy)],
        ..Say::default()
    };
    h.say(server, &busy).await;
    h.settles().await;
    assert_eq!(h.times("Only once"), 1);
    h.idles(agent, server, Vec::new()).await;
    h.goes("Only once", 2).await;

    // It's on its way again, so another restart asks the same.
    let keys = h.vendors.left();
    h.stop().await;
    h.restarts().await;
    let there = vec![shown(agent, &named(keys[1]), "Only once", h.clock.wall())];
    h.idles(agent, server, there).await;
    eventually("an empty queue", || waits(&h, agent) == 0).await;
    h.settles().await;
    assert_eq!(h.times("Only once"), 2);
}

#[tokio::test]
async fn a_message_codex_answered_goes_once_though_maxd_didnt_store_that() {
    let mut h = Harness::new();
    let (agent, server, keys) = h.unanswered(&["Only once"]).await;
    let before = h.stored(agent);
    assert_eq!((before.queued.len(), before.going.len()), (1, 1));
    let sent = h.clock.wall();
    let answer = Say {
        results: vec![(keys[0], ActionOutcome::Done)],
        ..Say::default()
    };
    h.say(server, &answer).await;
    eventually("it's stored", || waits(&h, agent) == 0).await;
    h.stop().await;
    // `maxd` was killed before that.
    h.db.put_held(agent, &before).expect("it's stored");
    let history = vec![TimelineItem {
        started_at: Some(sent),
        ..switch::said(agent, &named(keys[0]), "Only once")
    }];
    h.vendors.set_history("thread-1", history);
    h.restarts().await;
    h.settles().await;
    assert_eq!(h.times("Only once"), 1);
    assert_eq!(waits(&h, agent), 0);
}

#[tokio::test]
async fn the_same_words_twice_are_two_messages() {
    // Codex names its copies after the messages, or an older one doesn't.
    for names in [true, false] {
        let mut h = Harness::new();
        let (agent, server, keys) = h.unanswered(&["Go on", "Go on"]).await;
        let sent = h.clock.wall();
        h.stop().await;
        h.restarts().await;
        let id = match names {
            true => named(keys[0]),
            false => "codex:u1".to_owned(),
        };
        h.idles(agent, server, vec![shown(agent, &id, "Go on", sent)])
            .await;
        eventually("one that left the queue", || waits(&h, agent) == 1).await;
        // More news of the first doesn't stand for the second.
        let news = reply(agent, "a9", "Going", ItemStatus::Completed);
        h.idles(agent, server, vec![upsert(agent, news)]).await;
        h.goes("Go on", 3).await;
    }
}

#[tokio::test]
async fn words_you_sent_before_dont_stand_for_a_new_message() {
    let mut h = Harness::new();
    let (agent, server, _) = h.unanswered(&["Go on"]).await;
    let earlier = Timestamp(h.clock.wall().0 - 60_000);
    h.stop().await;
    h.restarts().await;
    let old = vec![shown(agent, "codex:u1", "Go on", earlier)];
    h.idles(agent, server, old).await;
    h.goes("Go on", 2).await;
}

#[tokio::test]
async fn a_queue_reads_in_an_older_maxd_and_from_one() {
    let mut h = Harness::new();
    let (agent, _, _) = h.unanswered(&["Only once"]).await;
    h.stop().await;
    // An older one skips the marks, and finds the message as it always did.
    let mut record = serde_json::to_value(h.stored(agent)).expect("it serializes");
    let fields = record.as_object_mut().expect("it's an object");
    assert!(fields.remove("going").is_some());
    let queued: Vec<TimelineItem> =
        serde_json::from_value(fields["queued"].clone()).expect("the same shape as before");
    assert!(matches!(
        &queued[..],
        [TimelineItem {
            status: ItemStatus::Pending,
            body: ItemBody::UserMessage { text, delivery: Delivery::Queued, .. },
            ..
        }] if text == "Only once"
    ));

    // What that one stored has none, and its message still goes.
    h.db.put_held(agent, &record).expect("it's stored");
    h.restarts().await;
    eventually("the message", || h.times("Only once") == 2).await;
}

#[tokio::test]
async fn a_message_you_take_back_after_a_restart_never_goes() {
    let mut h = Harness::new();
    let (agent, _, _) = h.unanswered(&["Only once"]).await;
    h.stop().await;
    h.restarts().await;
    let item = h.stored(agent).queued[0].id.clone();
    let outcome = h
        .act(|key| ClientMessage::CancelQueued { key, agent, item })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.settles().await;
    assert_eq!(h.times("Only once"), 1);
    assert!(h.stored(agent).going.is_empty());
}
