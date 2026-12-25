// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Switches that wait for an agent's turn to end: what goes before what,
//! the new CLI an old one gives way to, and what a failed one keeps back.

use maxhq_protocol::clis::AgentCli;
use maxhq_protocol::switching::{QueuedSwitch, SwitchAsk, SwitchChange, SwitchStage};

use super::idle::idle_claude;
use super::*;

/// A model as a CLI lists it.
fn choice(id: &str, label: &str) -> ModelChoice {
    ModelChoice {
        id: id.into(),
        label: label.into(),
        default: false,
        efforts: vec!["low".into(), "high".into()],
        default_effort: Some("high".into()),
        no_images: false,
    }
}

/// The change to `model` of the agent's own account.
fn to(model: &str) -> SwitchChange {
    SwitchChange::Model {
        model: Some(model.into()),
        account: None,
    }
}

impl Harness {
    /// Asks something of `agent`'s queued switch.
    async fn switching(&mut self, agent: AgentId, ask: SwitchAsk) -> ActionOutcome {
        self.act(|key| ClientMessage::SwitchAgent { key, agent, ask })
            .await
    }

    /// Queues `change` for `agent`, which takes it.
    async fn queue(&mut self, agent: AgentId, change: SwitchChange) {
        let outcome = self.switching(agent, SwitchAsk::Queue { change }).await;
        assert_eq!(outcome, ActionOutcome::Done);
    }

    /// Has the CLI report `agent` doing `activity`.
    async fn does(&self, session: SessionId, agent: AgentId, activity: Activity) {
        let say = Say {
            agents: vec![self.reported(agent, activity)],
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    /// A Claude agent in the middle of a turn, on a conversation a new CLI
    /// can load.
    async fn working_claude(&mut self) -> (AgentId, SessionId) {
        let (agent, session) = idle_claude(self).await;
        self.does(session, agent, Activity::Busy).await;
        (agent, session)
    }

    /// Gives the Claude account the models a CLI lists.
    fn account_lists(&mut self, models: Vec<ModelChoice>) {
        let Some(Entity::Account(mut account)) = self.hub.get(&EntityKey::Account(self.claude))
        else {
            panic!("the Claude account is gone");
        };
        account.models = models;
        self.keep(Entity::Account(account));
    }

    /// Has the CLI in `session` list `models` for the Claude account.
    async fn cli_lists(&self, session: SessionId, models: Vec<ModelChoice>) {
        let say = Say {
            models: vec![(self.claude, models)],
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    /// `agent`'s switch as clients see it.
    fn switch(&self, agent: AgentId) -> Option<QueuedSwitch> {
        self.agent(agent).queued_switch.map(|switch| *switch)
    }

    /// Where `agent`'s switch stands.
    fn stage(&self, agent: AgentId) -> Option<SwitchStage> {
        self.switch(agent).map(|switch| switch.stage)
    }

    /// Waits until `agent` has no switch left.
    async fn switched(&self, agent: AgentId) {
        eventually("the switch made", || self.switch(agent).is_none()).await;
    }

    /// Where the first log entry `entry` is.
    fn at(&self, entry: &str) -> usize {
        let log = self.vendors.log();
        log.iter()
            .position(|logged| logged == entry)
            .unwrap_or_else(|| panic!("no {entry:?} in {log:#?}"))
    }

    /// The text of each message that waits for `agent`, oldest first.
    async fn waiting(&self, agent: AgentId) -> Vec<String> {
        self.items(agent)
            .await
            .into_iter()
            .filter(super::super::is_queued)
            .map(|item| match item.body {
                ItemBody::UserMessage { text, .. } => text,
                _ => String::new(),
            })
            .collect()
    }
}

#[tokio::test]
async fn a_model_picked_during_a_turn_waits_for_it_and_goes_before_the_next_message() {
    let mut h = Harness::new();
    h.account_lists(vec![choice("sonnet", "Sonnet 5.6")]);
    let (agent, session) = h.working_claude().await;

    h.queue(agent, to("sonnet")).await;
    let shown = h.switch(agent).expect("it shows");
    assert_eq!(shown.model.as_deref(), Some("sonnet"));
    assert_eq!(shown.model_label.as_deref(), Some("Sonnet 5.6"));
    assert_eq!(shown.stage, SwitchStage::Turn);
    assert!(!shown.stops_turn, "Claude Code takes one mid-turn");

    // What you send after it waits behind it, and a steer still joins.
    assert_eq!(h.send(agent, "Then test it").await, ActionOutcome::Done);
    let outcome = h
        .send_with(agent, "Mind the cache", Vec::new(), SendMode::Steer)
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.count("model"), 0);
    assert_eq!(h.sent(session), ["hi", "Mind the cache"]);
    assert_eq!(h.waiting(agent).await, ["Then test it"]);

    h.does(session, agent, Activity::Idle).await;
    h.logged("send Then test it").await;
    assert!(h.at("model sonnet") < h.at("send Then test it"));
    h.switched(agent).await;
    assert_eq!(h.stored(agent).model.as_deref(), Some("sonnet"));
    assert!(h.waiting(agent).await.is_empty());
    assert_eq!(h.count("interrupt"), 0);
    assert_eq!(h.holders.sessions(), [session], "the same CLI runs on");
}

#[tokio::test]
async fn an_idle_agent_switches_at_once_and_sits_there() {
    let mut h = Harness::new();
    let (agent, session) = idle_claude(&mut h).await;
    h.queue(agent, to("sonnet")).await;
    h.logged("model sonnet").await;
    h.switched(agent).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.sent(session), ["hi"]);
}

#[tokio::test]
async fn messages_the_cli_had_queued_come_back_and_go_after_the_switch() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    let say = Say {
        timeline: vec![
            upsert(agent, queued(agent, "claude:1", "First")),
            upsert(agent, queued(agent, "claude:2", "Second")),
        ],
        ..Say::default()
    };
    h.say(session, &say).await;

    h.queue(agent, to("sonnet")).await;
    h.logged("cancel claude:2").await;
    assert_eq!(h.send(agent, "Third").await, ActionOutcome::Done);
    assert_eq!(h.waiting(agent).await, ["First", "Second", "Third"]);

    h.does(session, agent, Activity::Idle).await;
    h.logged("send Third").await;
    assert_eq!(h.sent(session), ["hi", "First", "Second", "Third"]);
    assert!(h.at("model sonnet") < h.at("send First"));
}

#[tokio::test]
async fn a_message_the_cli_started_already_is_not_sent_twice() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    let say = Say {
        timeline: vec![upsert(agent, queued(agent, "claude:1", "First"))],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.vendors
        .refuse("cancel", Some("That message already started."));

    h.queue(agent, to("sonnet")).await;
    h.logged("cancel claude:1").await;
    h.does(session, agent, Activity::Idle).await;
    h.logged("model sonnet").await;
    h.switched(agent).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.sent(session), ["hi"], "the CLI runs it itself");
}

