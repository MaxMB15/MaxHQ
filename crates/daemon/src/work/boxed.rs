// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The same steps in a container. They run there as user `agent`, in a
//! process of their own that `maxd guest` starts, so nothing of them can
//! reach what that user can't, and every file that lands is that user's.
//!
//! Work lands in a worktree in the work folder, where `guest::worktree`
//! looks for the one of a new agent by its branch. Until the host claims it
//! for its agent it goes by itself after a while, and so does one that a
//! process that stopped left half made.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use maxhq_core::git::find_checkout;
use maxhq_protocol::guest::{WorkAnswer, WorkStep};
use maxhq_protocol::ids::IdempotencyKey;
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::work::{WorkLanding, WorkStays};
use maxhq_protocol::worktrees::ProjectWorktrees;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tracing::warn;

use super::{landing, lock, look, private, Expected, Home, Look, Where, Works, GONE, KEPT};
use crate::clean_up::hold;
use crate::db::Db;
use crate::guest::worktree;
use crate::worktrees::{self, Tree};

/// What `maxd guest` asks of the process that runs the steps, a line each.
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Asked {
    pub(crate) req: u64,
    /// The repository the container checks out, as the host says.
    pub(crate) repo: Option<String>,
    pub(crate) step: WorkStep,
}

/// What that process answers, a line each.
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Said {
    pub(crate) req: u64,
    pub(crate) answer: WorkAnswer,
}

/// The work underway in this container.
pub(crate) struct Inside {
    works: Works,
    /// Notes the worktrees that work landed in, until an agent has each.
    db: Db,
    /// The folder with the repository and its worktrees.
    work: PathBuf,
    /// The worktrees an agent is about to start in, which go only when the
    /// host says so.
    claimed: Mutex<HashMap<IdempotencyKey, (Tree, Instant)>>,
}

impl Inside {
    /// The work underway in `dir`, which holds nothing else, for the
    /// repository in the folder `work`. What a process that stopped left
    /// half made goes.
    pub(crate) async fn open(dir: &Path, work: PathBuf) -> Result<Self, String> {
        private(dir).map_err(|err| format!("couldn't make {}: {err}", dir.display()))?;
        let db = Db::open(&dir.join("notes.db"))
            .map_err(|err| format!("couldn't open the notes on landed work: {err}"))?;
        db.hold_in(dir.join(hold::DIR));
        hold::go_on(&db).await;
        // This process doesn't run for long, so here the clock counts.
        for id in hold::due(&db, hold::DAYS, Timestamp::now().0).await {
            if let Err(reason) = hold::let_go(&db, &id).await {
                warn!(reason, id, "a held worktree stays longer");
            }
        }
        worktrees::clean_up(&db, |_| false).await;
        Ok(Self {
            works: Works::new(dir.join("packed"), db.clone()),
            db,
            work,
            claimed: Mutex::default(),
        })
    }

    /// Whether nothing waits for another step.
    pub(crate) fn is_idle(&self) -> bool {
        self.works.is_empty() && lock(&self.claimed).is_empty()
    }

    /// Runs one step. `repo` is the repository the container checks out.
    pub(crate) async fn answer(&self, repo: Option<&str>, step: WorkStep) -> WorkAnswer {
        lock(&self.claimed).retain(|_, (_, at)| at.elapsed() < KEPT);
        match step {
            WorkStep::Look {
                cwd,
                has,
                env,
                others,
            } => {
                let looked = worktrees::blocking(move || {
                    let cwd = Path::new(&cwd);
                    let others: Vec<PathBuf> = others.into_iter().map(PathBuf::from).collect();
                    look(&Look {
                        cwd,
                        has: &has,
                        env: env.map(kept).as_ref(),
                        others: beside(cwd, &others),
                        boxed: true,
                    })
                });
                match looked.await {
                    Ok(look) => WorkAnswer::Looked {
                        look: Box::new(look),
                    },
                    Err(reason) => WorkAnswer::Refused { reason },
                }
            }
            WorkStep::Pack { key, cwd, has, env } => {
                let env = env.map(kept);
                said(self.works.pack(key, cwd.into(), has, env, None, true).await)
            }
            WorkStep::Read { key, offset, len } => said(self.works.read(key, offset, len).await),
            WorkStep::Landing { look, unproven } => {
                // The host knows the limit.
                let found = self.lands(repo, 0, unproven);
                let landed = match found {
                    Ok(at) => worktrees::blocking(move || landing(&look, &at)).await,
                    Err(reason) => Err(reason),
                };
                let landing = landed.unwrap_or_else(|reason| WorkLanding {
                    stays: Some(WorkStays::Failed { reason }),
                    ..WorkLanding::default()
                });
                WorkAnswer::Landing {
                    landing: Box::new(landing),
                }
            }
            WorkStep::Expect {
                key,
                pack,
                branch,
                limit_mb,
                unproven,
            } => match self.lands(repo, limit_mb, unproven) {
                Ok(at) => {
                    let expected = Expected {
                        pack: *pack,
                        branch,
                        trusted: None,
                        at,
                    };
                    said(self.works.expect(key, expected).await)
                }
                Err(reason) => WorkAnswer::Refused { reason },
            },
            WorkStep::Write { key, offset, data } => {
                said(self.works.write(key, offset, data).await)
            }
            WorkStep::Land { key } => said(self.works.land(key).await),
            WorkStep::Claim { key } => self.claim(key).await,
            WorkStep::Drop { key } => {
                self.works.drop_work(key).await;
                let claimed = lock(&self.claimed).remove(&key);
                if let Some((tree, _)) = claimed {
                    worktrees::discard(&self.db, &tree.path, &tree.record).await;
                }
                WorkAnswer::Done
            }
        }
    }

