// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Has a process of its own do what reads or writes in folders that user
//! `agent` can change. The guest runs as root, and such a process as that
//! user, so nothing asked of it can reach what the user can't, and every
//! file it makes is that user's. Asks go to it and answers come back a line
//! each. It starts at the first ask and ends once it has nothing to do.

use std::collections::HashMap;
use std::io;
use std::marker::PhantomData;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use maxhq_hold::RunAs;
use maxhq_protocol::guest::MAX_MESSAGE_LEN;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot};

use super::worktree;
use crate::guestlink::wire::Abort;

/// The most bytes an answer may take, with room left for the message that
/// carries it to the host, which drops the link over one that's too long.
const MAX_ANSWER: usize = MAX_MESSAGE_LEN - 1024;

/// How often an ask goes to a new process when the one it went to ended.
const TRIES: u32 = 2;

/// The longest line read at all, so an answer that's too long to send still
/// says so.
const MAX_LINE: usize = 64 * 1024 * 1024;

/// What such a process is asked and answers.
pub(crate) trait Talk: 'static {
    type Ask: Serialize + DeserializeOwned + Clone + Send + 'static;
    type Answer: Serialize + DeserializeOwned + Send + 'static;
    /// What the process does, for the log.
    const WHAT: &'static str;
    /// What an ask says when it got no answer.
    const STOPPED: &'static str;
    /// What an ask says when its answer doesn't fit.
    const TOO_LONG: &'static str;

    fn refused(reason: String) -> Self::Answer;
}

/// What the guest asks of the process, a line each.
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Asked<A> {
    pub(crate) req: u64,
    pub(crate) ask: A,
}

/// What the process answers, a line each.
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Said<A> {
    pub(crate) req: u64,
    pub(crate) answer: A,
}

/// The guest's end of a process.
pub(crate) struct Ends {
    pub(crate) to: Box<dyn AsyncWrite + Send + Unpin>,
    pub(crate) from: Box<dyn AsyncRead + Send + Unpin>,
    /// Ends it when it drops.
    pub(crate) process: Option<tokio::process::Child>,
}

/// Starts such a process.
pub(crate) type Start = Arc<dyn Fn() -> Result<Ends, String> + Send + Sync>;

/// Asks a process of its own.
pub(crate) struct Apart<T: Talk> {
    start: Start,
    running: tokio::sync::Mutex<Option<Arc<Running<T>>>>,
    next: AtomicU64,
}

/// The process that runs now.
struct Running<T: Talk> {
    lines: mpsc::UnboundedSender<Vec<u8>>,
    waiting: Arc<Waiting<T>>,
    _tasks: [Abort<()>; 2],
}

/// The asks that wait for an answer, or none once nothing answers.
type Waits<T> = Option<HashMap<u64, oneshot::Sender<<T as Talk>::Answer>>>;

struct Waiting<T: Talk>(Mutex<Waits<T>>, PhantomData<fn() -> T>);

impl<T: Talk> Waiting<T> {
    fn lock(&self) -> MutexGuard<'_, Waits<T>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl<T: Talk> Apart<T> {
    pub(crate) fn new(start: Start) -> Self {
        Self {
            start,
            running: tokio::sync::Mutex::new(None),
            next: AtomicU64::new(1),
        }
    }