#[tokio::test]
async fn picking_again_replaces_it_and_taking_it_back_lets_the_messages_go() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    h.queue(agent, to("sonnet")).await;
    h.queue(agent, to("haiku")).await;
    let effort = Some("low".to_owned());
    h.queue(agent, SwitchChange::Effort { effort }).await;
    let shown = h.switch(agent).expect("it shows");
    assert_eq!(shown.model.as_deref(), Some("haiku"));
    assert_eq!(shown.effort.as_deref(), Some("low"));
    assert!(
        shown.stops_turn,
        "an effort level waits for the turn's end anyway"
    );

    // Keeping the model it runs leaves the effort level.
    let keep = SwitchChange::Model {
        model: None,
        account: None,
    };
    h.queue(agent, keep).await;
    let shown = h.switch(agent).expect("the effort level is left");
    assert_eq!(shown.model, None);

    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    assert_eq!(
        h.switching(agent, SwitchAsk::Cancel).await,
        ActionOutcome::Done
    );
    assert_eq!(h.switch(agent), None);
    // The CLI queues it itself, as without a switch.
    h.logged("send Go on").await;
    h.does(session, agent, Activity::Idle).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!((h.count("model"), h.count("effort")), (0, 0));
}

#[tokio::test]
async fn a_cli_too_old_for_the_model_restarts_first_on_the_same_session() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    h.cli_lists(session, vec![choice("opus", "Opus 5.5")]).await;
    // A newer CLI listed them since. The same ID names a newer model there.
    let newer = vec![choice("opus", "Opus 5.6"), choice("sonnet", "Sonnet 5.6")];
    h.account_lists(newer.clone());

    h.queue(agent, to("opus")).await;
    assert!(h.switch(agent).expect("it shows").stops_turn);
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    tokio::time::sleep(QUIET).await;
    assert!(h.holders.stops(session).is_empty(), "the turn goes on");

    h.does(session, agent, Activity::Idle).await;
    eventually("the new CLI", || h.holders.last() != session).await;
    let new = h.holders.last();
    assert_eq!(
        h.vendors.launches().last().map(|launch| launch.1),
        Some(true),
        "it resumes the session"
    );
    h.cli_lists(new, newer).await;
    eventually("the message", || h.sent(new) == ["Go on"]).await;
    assert!(h.at("model opus") < h.at("send Go on"));
    h.switched(agent).await;
    assert_eq!(h.stored(agent).model.as_deref(), Some("opus"));
}

