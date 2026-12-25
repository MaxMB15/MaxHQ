// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which CLI version each agent runs, moving idle ones to a newer one, and
//! what keeps the others.

use maxhq_protocol::clis::{AgentCli, CliKeeper, CliUpdates};
use maxhq_protocol::model::{DeviceSettingChange, Tool};
use maxhq_protocol::state::{
    DeviceTools, ToolInfo, ToolKind, ToolOwner, ToolPlace, ToolState, ToolUpdate,
};

use super::idle::{idle_claude, release_after, restart_cli, still_runs, stops, wait};
use super::*;
use crate::model_lists::tests::listed;
use crate::tools::Follower as _;

impl Harness {
    /// Lists `tool` as installed here at `version`, or as not installed, and
    /// tells the manager.
    pub(super) fn installs(&mut self, tool: Tool, version: Option<&str>) {
        let found = version.map(|version| ToolInfo {
            kind: ToolKind::Agent { tool },
            place: ToolPlace::Host,
            path: Some("/usr/local/bin/cli".into()),
            version: Some(version.into()),
            latest: None,
            owner: ToolOwner::User,
            method: "native".into(),
            update: ToolUpdate::Never,
            state: ToolState::Idle,
            previous: None,
            others: Vec::new(),
            checked_at: None,
        });
        self.keep(Entity::DeviceTools(DeviceTools {
            device: self.host.id,
            tools: found.into_iter().collect(),
        }));
        self.sessions.installed();
    }

    /// The CLI an agent shows, as its version, the newer one installed and
    /// what keeps it.
    fn cli_of(&self, agent: AgentId) -> Option<AgentCli> {
        self.agent(agent).cli.map(|cli| *cli)
    }
}

/// The CLI in `session` says its version.
async fn runs(h: &Harness, session: SessionId, version: &str) {
    let say = Say {
        cli_version: Some(version.into()),
        ..Say::default()
    };
    h.say(session, &say).await;
}

/// A CLI at `version` with `newer` installed and nothing that keeps it.
fn on(version: &str, newer: Option<&str>) -> Option<AgentCli> {
    Some(AgentCli {
        version: version.into(),
        newer: newer.map(str::to_owned),
        kept_by: None,
    })
}

/// An idle Claude agent on 2.1.352 with 2.1.358 installed.
async fn outdated(h: &mut Harness) -> (AgentId, SessionId) {
    let (agent, session) = idle_claude(h).await;
    runs(h, session, "2.1.352").await;
    h.installs(Tool::Claude, Some("2.1.358"));
    let want = on("2.1.352", Some("2.1.358"));
    eventually("the newer CLI", || h.cli_of(agent) == want).await;
    (agent, session)
}

/// Says the Codex agent is idle.
async fn rests(h: &Harness, server: SessionId, agent: AgentId) {
    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        ..Say::default()
    };
    h.say(server, &say).await;
}

#[tokio::test]
async fn an_idle_agent_on_an_old_cli_moves_to_the_new_one_though_you_look_at_it() {
    let mut h = Harness::new();
    let (agent, session) = outdated(&mut h).await;
    h.open(agent, None, 50).await;
    still_runs(&h, session, 9, "not idle long enough yet").await;
    stops(&h, session, 2).await;
    eventually("the agent asleep", || h.agent(agent).asleep).await;
    assert_eq!(h.cli_of(agent), None, "no CLI runs");

    // The next message starts the new one on the same session.
    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    let now = h.holders.last();
    assert_ne!(now, session);
    runs(&h, now, "2.1.358").await;
    eventually("the new CLI", || h.cli_of(agent) == on("2.1.358", None)).await;
}

#[tokio::test]
async fn an_agent_on_the_installed_cli_or_a_newer_one_stays() {
    let mut h = Harness::new();
    let (agent, session) = idle_claude(&mut h).await;
    // As after you rolled the CLI back.
    runs(&h, session, "2.1.358").await;
    h.installs(Tool::Claude, Some("2.1.352"));
    still_runs(&h, session, 30, "it's no older than the one installed").await;
    assert_eq!(h.cli_of(agent), on("2.1.358", None));
}