    /// Asks the process, starting it when none runs.
    pub(crate) async fn ask(&self, ask: T::Ask) -> T::Answer {
        for _ in 0..TRIES {
            let running = match self.running().await {
                Ok(running) => running,
                Err(reason) => return T::refused(reason),
            };
            let req = self.next.fetch_add(1, Ordering::Relaxed);
            let asked = Asked {
                req,
                ask: ask.clone(),
            };
            let mut line = match serde_json::to_vec(&asked) {
                Ok(line) => line,
                Err(err) => return T::refused(err.to_string()),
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
        T::refused(T::STOPPED.to_owned())
    }

    /// The process that runs, or a new one.
    async fn running(&self) -> Result<Arc<Running<T>>, String> {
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

    /// Starts the process if none runs.
    pub(crate) async fn wake(&self) -> Result<(), String> {
        self.running().await.map(drop)
    }
}

impl<T: Talk> Running<T> {
    fn new(ends: Ends) -> Self {
        let Ends {
            mut to,
            from,
            process,
        } = ends;
        let (lines, mut queue) = mpsc::unbounded_channel::<Vec<u8>>();
        let waiting = Arc::new(Waiting(Mutex::new(Some(HashMap::new())), PhantomData));
        let writes = tokio::spawn(async move {
            while let Some(line) = queue.recv().await {
                if to.write_all(&line).await.is_err() || to.flush().await.is_err() {
                    return;
                }
            }
        });
        let answers = waiting.clone();
        let reads = tokio::spawn(async move {
            let ended = read::<T>(from, &answers).await;
            // Whoever still waits hears that nothing comes.
            answers.lock().take();
            if let Err(err) = ended {
                tracing::warn!("the process that {} said something odd: {err}", T::WHAT);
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
async fn read<T: Talk>(from: impl AsyncRead + Unpin, waiting: &Waiting<T>) -> io::Result<()> {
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
        let Said { req, mut answer } = serde_json::from_slice::<Said<T::Answer>>(&line)?;
        if line.len() > MAX_ANSWER {
            answer = T::refused(T::TOO_LONG.to_owned());
        }
        let waits = waiting.lock().as_mut().and_then(|all| all.remove(&req));
        if let Some(waits) = waits {
            let _ = waits.send(answer);
        }
    }
}

/// Starts `maxd guest` with `args` as `user`.
pub(crate) fn spawn<T: Talk>(
    args: &[&std::ffi::OsStr],
    user: Option<&RunAs>,
) -> Result<Ends, String> {
    let failed = |err: io::Error| format!("couldn't start the process that {}: {err}", T::WHAT);
    let program: PathBuf = std::env::current_exe().map_err(failed)?;
    let mut command = std::process::Command::new(program);
    command.arg("guest").args(args);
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
        return Err(format!("the process that {} has no pipes", T::WHAT));
    };
    Ok(Ends {
        to: Box::new(to),
        from: Box::new(from),
        process: Some(process),
    })
}

/// The process's own side: answers the asks that come on `from`, each on its
/// own, on `to`. It ends with `from`, or once nothing was asked for `quiet`
/// and `idle` says nothing is underway.
pub(crate) async fn serve<T, F>(
    from: impl AsyncRead + Unpin,
    mut to: impl AsyncWrite + Unpin,
    quiet: Duration,
    answer: impl Fn(T::Ask) -> F,
    idle: impl Fn() -> bool,
) -> io::Result<()>
where
    T: Talk,
    F: Future<Output = T::Answer> + Send + 'static,
{
    let mut lines = BufReader::new(from).lines();
    let (tx, mut answers) = mpsc::unbounded_channel::<Said<T::Answer>>();
    let mut running = 0usize;
    loop {
        tokio::select! {
            line = lines.next_line() => {
                let Some(line) = line? else {
                    return Ok(());
                };
                let Asked { req, ask } = serde_json::from_str::<Asked<T::Ask>>(&line)?;
                running += 1;
                let (answer, tx) = (answer(ask), tx.clone());
                tokio::spawn(async move {
                    let _ = tx.send(Said { req, answer: answer.await });
                });
            }
            Some(said) = answers.recv() => {
                running -= 1;
                let mut line = serde_json::to_vec(&said)?;
                line.push(b'\n');
                to.write_all(&line).await?;
                to.flush().await?;
            }
            () = tokio::time::sleep(quiet), if running == 0 => {
                if idle() {
                    return Ok(());
                }
            }
        }
    }
}

/// Runs `serve` as the whole of a process, as whoever started it.
pub(crate) fn main<T: Talk>(
    serve: impl Future<Output = Result<(), String>>,
) -> std::process::ExitCode {
    use std::process::ExitCode;

    crate::init_logging();
    let runtime = match crate::multi_thread_runtime() {
        Ok(runtime) => runtime,
        Err(err) => {
            tracing::warn!("couldn't start the runtime: {err}");
            return ExitCode::FAILURE;
        }
    };
    let served = runtime.block_on(serve);
    // A read of stdin can't be called off, and it would hold this up.
    runtime.shutdown_background();
    match served {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            tracing::warn!("the process that {} stopped: {reason}", T::WHAT);
            ExitCode::FAILURE
        }
    }
}