    /// Keeps the worktree that work landed in for its agent. From here on
    /// only the host has it go.
    async fn claim(&self, key: IdempotencyKey) -> WorkAnswer {
        let there = lock(&self.claimed).get(&key).map(|(tree, _)| waits(tree));
        if let Some(answer) = there {
            return answer;
        }
        let Some(tree) = self.works.claim(key).await else {
            return WorkAnswer::Refused {
                reason: GONE.to_owned(),
            };
        };
        // With no note of it, nothing here takes it for half made.
        if let Err(err) = self.db.remove_worktree(&tree.path) {
            return WorkAnswer::Refused {
                reason: format!("couldn't keep the worktree: {err}"),
            };
        }
        let answer = waits(&tree);
        lock(&self.claimed).insert(key, (tree, Instant::now()));
        answer
    }

    /// Where work lands in this container.
    fn lands(&self, repo: Option<&str>, limit_mb: u32, unproven: bool) -> Result<Where, String> {
        Ok(Where {
            folder: worktree::find_repo(&self.work, repo)?,
            home: Home::Container(self.work.clone()),
            kept: kept(Vec::new()),
            limit_mb,
            unproven,
            now: Timestamp::now(),
        })
    }
}

/// The settings that bring along the ignored files by these patterns.
fn kept(copy: Vec<String>) -> ProjectWorktrees {
    ProjectWorktrees {
        copy,
        ..ProjectWorktrees::default()
    }
}

/// The answer that `tree` waits for its agent.
fn waits(tree: &Tree) -> WorkAnswer {
    let inside = tree.cwd.strip_prefix(&tree.path);
    let parts = inside.into_iter().flat_map(Path::components);
    let parts = parts.map(|part| part.as_os_str().to_string_lossy().into_owned());
    WorkAnswer::Claimed {
        branch: tree.record.branch.clone(),
        inside: parts.collect::<Vec<_>>().join("/"),
    }
}

/// How many of the folders `others` are in the same checkout as `cwd`. A
/// worktree inside another checkout isn't in that one.
pub(crate) fn beside(cwd: &Path, others: &[PathBuf]) -> u32 {
    let root = find_checkout(cwd).map(|checkout| checkout.root);
    let same = |folder: &&PathBuf| {
        root.is_some() && find_checkout(folder).map(|checkout| checkout.root) == root
    };
    u32::try_from(others.iter().filter(same).count()).unwrap_or(u32::MAX)
}

/// A step's outcome as the guest link has it.
fn said(outcome: ActionOutcome) -> WorkAnswer {
    match outcome {
        ActionOutcome::WorkPacked { pack } => WorkAnswer::Packed { pack },
        ActionOutcome::WorkPart { data } => WorkAnswer::Part { data },
        ActionOutcome::WorkTaken { next, window_end } => WorkAnswer::Taken { next, window_end },
        ActionOutcome::WorkLanded { state, place } => WorkAnswer::Landed { state, place },
        ActionOutcome::Done => WorkAnswer::Done,
        ActionOutcome::Refused { reason } => WorkAnswer::Refused { reason },
        _ => WorkAnswer::Refused {
            reason: "MaxHQ couldn't do that.".to_owned(),
        },
    }
}

/// Runs the steps that come on `from`, each on its own, and answers on
/// `to`. It ends with `from`, or once nothing was asked for `quiet` and
/// nothing is underway.
pub(crate) async fn serve(
    inside: Arc<Inside>,
    from: impl AsyncRead + Unpin,
    mut to: impl AsyncWrite + Unpin,
    quiet: Duration,
) -> io::Result<()> {
    let mut lines = BufReader::new(from).lines();
    let (tx, mut answers) = mpsc::unbounded_channel::<Said>();
    let mut running = 0usize;
    loop {
        tokio::select! {
            line = lines.next_line() => {
                let Some(line) = line? else {
                    return Ok(());
                };
                let asked: Asked = serde_json::from_str(&line)?;
                running += 1;
                let (inside, tx) = (inside.clone(), tx.clone());
                tokio::spawn(async move {
                    let Asked { req, repo, step } = asked;
                    let answer = inside.answer(repo.as_deref(), step).await;
                    let _ = tx.send(Said { req, answer });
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
                if inside.is_idle() {
                    return Ok(());
                }
            }
        }
    }
}

/// How long the process stays with nothing to do.
const QUIET: Duration = Duration::from_secs(5 * 60);

/// `maxd guest work <folder> <work>`: runs the steps on stdin until that
/// ends, as whoever started it.
pub(crate) fn main(dir: &Path, work: &Path) -> std::process::ExitCode {
    use std::process::ExitCode;

    crate::init_logging();
    let runtime = match crate::multi_thread_runtime() {
        Ok(runtime) => runtime,
        Err(err) => {
            warn!("couldn't start the runtime: {err}");
            return ExitCode::FAILURE;
        }
    };
    let served = runtime.block_on(async {
        let inside = Arc::new(Inside::open(dir, work.to_owned()).await?);
        serve(inside, tokio::io::stdin(), tokio::io::stdout(), QUIET)
            .await
            .map_err(|err| err.to_string())
    });
    // A read of stdin can't be called off, and it would hold this up.
    runtime.shutdown_background();
    match served {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            warn!("the steps of an agent's move stopped: {reason}");
            ExitCode::FAILURE
        }
    }
}