#[tokio::test]
async fn work_or_a_prompt_keeps_an_old_cli_and_the_agent_says_so() {
    let mut h = Harness::new();
    let (agent, session) = outdated(&mut h).await;
    let kept = |by| {
        let mut cli = on("2.1.352", Some("2.1.358"));
        if let Some(cli) = &mut cli {
            cli.kept_by = by;
        }
        cli
    };
    let keeps = |keeps| Say {
        keeps: Some(keeps),
        ..Say::default()
    };
    h.say(session, &keeps(true)).await;
    still_runs(&h, session, 9, "a background command runs").await;
    assert_eq!(h.cli_of(agent), kept(None), "it isn't due yet");
    still_runs(&h, session, 20, "it still runs").await;
    eventually("what keeps it", || {
        h.cli_of(agent) == kept(Some(CliKeeper::Command))
    })
    .await;

    h.say(session, &keeps(false)).await;
    let prompt = h.prompt(agent, "Run cargo test?");
    h.ask(session, &prompt).await;
    still_runs(&h, session, 20, "a question waits on you").await;
    eventually("what keeps it now", || {
        h.cli_of(agent) == kept(Some(CliKeeper::Prompt))
    })
    .await;
}

#[tokio::test]
async fn an_old_clis_idle_time_counts_from_the_end_of_its_work() {
    let mut h = Harness::new();
    let (_, session) = outdated(&mut h).await;
    let keeps = |keeps| Say {
        keeps: Some(keeps),
        ..Say::default()
    };
    h.say(session, &keeps(true)).await;
    still_runs(&h, session, 30, "a background command runs").await;
    h.say(session, &keeps(false)).await;
    still_runs(&h, session, 9, "it just ended").await;
    stops(&h, session, 2).await;
}