#[tokio::test]
async fn a_newer_cli_counts_only_for_one_that_lists_no_models() {
    let mut h = Harness::new();
    h.account_lists(vec![choice("sonnet", "Sonnet 5.6")]);
    let (agent, session) = h.working_claude().await;
    let stops = |h: &Harness| h.switch(agent).expect("it shows").stops_turn;
    h.queue(agent, to("sonnet")).await;
    assert!(!stops(&h), "nothing says it's old");

    let mut reported = h.reported(agent, Activity::Busy);
    reported.cli = Some(Box::new(AgentCli {
        version: "2.1.352".into(),
        newer: Some("2.1.358".into()),
    }));
    let say = Say {
        agents: vec![reported],
        ..Say::default()
    };
    h.say(session, &say).await;
    eventually("the restart it needs", || stops(&h)).await;

    // Its own list says it has the model, so it runs on as it is.
    h.cli_lists(session, vec![choice("sonnet", "Sonnet 5.6")])
        .await;
    h.queue(agent, to("sonnet")).await;
    assert!(!stops(&h));
}

#[tokio::test]
async fn a_pick_for_an_idle_agent_on_an_old_cli_restarts_it_too() {
    let mut h = Harness::new();
    let (agent, session) = idle_claude(&mut h).await;
    h.cli_lists(session, vec![choice("opus", "Opus 5.5")]).await;
    h.account_lists(vec![choice("opus", "Opus 5.6")]);
    let outcome = h
        .act(|key| ClientMessage::SetModel {
            key,
            agent,
            model: "opus".into(),
            account: None,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    eventually("the new CLI", || h.holders.last() != session).await;
    h.logged("model opus").await;
    h.switched(agent).await;
}

#[tokio::test]
async fn a_new_cli_without_the_model_either_fails_and_keeps_the_messages() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    let old = vec![choice("opus", "Opus 5.5")];
    h.cli_lists(session, old.clone()).await;
    h.account_lists(vec![choice("opus", "Opus 5.6")]);
    h.queue(agent, to("opus")).await;
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);

    // The new CLI is as old, and says so before it takes the model.
    h.vendors.leave("model");
    h.does(session, agent, Activity::Idle).await;
    eventually("the new CLI", || h.holders.last() != session).await;
    let new = h.holders.last();
    eventually("the model", || !h.vendors.left().is_empty()).await;
    h.cli_lists(new, old).await;
    let taken = h.vendors.left().into_iter();
    let say = Say {
        results: taken.map(|key| (key, ActionOutcome::Done)).collect(),
        ..Say::default()
    };
    h.say(new, &say).await;
    eventually("the failure", || {
        matches!(h.stage(agent), Some(SwitchStage::Failed { reason }) if reason.contains("Opus 5.6"))
    })
    .await;
    tokio::time::sleep(QUIET).await;
    assert!(h.sent(new).is_empty(), "nothing runs on the older model");
    assert_eq!(h.waiting(agent).await, ["Go on"]);
}

#[tokio::test]
async fn a_failed_switch_says_so_and_keeps_the_messages_until_you_try_again() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    h.vendors.refuse("model", Some("No such model."));
    h.queue(agent, to("sonnet")).await;
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.does(session, agent, Activity::Idle).await;

    let failed = SwitchStage::Failed {
        reason: "No such model.".into(),
    };
    eventually("the failure", || h.stage(agent) == Some(failed.clone())).await;
    let items = h.items(agent).await;
    let said =
        "MaxHQ couldn't switch to sonnet: No such model. The messages you queued wait until \
                you try again or cancel.";
    assert!(items.iter().any(|item| is_notice(item, said)), "{items:#?}");
    assert_eq!(h.waiting(agent).await, ["Go on"]);
    assert!(
        matches!(h.activity(agent), Activity::Error { .. }),
        "it goes nowhere without you"
    );
    // What comes next waits too.
    assert_eq!(h.send(agent, "And this").await, ActionOutcome::Done);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.sent(session), ["hi"]);

    h.vendors.refuse("model", None);
    let again = SwitchAsk::Now { go_on: false };
    assert_eq!(h.switching(agent, again).await, ActionOutcome::Done);
    h.logged("send And this").await;
    assert_eq!(h.sent(session), ["hi", "Go on", "And this"]);
    assert_eq!(h.switch(agent), None);
    assert_eq!(h.activity(agent), Activity::Idle);
}

