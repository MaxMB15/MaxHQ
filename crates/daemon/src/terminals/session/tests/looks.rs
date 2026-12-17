// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a command shows while it still runs, as an agent you sent it to
//! reads it: the command's own output and nothing else, with what you sent
//! as a secret kept out, through a restart of `maxd` too.

use super::*;

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime")
}

impl Fixture {
    /// Looks at a command until what it shows satisfies `done`.
    async fn look_until(
        &self,
        terminal: TerminalId,
        block: Option<u32>,
        done: impl Fn(&str) -> bool,
    ) -> TermLook {
        timeout(WAIT, async {
            loop {
                if let Seen::Shown(look) = self.terminals.look(terminal, block).await
                    && done(&look.text)
                {
                    return look;
                }
                tokio::time::sleep(LOOK).await;
            }
        })
        .await
        .expect("the command showed it in time")
    }

    /// Runs `command` in the session, and waits for it to start.
    async fn begin(&mut self, command: &str) -> (TerminalId, u32) {
        let key = self.run(command);
        let SessionResult::Wrote {
            terminal, block, ..
        } = self.answer(key).await
        else {
            panic!("{command} didn't go into the session");
        };
        self.started(block).await;
        (terminal, block)
    }
}

#[test]
fn a_look_at_a_block_shows_its_output_and_leaves_it_as_it_was() {
    let mut cutter = Cutter::new(&note(0, None), 80, 24);
    let input = feed(&mut cutter, 0, b"\x1b]133;A\x07$ \x1b]133;B\x07");
    let start = feed(&mut cutter, input, b"echo hi\r\n");
    // The line hasn't started, so nothing of the prompt shows.
    assert_eq!(cutter.look(), TermLook::default());
    let more = feed(&mut cutter, start, b"\x1b]133;C\x07\x1b[32mhi\x1b[0m 10%");
    let mark = Mark::Command {
        cwd: None,
        command: None,
    };
    cutter.mark(start, Timestamp(5), &mark);
    let look = cutter.look();
    assert_eq!((look.text.as_str(), look.lines), ("hi 10%", 1));
    assert!(!look.truncated && !look.full_screen);
    let end = feed(&mut cutter, more, b"\rhi 99%\r\ndone\r\n");
    assert_eq!(cutter.look().text, "hi 99%\ndone");
    // The prompt after it can come before the mark that ends the command,
    // and stays out of the block.
    feed(&mut cutter, end, b"\x1b]133;D;0\x07\x1b]133;A\x07$ ");
    assert_eq!(
        cutter.mark(end, Timestamp(6), &Mark::Done { exit: Some(0) }),
        Cut::Ended { prompt: false }
    );
    assert_eq!(cutter.look().text, "hi 99%\ndone");
    let (exit, _, output, _) = cutter.finish();
    assert_eq!((exit, output.lines), (Some(0), 2));
    assert!(output.text.ends_with("hi 99%\ndone"), "{output:?}");
}

#[test]
fn a_look_at_a_block_that_printed_more_than_it_holds_back_is_whole() {
    let mut cutter = Cutter::new(&note(0, Some(0)), 80, 24);
    let mut at = feed(&mut cutter, 0, b"\x1b]133;C\x07");
    let line = format!("\x1b[31m{}\x1b[0m\r\n", "x".repeat(60));
    let count = 2 * HOLD_MAX / line.len();
    for _ in 0..count {
        at = feed(&mut cutter, at, line.as_bytes());
    }
    feed(&mut cutter, at, b"last");
    let look = cutter.look();
    assert_eq!(look.lines as usize, count + 1);
    assert!(look.truncated);
    assert!(look.text.ends_with("x\nlast"));
    assert!(!look.text.contains("[0m") && !look.text.contains("31m"));
}

#[test]
fn a_block_cut_again_keeps_what_you_sent_as_a_secret_out() {
    let before = b"\x1b]133;C\x07Phrase: ";
    let after = b"hunter2\r\nok\r\nAgain: ";
    let mut cutter = Cutter::new(&note(0, Some(0)), 80, 24);
    let at = feed(&mut cutter, 0, before);
    let sent = cutter.secret(true).expect("it's noted");
    assert_eq!(cutter.secret(true), None, "once for each prompt");
    let at = feed(&mut cutter, at, after);
    let hidden = cutter.secret(false).expect("it's noted");
    feed(&mut cutter, at, b"\r\ndone\r\n");
    let shows = "Phrase: 🔒 sent\nok\nAgain: 🔒 sent\ndone";
    assert_eq!(cutter.look().text, shows);

    // The next `maxd` gets the whole output again, in other pieces.
    let kept = BlockNote {
        secrets: vec![sent, hidden],
        ..note(0, Some(0))
    };
    let whole = [&before[..], after, b"\r\ndone\r\n"].concat();
    for piece in [whole.len(), 7, 1] {
        let mut again = Cutter::new(&kept, 80, 24);
        let mut at = 0;
        for bytes in whole.chunks(piece) {
            at = feed(&mut again, at, bytes);
        }
        assert_eq!(again.look().text, shows, "in pieces of {piece}");
        let (_, _, output, secrets) = again.finish();
        assert_eq!((output.text.as_str(), secrets), (shows, 2));
    }

    // One that went in output the holder no longer has still counts.
    let mut later = Cutter::new(&kept, 80, 24);
    feed(&mut later, whole.len() as u64, b"tail\r\n");
    let (_, _, output, secrets) = later.finish();
    assert_eq!((output.text.as_str(), secrets), ("tail", 2));
}

