// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Passes the steps of taking an agent's work into or out of the container
//! on to a process that runs them as user `agent`, `maxd guest work`, and
//! its answers back. This service runs as root, and everything those steps
//! read and write is in folders that user can change, so none of it is done
//! here. [`crate::work::boxed`] is that process.
//!
//! It starts at the first step and ends once it has nothing to do. The
//! steps can be asked again, so one that stops halfway costs no more than
//! starting the move's work over.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use maxhq_hold::RunAs;
use maxhq_protocol::guest::{WorkAnswer, WorkStep, MAX_MESSAGE_LEN};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot};

use super::worktree;
use crate::guestlink::wire::Abort;
use crate::work::boxed::{Asked, Said};

/// The folder with what's underway, in the guest's data folder.
const DIR: &str = "moving";

/// The most bytes an answer may take, with room left for the message that
/// carries it to the host, which drops the link over one that's too long.
const MAX_ANSWER: usize = MAX_MESSAGE_LEN - 1024;

/// How often a step goes to a new process when the one it went to ended.
const TRIES: u32 = 2;

/// What a step says when it got no answer.
const STOPPED: &str = "The step stopped halfway.";

/// A process that runs the steps.
pub(crate) struct Ends {
    pub(crate) to: Box<dyn AsyncWrite + Send + Unpin>,
    pub(crate) from: Box<dyn AsyncRead + Send + Unpin>,
    /// Ends it when it drops.
    pub(crate) process: Option<tokio::process::Child>,
}

/// Starts such a process.
pub(crate) type Start = Arc<dyn Fn() -> Result<Ends, String> + Send + Sync>;

/// Runs steps in a process of their own.
pub(crate) struct Steps {
    start: Start,
    running: tokio::sync::Mutex<Option<Arc<Running>>>,
    next: AtomicU64,
}

/// The process that runs now.
struct Running {
    lines: mpsc::UnboundedSender<Vec<u8>>,
    waiting: Arc<Waiting>,
    _tasks: [Abort<()>; 2],
}

/// The steps that wait for an answer, or none once nothing answers.
#[derive(Default)]
struct Waiting(Mutex<Option<HashMap<u64, oneshot::Sender<WorkAnswer>>>>);

impl Waiting {
    fn lock(&self) -> MutexGuard<'_, Option<HashMap<u64, oneshot::Sender<WorkAnswer>>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Steps {
    pub(crate) fn new(start: Start) -> Self {
        Self {
            start,
            running: tokio::sync::Mutex::new(None),
            next: AtomicU64::new(1),
        }
    }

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

    /// Runs `step`, for the container that checks out `repo`.
    pub(crate) async fn ask(&self, repo: Option<String>, step: WorkStep) -> WorkAnswer {
        for _ in 0..TRIES {
            let running = match self.running().await {
                Ok(running) => running,
                Err(reason) => return WorkAnswer::Refused { reason },
            };
            let req = self.next.fetch_add(1, Ordering::Relaxed);
            let asked = Asked {
                req,
                repo: repo.clone(),
                step: step.clone(),
            };
            let mut line = match serde_json::to_vec(&asked) {
                Ok(line) => line,
                Err(err) => {
                    return WorkAnswer::Refused {
                        reason: err.to_string(),
                    }
                }
            };
            line.push(b'\n');
            let (tx, answer) = oneshot::channel();
            match running.waiting.lock().as_mut() {
                Some(waiting) => waiting.insert(req, tx),
                // It ended just now, since it had nothing to do.
                None => continue,
            };
            let _ = running.lines.send(line);
            if let Ok(answer) = answer.await {
                return answer;
            }
        }
        WorkAnswer::Refused {
            reason: STOPPED.to_owned(),
        }
    }

    /// The process that runs, or a new one.
    async fn running(&self) -> Result<Arc<Running>, String> {
        let mut running = self.running.lock().await;
        if let Some(there) = &*running
            && there.waiting.lock().is_some()
        {
            return Ok(there.clone());
        }
        let new = Arc::new(Running::new((self.start)()?));
        *running = Some(new.clone());
        Ok(new)
    }

