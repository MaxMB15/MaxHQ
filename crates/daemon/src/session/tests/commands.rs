// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! An agent that follows a command you ran with `!` and sent it: what it
//! may read, how it waits, and what making the command private does.

use maxhq_core::tools::commands::{id, NONE_SHARED, NO_COMMAND};
use maxhq_core::tools::status::NO_BACKGROUND;
use maxhq_hold::TermLook;
use maxhq_protocol::agents::ToolCall;
use maxhq_protocol::ids::TerminalId;
use maxhq_protocol::processes::AgentWait;
use maxhq_protocol::terminal::TerminalKind;
use serde_json::{json, Value};

use super::idle::{idle_claude, release_after, stops};
use super::restarts::server;
use super::terminals::exit;
use super::user_sessions::{card_of, pill, typed};
use super::*;
use crate::terminals::{RunNote, Seen};

/// What a running command shows.
fn shows(text: &str) -> Seen {
    Seen::Shown(TermLook {
        text: text.into(),
        lines: u32::try_from(text.lines().count()).unwrap(),
        truncated: false,
        full_screen: false,
    })
}

/// The pill of a command that ran on its own and still runs, as a client
/// fills it.
fn output_pill(terminal: TerminalId, command: &str) -> InlineRef {
    InlineRef::Output {
        command: command.into(),
        device_name: "devbox".into(),
        cwd: "~/code/example-app".into(),
        exit_code: None,
        signal: None,
        stopped: false,
        running: true,
        ran_at: Timestamp(1),
        duration_ms: Some(5),
        lines_total: 1,
        text: "so far".into(),
        terminal: Some(terminal),
        lines: None,
        // Only `maxd` says what an agent reads a command by.
        follow: Some("cmd-made-up".into()),
    }
}

/// The pill of a card whose commands still run.
fn running_pill(item: &ItemId, commands: &[&str]) -> InlineRef {
    let mut made = pill(Some(item), commands);
    if let InlineRef::Session { blocks, .. } = &mut made {
        for block in blocks {
            block.running = true;
            block.exit_code = None;
            block.follow = Some("cmd-made-up".into());
        }
    }
    made
}

/// What each command in `refs` is named for the agent.
fn named(refs: &[InlineRef]) -> Vec<Option<String>> {
    (refs.iter())
        .flat_map(|made| match made {
            InlineRef::Output { follow, .. } => vec![follow.clone()],
            InlineRef::Session { blocks, .. } => {
                blocks.iter().map(|block| block.follow.clone()).collect()
            }
            _ => Vec::new(),
        })
        .collect()
}

fn waits_on(command: &str) -> Activity {
    Activity::Waiting {
        on: AgentWait::Task {
            name: command.into(),
        },
    }
}

fn over(activity: &Activity) -> bool {
    matches!(
        activity,
        Activity::Idle | Activity::IdleCacheWarm { .. } | Activity::DoneUnread
    )
}

impl Harness {
    /// Runs `command` in the Agent shell as block `block` and sends it to
    /// the agent while it runs. Gives its card and what the agent reads it
    /// by.
    pub(super) async fn sent_block(
        &mut self,
        agent: AgentId,
        terminal: TerminalId,
        block: u32,
        command: &str,
    ) -> (ItemId, String) {
        let item = self.wrote(agent, terminal, block, command, false).await;
        self.hand_over(agent, vec![running_pill(&item, &[command])])
            .await;
        (item, id(terminal, Some(block)))
    }

    /// Runs `command` on its own and sends it to the agent while it runs.
    async fn sent_run(&mut self, agent: AgentId, command: &str) -> (TerminalId, String) {
        let kind = TerminalKind::Run {
            command: command.into(),
            private: false,
        };
        let terminal = self.open_terminal(agent, kind).await.id;
        self.hand_over(agent, vec![output_pill(terminal, command)])
            .await;
        (terminal, id(terminal, None))
    }

