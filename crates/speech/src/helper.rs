// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The app's end of the `maxhq-speech` helper: starting it, sending it what
//! the microphone hears, and telling what it says. The helper ends when
//! this does, since that closes its stdin, and one that hangs is killed.

use std::path::Path;
use std::process::Stdio;

use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot};

use crate::wire::{write_ask, write_audio, Ask, Load, Said};

/// How long the helper may take to end once its stdin closed. It takes a
/// tenth of a second, unless its graphics driver hangs.
const GRACE: Duration = Duration::from_millis(if cfg!(test) { 500 } else { 5_000 });

/// The environment the helper gets: where home and the temporary folder
/// are, and what Windows needs to start any program.
const KEPT: [&str; 5] = ["HOME", "TMPDIR", "SystemRoot", "TEMP", "TMP"];

/// What the helper told, or that it's gone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Heard {
    /// It said this.
    Said(Said),
    /// It ended, by itself or because this end was dropped.
    Gone,
}

/// A running helper.
pub struct Helper {
    to: mpsc::UnboundedSender<Vec<u8>>,
}

impl Helper {
    /// Starts the helper at `program` and has it load `load`. `heard` is
    /// called with everything it says, and last with [`Heard::Gone`].
    pub fn start(
        program: &Path,
        load: Load,
        heard: impl Fn(Heard) + Send + 'static,
    ) -> std::io::Result<Self> {
        let mut command = Command::new(program);
        // The engine reads settings from the environment, such as one more
        // library to load and a folder to write its work to.
        command.env_clear();
        for name in KEPT {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // Without this, Windows opens a console window for it.
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let mut child = command.spawn()?;
        let mut stdin = child.stdin.take().ok_or(std::io::ErrorKind::BrokenPipe)?;
        let (to, mut frames) = mpsc::unbounded_channel::<Vec<u8>>();
        let (late, end) = oneshot::channel();
        tokio::spawn(async move {
            while let Some(frame) = frames.recv().await {
                if stdin.write_all(&frame).await.is_err() {
                    break;
                }
            }
            drop(stdin);
            tokio::time::sleep(GRACE).await;
            let _ = late.send(());
        });
        tokio::spawn(follow(child, end, heard));
        let helper = Self { to };
        helper.ask(&Ask::Load(load));
        Ok(helper)
    }

    /// Asks it something.
    pub fn ask(&self, ask: &Ask) {
        let mut frame = Vec::new();
        // Writing to memory fails only for a frame that's too long, which
        // no ask is.
        if write_ask(&mut frame, ask).is_ok() {
            let _ = self.to.send(frame);
        }
    }

    /// Sends it audio.
    pub fn audio(&self, samples: &[i16]) {
        let mut frame = Vec::with_capacity(samples.len() * 2 + 5);
        if write_audio(&mut frame, samples).is_ok() {
            let _ = self.to.send(frame);
        }
    }
}

/// Tells what the helper says until it ends, and kills it when it's still
/// there at `end`.
async fn follow(mut child: Child, end: oneshot::Receiver<()>, heard: impl Fn(Heard)) {
    if let Some(errors) = child.stderr.take() {
        // The engine is told to be quiet, so what's left is why it crashed.
        // Nobody reading would fill the pipe and block it.
        tokio::spawn(async move {
            let mut lines = BufReader::new(errors).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                tracing::warn!(line, "the speech helper wrote an error");
            }
        });
    }
    if let Some(stdout) = child.stdout.take() {
        let mut lines = BufReader::new(stdout).lines();
        tokio::pin!(end);
        let mut late = false;
        loop {
            tokio::select! {
                line = lines.next_line() => match line {
                    Ok(Some(line)) => match serde_json::from_str(&line) {
                        Ok(said) => heard(Heard::Said(said)),
                        Err(error) => {
                            tracing::warn!(%error, "the speech helper said something odd");
                        }
                    },
                    Ok(None) | Err(_) => break,
                },
                _ = &mut end, if !late => {
                    late = true;
                    tracing::warn!("the speech helper didn't end by itself");
                    let _ = child.start_kill();
                }
            }
        }
    }
    match child.wait().await {
        Ok(status) if status.success() => {}
        Ok(status) => tracing::warn!(%status, "the speech helper stopped"),
        Err(error) => tracing::warn!(%error, "couldn't wait for the speech helper"),
    }
    heard(Heard::Gone);
}

#[cfg(all(test, unix))]
pub mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    use super::*;
    use crate::testing::Scratch;

    /// How long a test waits on a busy computer.
    const PATIENCE: Duration = Duration::from_secs(60);

    /// A helper that's a shell script.
    pub fn script(dir: &Scratch, text: &str) -> PathBuf {
        let path = dir.path().join("helper");
        std::fs::write(&path, format!("#!/bin/sh\n{text}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn start(program: &Path) -> (Helper, mpsc::UnboundedReceiver<Heard>) {
        let (tell, told) = mpsc::unbounded_channel();
        let load = Load {
            engine: PathBuf::new(),
            model: PathBuf::new(),
            voice: PathBuf::new(),
        };
        let helper = Helper::start(program, load, move |heard| {
            let _ = tell.send(heard);
        });
        (helper.unwrap(), told)
    }

    #[tokio::test]
    async fn it_tells_what_the_helper_says_and_that_it_ended() {
        let dir = Scratch::new();
        // More errors than a pipe holds, a line it can't read, and a crash.
        let program = script(
            &dir,
            r#"i=0; while [ $i -lt 3000 ]; do echo "an error of some forty letters or more" >&2; i=$((i+1)); done
echo '{"said":"tried"}'; echo nonsense; echo '{"said":"quiet","run":4}'; exit 3"#,
        );
        let (_helper, mut told) = start(&program);
        assert_eq!(told.recv().await, Some(Heard::Said(Said::Tried)));
        assert_eq!(told.recv().await, Some(Heard::Said(Said::Quiet { run: 4 })));
        assert_eq!(told.recv().await, Some(Heard::Gone));
        assert_eq!(told.recv().await, None);
    }

    #[tokio::test]
    async fn the_helper_gets_no_environment_but_what_it_needs() {
        let dir = Scratch::new();
        // Cargo sets it for every test, as anybody could set the engine's.
        assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
        let program = script(
            &dir,
            r#"echo "{\"said\":\"failed\",\"run\":0,\"reason\":\"[$CARGO_MANIFEST_DIR] [${HOME:+home}]\"}""#,
        );
        let (_helper, mut told) = start(&program);
        let reason = "[] [home]".to_owned();
        let said = Said::Failed { run: 0, reason };
        assert_eq!(told.recv().await, Some(Heard::Said(said)));
    }

    #[tokio::test]
    async fn dropping_it_ends_the_helper() {
        let dir = Scratch::new();
        let (helper, mut told) = start(&script(&dir, "cat >/dev/null"));
        helper.audio(&[1, 2, 3]);
        drop(helper);
        let gone = tokio::time::timeout(PATIENCE, told.recv()).await;
        assert_eq!(gone, Ok(Some(Heard::Gone)));
    }

    #[tokio::test]
    async fn a_helper_that_hangs_is_killed() {
        let dir = Scratch::new();
        // exec, so the sleep is the helper and not a child that would keep
        // its stdout open.
        let (helper, mut told) = start(&script(&dir, "exec sleep 600"));
        drop(helper);
        let gone = tokio::time::timeout(PATIENCE, told.recv()).await;
        assert_eq!(gone, Ok(Some(Heard::Gone)));
    }
}