#[test]
fn a_command_in_the_session_shows_so_far_through_a_restart_of_maxd() {
    const CANARY: &str = "canary-91be-not-for-agents";
    let Some(bash) = shell("bash") else {
        return;
    };
    let first = runtime();
    let (f, terminal, block) = first.block_on(async {
        let mut f = fixture(&bash);
        f.block("echo not this one").await;
        // The prompt shows what you type, so its echo would show the secret.
        let (terminal, block) = f
            .begin("echo up; read -r -p 'Phrase: ' a; echo got ${#a}; read -r b; echo over")
            .await;
        f.look_until(terminal, Some(block), |text| text == "up\nPhrase:")
            .await;
        let secret = InputFrom {
            secret: true,
            answers_too: false,
        };
        (f.terminals)
            .input_from(
                1,
                Caller::App,
                terminal,
                format!("{CANARY}\r").into(),
                secret,
            )
            .expect("you may type");
        let got = format!("up\nPhrase: 🔒 sent\ngot {}", CANARY.len());
        let look = f
            .look_until(terminal, Some(block), |text| text.contains("got"))
            .await;
        assert_eq!((look.text, look.lines), (got, 3));
        // Only the block that runs shows.
        assert_eq!(f.terminals.look(terminal, Some(1)).await, Seen::Gone);
        assert_eq!(f.terminals.look(terminal, Some(9)).await, Seen::Gone);
        (f, terminal, block)
    });
    drop(first);
    let Fixture {
        terminals,
        notes,
        hub,
        agent,
        work,
        dir,
    } = f;
    drop((terminals, notes));

    runtime().block_on(async {
        let wiring = Terminals::wire(holds(dir.path()), hub.clone());
        let terminals = wiring.terminals.expect("real terminals");
        terminals.restoring().await;
        let mut f = Fixture {
            terminals,
            notes: wiring.notes,
            hub,
            agent,
            work,
            dir,
        };
        let look = f
            .look_until(terminal, Some(block), |text| text.contains("got"))
            .await;
        assert!(look.text.contains("Phrase: 🔒 sent\n"), "{look:?}");
        assert!(!look.text.contains(CANARY), "{look:?}");
        (f.terminals)
            .input(1, Caller::App, terminal, b"\r".to_vec())
            .expect("you may type");
        let ran = f.ended(terminal, block).await;
        assert_eq!((ran.exit, ran.secret_prompts), (Some(0), 1), "{ran:?}");
        assert!(!ran.output.text.contains(CANARY), "{ran:?}");
        assert_eq!(f.terminals.look(terminal, Some(block)).await, Seen::Gone);
        f.end().await;
    });
}

#[cfg(unix)]
#[test]
fn a_command_on_its_own_shows_so_far_in_the_terminal_panel_and_after_a_restart() {
    let first = runtime();
    let (f, terminal) = first.block_on(async {
        let mut f = fixture("/bin/sh");
        f.ask(SessionAsk::Run {
            command: "echo up; read a; echo \"more $a\"; read b".into(),
            private: false,
            fresh: Some(FreshReason::Asked),
        });
        let terminal = loop {
            if let RunNote::Opened { result, .. } = f.note().await {
                break result.expect("it opens").id;
            }
        };
        f.look_until(terminal, None, |text| text == "up").await;
        assert_eq!(
            f.terminals.move_run(Caller::App, terminal),
            ActionOutcome::Done
        );
        (f.terminals)
            .input(1, Caller::App, terminal, b"x\r".to_vec())
            .expect("you may type");
        f.look_until(terminal, None, |text| text.contains("more x"))
            .await;
        (f, terminal)
    });
    drop(first);
    let Fixture {
        terminals,
        notes,
        hub,
        agent,
        work,
        dir,
    } = f;
    drop((terminals, notes));

    runtime().block_on(async {
        let wiring = Terminals::wire(holds(dir.path()), hub.clone());
        let terminals = wiring.terminals.expect("real terminals");
        terminals.restoring().await;
        let f = Fixture {
            terminals,
            notes: wiring.notes,
            hub,
            agent,
            work,
            dir,
        };
        f.look_until(terminal, None, |text| text.contains("more x"))
            .await;
        f.end().await;
        // Its holder goes a moment after it's told its end is kept.
        timeout(WAIT, async {
            while f.terminals.look(terminal, None).await != Seen::Gone {
                tokio::time::sleep(LOOK).await;
            }
        })
        .await
        .expect("the command's terminal went");
    });
}