    async fn hand_over(&mut self, agent: AgentId, refs: Vec<InlineRef>) {
        let text = "\u{FFFC}".repeat(refs.len());
        let outcome = self.send_refs(agent, &text, refs, SendMode::Queue).await;
        assert_eq!(outcome, ActionOutcome::Done);
    }

    /// Switches a command between shared and private, as its card does.
    async fn share(&mut self, agent: AgentId, item: &ItemId, block: u32, private: bool) {
        let item = item.clone();
        let key = self.through_terminals(|key| ClientMessage::SessionShare {
            key,
            agent,
            item,
            block,
            private,
        });
        assert_eq!(self.phone.result(key).await, ActionOutcome::Done);
    }

    /// The wakes the agent's CLI got.
    fn command_wakes(&self, session: SessionId) -> Vec<String> {
        (self.sent(session).into_iter())
            .filter(|sent| sent.starts_with("[MaxHQ] The command you waited on"))
            .collect()
    }

    /// Asks for a read without waiting for its answer.
    async fn ask_read(&self, session: SessionId, agent: AgentId, key: &str, arguments: Value) {
        let say = Say {
            tools: vec![(key.into(), agent, "read_command".into(), arguments)],
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    fn run_card(&self, agent: AgentId, terminal: TerminalId) -> TimelineItem {
        self.session_card(agent, &ItemId(format!("run-{terminal}")))
    }
}

#[tokio::test]
async fn an_agent_reads_the_commands_you_sent_it_and_no_others() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let none = h
        .call(session, agent, "l0", "read_command", json!({}))
        .await;
    assert_eq!(none, Ok(NONE_SHARED.to_owned()));

    // A private one between two shared ones, and one typed in the
    // terminal's tab that you then shared.
    let terminal = TerminalId::generate();
    let item = h.wrote(agent, terminal, 1, "pnpm test", false).await;
    h.block_ended(
        agent,
        terminal,
        1,
        Timestamp::now(),
        "\u{1b}[32mok\u{1b}[0m",
    );
    h.wrote(agent, terminal, 2, "cat .env", true).await;
    h.block_ended(agent, terminal, 2, Timestamp::now(), "KEY=1");
    h.fakes.terminals.note(RunNote::Typed {
        agent,
        terminal,
        block: typed(3, "make watch"),
    });
    eventually("the typed line's block", || {
        card_of(&h.session_card(agent, &item)).0.len() == 3
    })
    .await;
    h.share(agent, &item, 3, false).await;
    let [first, hidden, shared] = [1, 2, 3].map(|block| id(terminal, Some(block)));

    // Nothing is the agent's to read until your message takes it along.
    let unsent = h
        .call(session, agent, "u1", "read_command", json!({"id": first}))
        .await;
    assert_eq!(unsent, Err(NO_COMMAND.to_owned()));
    let mut sent = running_pill(&item, &["pnpm test", "make watch"]);
    if let InlineRef::Session { blocks, .. } = &mut sent {
        blocks[0].running = false;
    }
    h.hand_over(agent, vec![sent]).await;
    assert_eq!(
        named(&h.last_refs(agent)),
        [None, Some(shared.clone())],
        "only one that runs is named"
    );

    let list = h
        .call(session, agent, "l1", "read_command", json!({}))
        .await
        .unwrap();
    let lines: Vec<&str> = list.lines().collect();
    assert_eq!(lines.len(), 2, "{list}");
    assert!(
        lines[0].starts_with(&format!("{shared}: `make watch`")),
        "{list}"
    );
    assert!(lines[0].contains("Still running"), "{list}");
    assert!(
        lines[1].starts_with(&format!("{first}: `pnpm test`")),
        "{list}"
    );
    let ended = h
        .call(session, agent, "r1", "read_command", json!({"id": first}))
        .await
        .unwrap();
    assert!(ended.contains("Exit code 0"), "{ended}");
    assert!(
        ended.ends_with("Lines 1 to 1 of 1:\n```\nok\n```"),
        "{ended}"
    );

    // One that runs shows its terminal.
    h.ask_read(session, agent, "r2", json!({"id": shared, "after": 1}))
        .await;
    let looked = h.fakes.terminals.show(shows("one\ntwo\nthree")).await;
    assert_eq!(looked, (terminal, Some(3)));
    let read = h.answer("r2").await.unwrap();
    assert!(
        read.contains("Lines 2 to 3 of 3:\n```\ntwo\nthree\n```"),
        "{read}"
    );

    // The private one answers as one that never was, to every call.
    for (n, id) in [hidden.as_str(), "cmd-00000000"].into_iter().enumerate() {
        for (tool, arguments) in [
            ("read_command", json!({"id": id})),
            ("read_command", json!({"id": id, "wait_seconds": 5})),
            ("wait_on", json!({"id": id})),
            ("wait_on", json!({"id": id, "clear": true})),
        ] {
            let key = format!("p{n}-{tool}-{arguments}");
            let answer = h.call(session, agent, &key, tool, arguments).await;
            assert_eq!(answer, Err(NO_COMMAND.to_owned()), "{key}");
        }
    }
    // So does another agent's.
    let (other, others) = h.start_claude(None).await;
    let answer = h
        .call(others, other, "o1", "read_command", json!({"id": shared}))
        .await;
    assert_eq!(answer, Err(NO_COMMAND.to_owned()));
    let answer = h.call(others, other, "o2", "read_command", json!({})).await;
    assert_eq!(answer, Ok(NONE_SHARED.to_owned()));
}

#[tokio::test]
async fn a_command_the_agent_waits_on_wakes_it_once() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(Some("Plan it")).await;
    let terminal = TerminalId::generate();
    let (item, id) = h.sent_block(agent, terminal, 1, "pnpm test").await;
    assert_eq!(named(&h.last_refs(agent)), [Some(id.clone())]);