#[tokio::test]
async fn with_no_time_set_only_restart_cli_now_moves_an_agent() {
    let mut h = Harness::new();
    let value = CliUpdates {
        restart_idle_minutes: 0,
        ..CliUpdates::default()
    };
    let outcome = h
        .act(|key| ClientMessage::UpdateDeviceSettings {
            key,
            device: device().id,
            changes: vec![DeviceSettingChange::CliUpdates { value }],
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    let (agent, session) = outdated(&mut h).await;
    still_runs(&h, session, 50, "you move it yourself").await;
    assert_eq!(restart_cli(&mut h, agent).await, ActionOutcome::Done);
    eventually("a new CLI", || h.holders.last() != session).await;
}

#[tokio::test]
async fn an_old_app_server_stops_once_every_thread_on_it_was_idle_long_enough() {
    let mut h = Harness::new();
    let (first, server) = h.start_codex("thread-1").await;
    let (second, _) = h.start_codex("thread-2").await;
    runs(&h, server, "0.179.0").await;
    h.installs(Tool::Codex, Some("0.180.0"));
    rests(&h, server, first).await;
    let want = on("0.179.0", Some("0.180.0"));
    eventually("the newer Codex", || h.cli_of(first) == want).await;
    assert_eq!(h.cli_of(second), want);
    still_runs(&h, server, 20, "the other thread is busy").await;
    assert!(!h.agent(first).asleep, "it moves with the app-server");

    rests(&h, server, second).await;
    still_runs(&h, server, 8, "the other one just ended").await;
    stops(&h, server, 3).await;
    eventually("both asleep", || {
        h.agent(first).asleep && h.agent(second).asleep
    })
    .await;

    // The next message starts the new Codex, which takes the thread up.
    let from = h.vendors.log().len();
    assert_eq!(h.send(first, "go on").await, ActionOutcome::Done);
    let log = h.vendors.log()[from..].to_vec();
    let adopted = log.iter().any(|logged| logged == "adopt thread-1");
    assert!(adopted, "{log:#?}");
    assert_ne!(h.holders.last(), server);
}

#[tokio::test]
async fn restart_cli_now_moves_an_old_app_server_once_none_of_its_agents_works() {
    let mut h = Harness::new();
    let (first, server) = h.start_codex("thread-1").await;
    let (second, _) = h.start_codex("thread-2").await;
    runs(&h, server, "0.179.0").await;
    h.installs(Tool::Codex, Some("0.180.0"));
    rests(&h, server, first).await;
    eventually("the newer Codex", || {
        h.cli_of(first) == on("0.179.0", Some("0.180.0"))
    })
    .await;
    assert_eq!(restart_cli(&mut h, first).await, ActionOutcome::Done);
    tokio::time::sleep(QUIET).await;
    assert!(
        h.holders.stops(server).is_empty(),
        "the other thread is busy"
    );

    rests(&h, server, second).await;
    eventually("the stop", || h.holders.stops(server) == [STOP_GRACE]).await;
    assert_eq!(h.send(first, "go on").await, ActionOutcome::Done);
    assert_ne!(h.holders.last(), server);
}

#[tokio::test]
async fn a_codex_version_outlives_a_restart_of_maxd() {
    let mut h = Harness::new();
    let (agent, server) = h.start_codex("thread-1").await;
    runs(&h, server, "0.179.0").await;
    rests(&h, server, agent).await;
    h.installs(Tool::Codex, Some("0.180.0"));
    // The app-server doesn't say it again to the next maxd.
    h.restart().await;
    let key = EntityKey::Agent(agent);
    eventually("the agent back", || h.hub.get(&key).is_some()).await;
    eventually("the version", || {
        h.cli_of(agent) == on("0.179.0", Some("0.180.0"))
    })
    .await;
}

#[tokio::test]
async fn an_app_server_that_never_said_its_version_counts_as_old() {
    let mut h = Harness::new();
    let (agent, server) = h.start_codex("thread-1").await;
    h.installs(Tool::Codex, Some("0.180.0"));
    rests(&h, server, agent).await;
    assert_eq!(h.cli_of(agent), None);
    stops(&h, server, 11).await;
}

#[tokio::test]
async fn an_agent_on_an_old_cli_doesnt_bring_old_models_back() {
    let mut h = Harness::new();
    let (_, old) = idle_claude(&mut h).await;
    let (_, new) = idle_claude(&mut h).await;
    let says = |version: &str, models: &[&str]| Say {
        cli_version: Some(version.into()),
        models: vec![(h.claude, listed(None, models).models)],
        ..Say::default()
    };
    h.say(new, &says("2.1.358", &["Opus 5.6"])).await;
    h.say(old, &says("2.1.341", &["Opus 5.5"])).await;
    let Some(Entity::Account(account)) = h.hub.get(&EntityKey::Account(h.claude)) else {
        panic!("the account is gone");
    };
    assert_eq!(account.models_version.as_deref(), Some("2.1.358"));
    assert_eq!(account.models[0].label, "Opus 5.6");
}

#[tokio::test]
async fn a_version_you_rolled_back_from_is_kept_in_the_settings() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    h.sessions.skip(Tool::Claude, "2.1.358".into());
    let settings = |h: &Harness| match h.hub.get(&EntityKey::DeviceSettings(device().id)) {
        Some(Entity::DeviceSettings(settings)) => settings,
        other => panic!("no settings: {other:?}"),
    };
    eventually("the skipped version", || {
        settings(&h).cli_updates.skips(Tool::Claude, "2.1.358")
    })
    .await;
    assert_eq!(settings(&h).idle_release_minutes, 15, "the rest stays");
    let stored = h.db.device_settings(device().id).unwrap().unwrap();
    assert!(stored.cli_updates.skips(Tool::Claude, "2.1.358"));
}

#[tokio::test]
async fn an_agent_nothing_keeps_says_nothing_while_it_isnt_due() {
    let mut h = Harness::new();
    let (agent, session) = idle_claude(&mut h).await;
    runs(&h, session, "2.1.358").await;
    wait(&h, 30);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.cli_of(agent), on("2.1.358", None));
}
