// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Passes the steps of taking an agent's work into or out of the container
//! on to a process that runs them as user `agent`, `maxd guest work`, and
//! its answers back, as [`apart`] does. [`crate::work::boxed`] is that
//! process.
//!
//! The steps can be asked again, so one that stops halfway costs no more
//! than starting the move's work over.

use std::io;
use std::path::Path;
use std::sync::Arc;

use maxhq_hold::RunAs;

use super::apart::{self, Apart, Ends};
use crate::work::boxed::Work;

/// The folder with what's underway, in the guest's data folder.
const DIR: &str = "moving";

/// Runs steps in a process of their own.
pub(crate) type Steps = Apart<Work>;

impl Apart<Work> {
    /// The steps for the work in `work`, run as the user `who` finds, with
    /// what's underway in `data`.
    pub(crate) fn of(data: &Path, work: &Path, who: super::link::Users) -> Self {
        let (dir, work) = (data.join(DIR), work.to_owned());
        Self::new(Arc::new(move || {
            let user = who(super::link::AGENT)
                .map_err(|err| format!("couldn't find user {}: {err}", super::link::AGENT))?;
            spawn(&dir, &work, user.as_ref())
        }))
    }

    /// Starts the process if an earlier one left something in `data`, so
    /// what it left half made goes also when no move comes by any more.
    pub(crate) async fn tidy(&self, data: &Path) {
        if data.join(DIR).exists()
            && let Err(reason) = self.wake().await
        {
            tracing::warn!("couldn't clear what's left of moved work: {reason}");
        }
    }
}

/// Starts `maxd guest work` as `user`, with a folder of its own at `dir`.
fn spawn(dir: &Path, work: &Path, user: Option<&RunAs>) -> Result<Ends, String> {
    let failed = |err: io::Error| format!("couldn't make a folder for moved work: {err}");
    std::fs::create_dir_all(dir).map_err(failed)?;
    maxhq_os::fsmode::set_mode(dir, 0o700).map_err(failed)?;
    if let Some(user) = user {
        // Only root can change the folder it's in, so it's no link.
        std::os::unix::fs::chown(dir, Some(user.uid), Some(user.gid)).map_err(failed)?;
    }
    apart::spawn::<Work>(&["work".as_ref(), dir.as_ref(), work.as_ref()], user)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    use maxhq_protocol::guest::{WorkAnswer, WorkStep, MAX_MESSAGE_LEN};
    use maxhq_protocol::ids::IdempotencyKey;
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    use super::super::apart::{Asked, Said, Talk};
    use super::*;
    use crate::work::boxed::Step;

    /// A process that does what `run` does with its end of the pipes, and
    /// how often one was started.
    fn steps<F>(run: impl Fn(u32, tokio::io::DuplexStream) -> F + Send + Sync + 'static) -> Steps
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let started = AtomicU32::new(0);
        Steps::new(Arc::new(move || {
            let (ours, theirs) = duplex(1 << 20);
            let nth = started.fetch_add(1, Ordering::Relaxed);
            let process = tokio::spawn(run(nth, theirs));
            drop(process);
            let (from, to) = split(ours);
            Ok(Ends {
                to: Box::new(to),
                from: Box::new(from),
                process: None,
            })
        }))
    }

    fn step() -> WorkStep {
        WorkStep::Claim {
            key: IdempotencyKey::derive("move"),
        }
    }

    async fn asked(steps: &Steps) -> WorkAnswer {
        let answer = steps.ask(Step {
            repo: None,
            step: step(),
        });
        tokio::time::timeout(Duration::from_secs(20), answer)
            .await
            .expect("it answers")
    }

    /// Reads a line, and answers it with `answer` if there's one.
    async fn answers(pipe: &mut tokio::io::DuplexStream, answer: Option<WorkAnswer>) {
        let mut lines = BufReader::new(&mut *pipe).lines();
        let Ok(Some(line)) = lines.next_line().await else {
            return;
        };
        let Asked { req, .. } = serde_json::from_str::<Asked<Step>>(&line).unwrap();
        if let Some(answer) = answer {
            let mut said = serde_json::to_vec(&Said { req, answer }).unwrap();
            said.push(b'\n');
            let _ = pipe.write_all(&said).await;
        }
    }

    #[tokio::test]
    async fn a_process_that_ended_gives_way_to_a_new_one() {
        // The first ends with the step in hand, as one that had nothing to
        // do for a while may.
        let steps = steps(|nth, mut pipe| async move {
            answers(&mut pipe, (nth > 0).then_some(WorkAnswer::Done)).await;
        });
        assert_eq!(asked(&steps).await, WorkAnswer::Done);
        assert_eq!(asked(&steps).await, WorkAnswer::Done);
    }

    #[tokio::test]
    async fn one_that_never_answers_right_costs_only_the_step() {
        let says = |text: &'static [u8]| {
            steps(move |_, mut pipe| async move {
                let _ = pipe.write_all(text).await;
                // It stays, and says no more.
                let mut lines = BufReader::new(pipe).lines();
                while let Ok(Some(_)) = lines.next_line().await {}
            })
        };
        let stopped = WorkAnswer::Refused {
            reason: Work::STOPPED.into(),
        };
        assert_eq!(asked(&says(b"not an answer\n")).await, stopped);
        assert_eq!(asked(&says(b"{\"req\":1}\n")).await, stopped);
    }

    #[tokio::test]
    async fn an_answer_too_long_for_the_host_never_goes_there() {
        let steps = steps(|_, mut pipe| async move {
            let data = "A".repeat(MAX_MESSAGE_LEN);
            answers(&mut pipe, Some(WorkAnswer::Part { data })).await;
        });
        let WorkAnswer::Refused { reason } = asked(&steps).await else {
            panic!("it's too long");
        };
        assert!(reason.contains("too many files"), "{reason}");
    }
}