    let said = h
        .call(session, agent, "w1", "wait_on", json!({"id": id}))
        .await
        .unwrap();
    assert!(said.contains("wakes you"), "{said}");
    h.call(session, agent, "w2", "wait_on", json!({"id": id}))
        .await
        .unwrap();
    assert!(card_of(&h.session_card(agent, &item)).0[0].awaited);
    let idle = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        ..Say::default()
    };
    h.say(session, &idle).await;
    eventually("the wait", || h.activity(agent) == waits_on("pnpm test")).await;

    h.block_ended(agent, terminal, 1, Timestamp::now(), "1 failed");
    eventually("the wake", || h.command_wakes(session).len() == 1).await;
    let wake = h.command_wakes(session).remove(0);
    assert!(wake.contains(&id) && wake.contains("Exit code 0"), "{wake}");
    assert!(wake.ends_with("```\n1 failed\n```"), "{wake}");
    // It shows it waits until the turn the wake starts.
    assert_eq!(h.activity(agent), waits_on("pnpm test"));
    let block = card_of(&h.session_card(agent, &item)).0[0].clone();
    assert!(!block.awaited);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.command_wakes(session).len(), 1);

    // One that's over answers at once and wakes nobody.
    let said = h
        .call(session, agent, "w3", "wait_on", json!({"id": id}))
        .await
        .unwrap();
    assert!(said.starts_with("It ended already"), "{said}");
    assert!(h.stored(agent).awaits.is_empty());
    h.clock.advance(Duration::from_secs(15));
    eventually("the wait over", || over(&h.activity(agent))).await;
}