#[tokio::test]
async fn switch_now_goes_on_with_the_turn_where_the_cli_can() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    h.queue(agent, to("sonnet")).await;
    assert_eq!(h.send(agent, "Then test it").await, ActionOutcome::Done);
    let now = SwitchAsk::Now { go_on: false };
    assert_eq!(h.switching(agent, now).await, ActionOutcome::Done);
    h.logged("model sonnet").await;
    // The message goes to the CLI, which queues it behind the turn.
    h.logged("send Then test it").await;
    h.switched(agent).await;
    assert_eq!(h.count("interrupt"), 0);
    assert_eq!(h.activity(agent), Activity::Busy);
    assert_eq!(h.holders.sessions(), [session]);
}

#[tokio::test]
async fn switch_now_stops_a_codex_turn_and_asks_it_to_go_on() {
    let mut h = Harness::new();
    let (agent, server) = h.start_codex("thread-1").await;
    h.queue(agent, to("gpt-5.6")).await;
    assert!(h.switch(agent).expect("it shows").stops_turn);
    assert_eq!(h.send(agent, "Then test it").await, ActionOutcome::Done);
    let now = SwitchAsk::Now { go_on: true };
    assert_eq!(h.switching(agent, now).await, ActionOutcome::Done);
    h.logged("interrupt").await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.count("model"), 0, "the turn still stops");

    h.does(server, agent, Activity::Idle).await;
    h.logged("send Then test it").await;
    let sent = h.sent(server);
    assert_eq!(sent.len(), 2, "{sent:#?}");
    assert!(
        sent[0].starts_with("The user stopped your turn"),
        "{}",
        sent[0]
    );
    assert_eq!(sent[1], "Then test it");
    assert!(h.at("model gpt-5.6") < h.at("send Then test it"));
    h.switched(agent).await;
}

#[tokio::test]
async fn a_message_sent_past_a_prompt_switches_first_and_goes_first() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    h.queue(agent, to("sonnet")).await;
    assert_eq!(h.send(agent, "Later").await, ActionOutcome::Done);
    let outcome = h
        .send_with(agent, "Do this instead", Vec::new(), SendMode::Interrupt)
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    // Claude Code could take the model now, but the turn has to stop.
    h.logged("interrupt").await;
    h.does(session, agent, Activity::Idle).await;
    h.logged("send Later").await;
    assert_eq!(h.sent(session), ["hi", "Do this instead", "Later"]);
    assert!(h.at("model sonnet") < h.at("send Do this instead"));
}

#[tokio::test]
async fn a_queued_restart_waits_for_the_turn_and_what_it_left_running() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    h.queue(agent, SwitchChange::Restart { on: true }).await;
    let shown = h.switch(agent).expect("it shows");
    assert!(shown.restart && shown.stops_turn);

    // Its dev server would end with the CLI.
    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        keeps: Some(true),
        ..Say::default()
    };
    h.say(session, &say).await;
    eventually("the wait", || h.stage(agent) == Some(SwitchStage::Work)).await;
    assert!(h.holders.stops(session).is_empty());

    let now = SwitchAsk::Now { go_on: false };
    assert_eq!(h.switching(agent, now).await, ActionOutcome::Done);
    eventually("the new CLI", || h.holders.last() != session).await;
    h.switched(agent).await;
    assert_eq!(h.count("model"), 0);
    // It goes on with what you send next.
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    assert_eq!(h.sent(h.holders.last()), ["Go on"]);
}

#[tokio::test]
async fn a_queued_restart_sends_what_waited_once_to_the_new_cli() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    h.queue(agent, SwitchChange::Restart { on: true }).await;
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.does(session, agent, Activity::Idle).await;
    eventually("the new CLI", || h.holders.last() != session).await;
    let new = h.holders.last();
    eventually("the message", || !h.sent(new).is_empty()).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.sent(new), ["Go on"]);
    assert_eq!(h.sent(session), ["hi"]);
}

#[tokio::test]
async fn a_switch_and_what_waits_for_it_outlive_a_restart_of_maxd() {
    let mut h = Harness::new();
    let (agent, session) = h.working_claude().await;
    h.queue(agent, to("sonnet")).await;
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.restart().await;
    eventually("the switch back", || {
        h.hub.get(&EntityKey::Agent(agent)).is_some() && h.switch(agent).is_some()
    })
    .await;
    assert_eq!(h.waiting(agent).await, ["Go on"]);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.count("model"), 0);

    h.does(session, agent, Activity::Idle).await;
    h.logged("send Go on").await;
    assert!(h.at("model sonnet") < h.at("send Go on"));
}