    /// Starts the process if an earlier one left something in `data`, so
    /// what it left half made goes also when no move comes by any more.
    pub(crate) async fn tidy(&self, data: &Path) {
        if data.join(DIR).exists()
            && let Err(reason) = self.running().await
        {
            tracing::warn!("couldn't clear what's left of moved work: {reason}");
        }
    }
}

impl Running {
    fn new(ends: Ends) -> Self {
        let Ends {
            mut to,
            from,
            process,
        } = ends;
        let (lines, mut queue) = mpsc::unbounded_channel::<Vec<u8>>();
        let waiting = Arc::new(Waiting(Mutex::new(Some(HashMap::new()))));
        let writes = tokio::spawn(async move {
            while let Some(line) = queue.recv().await {
                if to.write_all(&line).await.is_err() || to.flush().await.is_err() {
                    return;
                }
            }
        });
        let answers = waiting.clone();
        let reads = tokio::spawn(async move {
            let ended = read(from, &answers).await;
            // Whoever still waits hears that nothing comes.
            answers.lock().take();
            if let Err(err) = ended {
                tracing::warn!("the process that moves work said something odd: {err}");
            }
            drop(process);
        });
        Self {
            lines,
            waiting,
            _tasks: [Abort(writes), Abort(reads)],
        }
    }
}

/// Hands over the answers that come on `from`, until it ends. It comes
/// from a process the agent's own user runs, so one too long or that can't
/// be read ends it.
async fn read(from: impl AsyncRead + Unpin, waiting: &Waiting) -> io::Result<()> {
    let mut from = BufReader::new(from);
    let mut line = Vec::new();
    loop {
        line.clear();
        loop {
            let there = from.fill_buf().await?;
            if there.is_empty() {
                return Ok(());
            }
            let end = there.iter().position(|&byte| byte == b'\n');
            let take = end.map_or(there.len(), |end| end + 1);
            line.extend_from_slice(&there[..take]);
            from.consume(take);
            if line.len() > MAX_LINE {
                return Err(io::Error::other("an answer was too long"));
            }
            if end.is_some() {
                break;
            }
        }
        let Said { req, mut answer } = serde_json::from_slice(&line)?;
        if line.len() > MAX_ANSWER {
            answer = WorkAnswer::Refused {
                reason: "It has too many files for one move.".to_owned(),
            };
        }
        let waits = waiting.lock().as_mut().and_then(|all| all.remove(&req));
        if let Some(waits) = waits {
            let _ = waits.send(answer);
        }
    }
}

/// The longest line read at all, so a list of files that's too long to send
/// still gets an answer.
const MAX_LINE: usize = 64 * 1024 * 1024;

/// Starts `maxd guest work` as `user`, with a folder of its own at `dir`.
fn spawn(dir: &Path, work: &Path, user: Option<&RunAs>) -> Result<Ends, String> {
    let failed = |err: io::Error| format!("couldn't start the process that moves work: {err}");
    std::fs::create_dir_all(dir).map_err(failed)?;
    maxhq_os::fsmode::set_mode(dir, 0o700).map_err(failed)?;
    if let Some(user) = user {
        // Only root can change the folder it's in, so it's no link.
        std::os::unix::fs::chown(dir, Some(user.uid), Some(user.gid)).map_err(failed)?;
    }
    let program: PathBuf = std::env::current_exe().map_err(failed)?;
    let mut command = std::process::Command::new(program);
    command.args(["guest", "work"]).arg(dir).arg(work);
    if let Some(user) = user {
        worktree::as_user(&mut command, user);
    }
    command
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let mut process = tokio::process::Command::from(command)
        .kill_on_drop(true)
        .spawn()
        .map_err(failed)?;
    let (to, from) = (process.stdin.take(), process.stdout.take());
    let (Some(to), Some(from)) = (to, from) else {
        return Err("the process that moves work has no pipes".to_owned());
    };
    Ok(Ends {
        to: Box::new(to),
        from: Box::new(from),
        process: Some(process),
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicU32;
    use std::time::Duration;

    use maxhq_protocol::ids::IdempotencyKey;
    use tokio::io::{duplex, split};

    use super::*;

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
        let answer = steps.ask(None, step());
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
        let Asked { req, .. } = serde_json::from_str(&line).unwrap();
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
            reason: STOPPED.into(),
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