#[tokio::test]
async fn making_a_command_private_stops_its_reads_and_its_wake() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(Some("Plan it")).await;
    let shell = TerminalId::generate();
    let (card, block) = h.sent_block(agent, shell, 1, "pnpm dev").await;
    let (terminal, run) = h.sent_run(agent, "make").await;
    let run_item = ItemId(format!("run-{terminal}"));
    h.moves(session, agent, Activity::Busy).await;

    for (n, (item, number, id)) in [(&card, 1, &block), (&run_item, 0, &run)]
        .into_iter()
        .enumerate()
    {
        h.call(
            session,
            agent,
            &format!("w{n}"),
            "wait_on",
            json!({"id": id}),
        )
        .await
        .unwrap();
        // One read waits for its end, and one waits for its terminal.
        let [waits, looks] = [format!("r{n}"), format!("s{n}")];
        h.ask_read(
            session,
            agent,
            &waits,
            json!({"id": id, "wait_seconds": 600}),
        )
        .await;
        h.ask_read(session, agent, &looks, json!({"id": id})).await;
        tokio::time::sleep(QUIET).await;
        assert!(!h.replied(&waits) && !h.replied(&looks));

        h.share(agent, item, number, true).await;
        assert_eq!(h.answer(&waits).await, Err(NO_COMMAND.to_owned()));
        h.fakes.terminals.show(shows("a secret")).await;
        assert_eq!(h.answer(&looks).await, Err(NO_COMMAND.to_owned()));
        let again = format!("t{n}");
        let answer = h
            .call(session, agent, &again, "read_command", json!({"id": id}))
            .await;
        assert_eq!(answer, Err(NO_COMMAND.to_owned()));
        assert!(h.stored(agent).awaits.is_empty());
    }
    let list = h
        .call(session, agent, "l1", "read_command", json!({}))
        .await;
    assert_eq!(list, Ok(NONE_SHARED.to_owned()));

    // Their ends wake nobody.
    h.block_ended(agent, shell, 1, Timestamp::now(), "over");
    h.fakes.terminals.note(RunNote::Ended {
        agent,
        terminal,
        exit: Some(exit(0, "over")),
        stopped: false,
    });
    eventually("both ends kept", || {
        h.run_card(agent, terminal).completed_at.is_some()
    })
    .await;
    tokio::time::sleep(QUIET).await;
    assert!(h.command_wakes(session).is_empty());

    // Shared again, it reads as before.
    h.share(agent, &run_item, 0, false).await;
    let read = h
        .call(session, agent, "r9", "read_command", json!({"id": run}))
        .await
        .unwrap();
    assert!(read.ends_with("```\nover\n```"), "{read}");
}

#[tokio::test]
async fn a_private_run_and_one_no_message_took_stay_unknown() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    for (n, private) in [true, false].into_iter().enumerate() {
        let kind = TerminalKind::Run {
            command: "make".into(),
            private,
        };
        let terminal = h.open_terminal(agent, kind).await.id;
        if private {
            // Attached by hand, it goes as it was and no further.
            h.hand_over(agent, vec![output_pill(terminal, "make")])
                .await;
            assert_eq!(named(&h.last_refs(agent)), [None]);
        } else {
            // Nothing to switch before it goes.
            let item = ItemId(format!("run-{terminal}"));
            let key = h.through_terminals(|key| ClientMessage::SessionShare {
                key,
                agent,
                item,
                block: 0,
                private: true,
            });
            assert!(reason(&h.phone.result(key).await).contains("hasn't gone to the agent"));
        }
        let arguments = json!({"id": id(terminal, None)});
        let answer = h
            .call(session, agent, &format!("r{n}"), "read_command", arguments)
            .await;
        assert_eq!(answer, Err(NO_COMMAND.to_owned()));
    }
    let list = h
        .call(session, agent, "l1", "read_command", json!({}))
        .await;
    assert_eq!(list, Ok(NONE_SHARED.to_owned()));
}