#[tokio::test]
async fn a_model_of_another_account_moves_the_agent_after_its_turn() {
    let mut h = Harness::new();
    let (agent, claude) = h.working_claude().await;
    let elsewhere = SwitchChange::Model {
        model: Some("gpt-5.6".into()),
        account: Some(AccountId::derive("nobody")),
    };
    let outcome = h
        .switching(agent, SwitchAsk::Queue { change: elsewhere })
        .await;
    assert_eq!(
        reason(&outcome),
        "that account isn't on the agent's device",
        "it's refused as you pick it"
    );

    let codex = h.codex;
    let from = h.vendors.log().len();
    let change = SwitchChange::Model {
        model: Some("gpt-5.6".into()),
        account: Some(codex),
    };
    h.queue(agent, change).await;
    assert_eq!(h.switch(agent).expect("it shows").account, Some(codex));
    assert_eq!(h.send(agent, "Ship it").await, ActionOutcome::Done);
    assert_eq!(h.agent(agent).vendor, Vendor::Claude);

    h.does(claude, agent, Activity::Idle).await;
    eventually("the move", || h.agent(agent).vendor == Vendor::Codex).await;
    assert_eq!(h.agent(agent).model.as_deref(), Some("gpt-5.6"));
    let server = h.codex_thread(agent, from, "thread-1").await;
    eventually("the message", || !h.sent(server).is_empty()).await;
    tokio::time::sleep(QUIET).await;
    let sent = h.sent(server);
    assert_eq!(sent.len(), 1, "{sent:#?}");
    assert!(sent[0].starts_with("<maxhq_handoff>\n"), "{}", sent[0]);
    assert!(sent[0].ends_with("User message:\nShip it"), "{}", sent[0]);
    assert_eq!(h.sent(claude), ["hi"]);
}

#[tokio::test]
async fn an_old_app_server_waits_for_the_accounts_other_agents() {
    let mut h = Harness::new();
    let (first, server) = h.start_codex("thread-1").await;
    let (second, _) = h.start_codex("thread-2").await;
    let models = |label: &str| vec![choice("gpt-codex", label)];
    let say = Say {
        models: vec![(h.codex, models("GPT-5.5"))],
        ..Say::default()
    };
    h.say(server, &say).await;
    let Some(Entity::Account(mut account)) = h.hub.get(&EntityKey::Account(h.codex)) else {
        panic!("the Codex account is gone");
    };
    account.models = models("GPT-5.6");
    h.keep(Entity::Account(account));

    h.queue(first, to("gpt-codex")).await;
    h.does(server, first, Activity::Idle).await;
    eventually("the wait", || h.stage(first) == Some(SwitchStage::Others)).await;
    let now = SwitchAsk::Now { go_on: false };
    assert_eq!(h.switching(first, now).await, ActionOutcome::Done);
    tokio::time::sleep(QUIET).await;
    assert!(h.holders.stops(server).is_empty(), "the other's turn runs");

    h.does(server, second, Activity::Idle).await;
    eventually("the new app-server", || h.codex_server() != server).await;
    h.logged("model gpt-codex").await;
    h.switched(first).await;
}

#[tokio::test]
async fn a_stopped_agent_comes_back_on_what_it_switched_to() {
    let mut h = Harness::new();
    let (agent, _) = h.working_claude().await;
    h.queue(agent, to("sonnet")).await;
    let outcome = h.act(|key| ClientMessage::StopAgent { key, agent }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.switched(agent).await;
    assert_eq!(h.stored(agent).model.as_deref(), Some("sonnet"));
    assert_eq!(h.count("model"), 0, "its next CLI starts on it");
}

#[tokio::test]
async fn an_agent_without_effort_levels_or_a_switch_says_so() {
    let mut h = Harness::new();
    let account = h.cursor_account(LoginKind::ConfigDir);
    let spec = AgentSpec {
        account,
        ..h.spec(Vendor::Cursor, None)
    };
    let agent = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let change = SwitchChange::Effort {
        effort: Some("high".into()),
    };
    let outcome = h.switching(agent, SwitchAsk::Queue { change }).await;
    assert_eq!(
        reason(&outcome),
        "Cursor agents have no effort level to set."
    );
    let outcome = h.switching(agent, SwitchAsk::Now { go_on: false }).await;
    assert_eq!(reason(&outcome), "No switch is queued for that agent.");
    let nobody = h
        .switching(AgentId::derive("nobody"), SwitchAsk::Cancel)
        .await;
    assert_eq!(nobody, ActionOutcome::UnknownAgent);
}