#[tokio::test]
async fn a_read_may_wait_in_its_turn_and_then_nothing_wakes_the_agent() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(Some("Plan it")).await;
    reset(h.open(agent, None, 50).await);
    let (terminal, id) = h.sent_run(agent, "make").await;
    // Moved to the terminal panel, it's the same command.
    h.fakes.terminals.note(RunNote::Moved { agent, terminal });
    h.call(session, agent, "w1", "wait_on", json!({"id": id}))
        .await
        .unwrap();

    // A wait that runs out gives what it shows by then.
    h.ask_read(session, agent, "r1", json!({"id": id, "wait_seconds": 60}))
        .await;
    tokio::time::sleep(QUIET).await;
    h.clock.advance(Duration::from_secs(59));
    tokio::time::sleep(QUIET).await;
    assert!(!h.replied("r1"));
    h.clock.advance(Duration::from_secs(1));
    assert_eq!(
        h.fakes.terminals.show(shows("half")).await,
        (terminal, None)
    );
    let read = h.answer("r1").await.unwrap();
    assert!(
        read.contains("Still running") && read.contains("half"),
        "{read}"
    );

    h.ask_read(session, agent, "r2", json!({"id": id, "wait_seconds": 600}))
        .await;
    tokio::time::sleep(QUIET).await;
    h.fakes.terminals.note(RunNote::Ended {
        agent,
        terminal,
        exit: Some(exit(2, "half\nbroke")),
        stopped: false,
    });
    let read = h.answer("r2").await.unwrap();
    assert!(read.contains("Exit code 2"), "{read}");
    assert!(read.ends_with("```\nhalf\nbroke\n```"), "{read}");
    tokio::time::sleep(QUIET).await;
    assert!(
        h.command_wakes(session).is_empty(),
        "the read already said so"
    );
    assert!(h.stored(agent).awaits.is_empty());
    assert!(matches!(
        h.run_card(agent, terminal).body,
        ItemBody::UserRun {
            awaited: false,
            sent: true,
            ..
        }
    ));
}

#[tokio::test]
async fn a_wait_outlives_a_restart_and_an_end_maxd_never_passed_on() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(Some("Plan it")).await;
    let terminal = TerminalId::generate();
    let (_, first) = h.sent_block(agent, terminal, 1, "pnpm test").await;
    let (item, second) = h.sent_block(agent, terminal, 2, "pnpm build").await;
    for (n, id) in [&first, &second].into_iter().enumerate() {
        h.call(
            session,
            agent,
            &format!("w{n}"),
            "wait_on",
            json!({"id": id}),
        )
        .await
        .unwrap();
    }

    // `maxd` stops between keeping the second one's end and the wake.
    h.stop().await;
    let mut card = h.session_card(agent, &item);
    if let ItemBody::UserSession { blocks, .. } = &mut card.body {
        blocks[0].process = maxhq_protocol::terminal::TerminalStatus::Exited {
            code: Some(3),
            signal: None,
            stopped: false,
        };
        blocks[0].awaited = false;
    }
    h.db.put_user_run(agent, &item.0, None, Timestamp(1), &card)
        .unwrap();
    h.boot();
    eventually("the wake it owed", || h.command_wakes(session).len() == 1).await;
    assert!(h.command_wakes(session)[0].contains("Exit code 3"));

    // The other goes on, and wakes it when it ends.
    h.block_ended(agent, terminal, 1, Timestamp::now(), "ok");
    eventually("the other wake", || h.command_wakes(session).len() == 2).await;
    assert!(h.command_wakes(session)[1].contains(&first));
    assert!(h.stored(agent).awaits.is_empty());
}

#[tokio::test]
async fn a_command_wakes_an_agent_whose_cli_was_let_go() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    let terminal = TerminalId::generate();
    let (_, id) = h.sent_block(agent, terminal, 1, "pnpm build").await;
    h.call(session, agent, "w1", "wait_on", json!({"id": id}))
        .await
        .unwrap();
    eventually("the wait", || h.activity(agent) == waits_on("pnpm build")).await;
    stops(&h, session, 16).await;
    eventually("asleep", || h.agent(agent).asleep).await;
    assert_eq!(h.activity(agent), waits_on("pnpm build"));

    h.block_ended(agent, terminal, 1, Timestamp::now(), "built");
    eventually("the CLI back", || h.holders.last() != session).await;
    let resumed = h.holders.last();
    eventually("the wake", || h.command_wakes(resumed).len() == 1).await;
}

#[tokio::test]
async fn stop_and_clear_end_the_wait() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(Some("Plan it")).await;
    h.moves(session, agent, Activity::Idle).await;
    let terminal = TerminalId::generate();
    let (item, id) = h.sent_block(agent, terminal, 1, "pnpm test").await;
    for (n, stop) in [true, false].into_iter().enumerate() {
        h.call(
            session,
            agent,
            &format!("w{n}"),
            "wait_on",
            json!({"id": id}),
        )
        .await
        .unwrap();
        eventually("the wait", || h.activity(agent) == waits_on("pnpm test")).await;
        if stop {
            let outcome = h.act(|key| ClientMessage::Interrupt { key, agent }).await;
            assert_eq!(outcome, ActionOutcome::Done);
            h.reports_turn(session, agent).await;
        } else {
            let clear = json!({"id": id, "clear": true});
            h.call(session, agent, "c1", "wait_on", clear)
                .await
                .unwrap();
        }
        eventually("the end of it", || over(&h.activity(agent))).await;
        assert!(!card_of(&h.session_card(agent, &item)).0[0].awaited);
    }
    h.block_ended(agent, terminal, 1, Timestamp::now(), "ok");
    tokio::time::sleep(QUIET).await;
    assert!(h.command_wakes(session).is_empty());
}

impl Harness {
    /// The agent starts a turn and ends it, which ends what a stop left.
    async fn reports_turn(&self, session: SessionId, agent: AgentId) {
        for activity in [Activity::Busy, Activity::Idle] {
            self.moves(session, agent, activity).await;
        }
    }
}

#[tokio::test]
async fn a_cursor_agent_follows_a_command_with_its_session_key() {
    let mut h = Harness::new();
    h.cursor_account(LoginKind::ConfigDir);
    let spec = h.spec(Vendor::Cursor, Some("Fix the build"));
    let agent = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let session = h.holders.last();
    eventually("the first message", || {
        h.sent(session).contains(&"Fix the build".to_owned())
    })
    .await;
    let terminal = TerminalId::generate();
    let (_, id) = h.sent_block(agent, terminal, 1, "pnpm test").await;

    let file = (h.dir.path().join("keys").join("agents")).join(format!("{agent}.key"));
    let secret = crate::agents::read_key(&file).expect("the key file is there");
    let mut cli = Inbox::new(&h.sessions, ClientId::derive("cursor mcp"));
    let key = IdempotencyKey::generate();
    cli.send(ClientMessage::AuthKey { key, secret });
    assert_eq!(cli.result(key).await, ActionOutcome::Done);
    let ask = |cli: &mut Inbox, tool: &str, arguments: Value| {
        let key = IdempotencyKey::generate();
        cli.send(ClientMessage::CallTool {
            key,
            call: ToolCall {
                tool: tool.into(),
                arguments,
            },
        });
        key
    };
    let key = ask(&mut cli, "read_command", json!({"id": id}));
    h.fakes.terminals.show(shows("so far")).await;
    let ActionOutcome::Tool { answer } = cli.result(key).await else {
        panic!("not a tool answer");
    };
    assert!(
        !answer.failed && answer.text.contains("so far"),
        "{answer:?}"
    );
    let key = ask(&mut cli, "wait_on", json!({"id": id}));
    assert!(matches!(
        cli.result(key).await,
        ActionOutcome::Tool { answer } if !answer.failed
    ));
    assert_eq!(h.stored(agent).awaits.len(), 1);
    // Its own background commands stay out of sight.
    let key = ask(&mut cli, "wait_on", json!({"id": "b1"}));
    assert!(matches!(
        cli.result(key).await,
        ActionOutcome::Tool { answer } if answer.failed && answer.text == NO_BACKGROUND
    ));
}

#[tokio::test]
async fn an_agent_in_a_container_has_no_commands_to_read() {
    let mut h = Harness::on(server());
    h.container(None);
    let (agent, session) = h.start_boxed_claude(Some("Plan it")).await;
    let list = h
        .call_in(session, agent, "l1", "read_command", json!({}))
        .await;
    assert_eq!(list, Ok(NONE_SHARED.to_owned()));
    let wait = h
        .call_in(
            session,
            agent,
            "w1",
            "wait_on",
            json!({"id": "cmd-00000000"}),
        )
        .await;
    assert_eq!(wait, Err(NO_COMMAND.to_owned()));
}
