// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `Files`: the files of a checkout, for the editor in the app. The server
//! lets only the app and phones whose switch is on ask. The same code answers
//! for a folder on this device and, in `maxd guest files`, for one in a
//! container, where it runs as the agents' user.
//!
//! Every ask starts over from the agent's folder and keeps nothing open, so
//! an editor that closed costs nothing. A path is walked from the checkout's
//! top a folder at a time ([`place`]), so none leads out of it, through a
//! link or into a `.git`.

#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) mod boxed;
mod change;
mod checked;
mod edit;
mod list;
mod marks;
mod place;
mod search;
#[cfg(test)]
mod tests;
mod text;
mod watch;
mod whose;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, LazyLock, Mutex, PoisonError};
use std::time::Duration;

use maxhq_protocol::files::{FilesAnswer, FilesAsk, FilesWhy, WATCH_WAIT_SECS};
use maxhq_protocol::ids::IdempotencyKey;
use maxhq_protocol::message::ActionOutcome;
use ring::digest::{digest, SHA256};
use tokio::sync::Semaphore;

use crate::changes::READ_WITHIN;
use crate::drive::PlaceHost;
use crate::folders::{in_turn, Answers};
use crate::session::holders::HolderPlaces;

pub(crate) use whose::Edits;

/// How long an answer waits for the disk.
const ANSWER_IN: Duration = Duration::from_secs(10);

/// How long the host waits for a guest: for the longest ask, and a little for
/// the way.
pub(crate) const GUEST_WAIT: Duration = Duration::from_secs(WATCH_WAIT_SECS as u64 + 10);

/// How many asks read or write at once. One whose disk hangs keeps its turn.
const AT_ONCE: usize = 8;

/// How long an ask waits for one before it that changes the same thing. It
/// ends sooner than the wait for its answer, so it keeps no turn.
const SAME_IN: Duration = Duration::from_secs(8);

/// The data folder's folder for notes of the saves underway.
const SAVING: &str = "saving";

/// How many times git runs at once here.
const GIT_AT_ONCE: usize = 2;

/// How many answers to changes are kept for resends.
const KEPT: usize = 256;

const TOO_LONG: &str = "The disk took too long.";
const BUSY: &str = "The disk doesn't answer. Try again in a moment.";

static TURNS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(AT_ONCE)));
static GIT_TURNS: LazyLock<Arc<Semaphore>> =
    LazyLock::new(|| Arc::new(Semaphore::new(GIT_AT_ONCE)));

/// The last answers to asks that changed something, so a resend after a
/// dropped connection gets the first one, not "it changed".
static CHANGED: LazyLock<Answers> = LazyLock::new(|| Answers::new(KEPT));

/// Clears up after the saves that `maxd` stopped in the middle of, in the
/// data folder `data`. Its own ones may go on meanwhile.
pub(crate) fn mend(data: &Path) {
    crate::saves::mend_yours(&data.join(SAVING));
}

/// A thing's turn to change, one at a time for each path.
struct Turn(PathBuf);

static CHANGING: LazyLock<(Mutex<HashSet<PathBuf>>, Condvar)> = LazyLock::new(Default::default);

impl Turn {
    /// Waits for the turn, or gives up after `most`.
    fn take(path: PathBuf, most: Duration) -> Option<Self> {
        let (changing, freed) = &*CHANGING;
        let held = changing.lock().unwrap_or_else(PoisonError::into_inner);
        let (mut held, _) = freed
            .wait_timeout_while(held, most, |held| held.contains(&path))
            .unwrap_or_else(PoisonError::into_inner);
        held.insert(path.clone()).then(|| Self(path))
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        let (changing, freed) = &*CHANGING;
        let mut held = changing.lock().unwrap_or_else(PoisonError::into_inner);
        held.remove(&self.0);
        freed.notify_all();
    }
}

/// What an ask says when another one is still at the same thing.
fn still_at_it() -> No {
    No::new(
        FilesWhy::Unreachable,
        "It's still being done. Try again in a moment.",
    )
}

/// Why an ask is refused.
#[derive(Clone, Debug, PartialEq, Eq)]
struct No {
    why: FilesWhy,
    reason: String,
}

impl No {
    fn new(why: FilesWhy, reason: impl Into<String>) -> Self {
        Self {
            why,
            reason: reason.into(),
        }
    }
}

impl From<No> for FilesAnswer {
    fn from(no: No) -> Self {
        Self::Refused {
            why: no.why,
            reason: no.reason,
        }
    }
}

/// What an ask is about: a folder on this device or in a container.
pub(crate) struct Where {
    pub(crate) cwd: PathBuf,
    /// The top folder it's about, or none for `Open`.
    pub(crate) top: Option<String>,
    pub(crate) host: PlaceHost,
}

/// Answers the app's request with `key`.
pub(crate) async fn answer(
    places: Arc<dyn HolderPlaces>,
    edits: Edits,
    at: Where,
    key: IdempotencyKey,
    ask: FilesAsk,
) -> ActionOutcome {
    let changes = ask.changes();
    let work = async move {
        let mut answer = match at.host {
            PlaceHost::Local => here(at.cwd.clone(), at.top.clone(), ask, Home::own(true)).await,
            PlaceHost::Guest { workspace } => {
                let asked = boxed::InFolder {
                    cwd: at.cwd.to_string_lossy().into_owned(),
                    top: at.top.clone(),
                    ask: ask.clone(),
                };
                match places.files(workspace, asked).await {
                    Ok(answer) => checked::checked(&ask, answer),
                    Err(reason) => No::new(FilesWhy::Unreachable, reason).into(),
                }
            }
        };
        edits.say(&at, &mut answer);
        let unsure = matches!(
            answer,
            FilesAnswer::Refused {
                why: FilesWhy::Unreachable,
                ..
            }
        );
        let answer = ActionOutcome::Files {
            answer: Box::new(answer),
        };
        // Nobody knows how that went, so a resend asks again.
        if unsure {
            Err(answer)
        } else {
            Ok(answer)
        }
    };
    if changes {
        CHANGED.once(key, work).await
    } else {
        work.await.unwrap_or_else(|answer| answer)
    }
}

/// Refuses a request for files this device can't find.
pub(crate) fn unreachable(reason: String) -> ActionOutcome {
    ActionOutcome::Files {
        answer: Box::new(No::new(FilesWhy::Unreachable, reason).into()),
    }
}

/// Where an ask is answered.
#[derive(Clone, Debug)]
pub(crate) struct Home {
    /// Whether git settings of the repository's own wait for your yes, which
    /// they do everywhere but in a container.
    pub(crate) asks: bool,
    /// The data folder, which keeps what you delete for a while.
    pub(crate) data: Option<PathBuf>,
}

impl Home {
    /// This process's own.
    pub(crate) fn own(asks: bool) -> Self {
        Self {
            asks,
            // A test never leaves anything in this device's own.
            data: maxhq_core::paths::data_dir().filter(|_| !cfg!(test)),
        }
    }
}

/// Answers an ask about the files around `cwd` on this system, whose top
/// folder is `top`.
pub(crate) async fn here(
    cwd: PathBuf,
    top: Option<String>,
    ask: FilesAsk,
    home: Home,
) -> FilesAnswer {
    // Opening is what says which folder it is.
    let top = match (&ask, top) {
        (FilesAsk::Open, _) => None,
        (_, None) => return No::new(FilesWhy::Invalid, "The ask names no folder.").into(),
        (_, top) => top,
    };
    let long = matches!(ask, FilesAsk::Read { from: 0, .. });
    let names = matches!(ask, FilesAsk::Find { .. });
    let prunes = match ask {
        FilesAsk::Open => Some(Duration::ZERO),
        FilesAsk::Delete { .. } => Some(change::FRESH),
        _ => None,
    };
    if let (Some(after), Some(data)) = (prunes, home.data.clone()) {
        tokio::spawn(async move {
            tokio::time::sleep(after).await;
            let _ = tokio::task::spawn_blocking(move || change::prune(&data)).await;
        });
    }
    let answer = match ask {
        FilesAsk::Watch {
            watch,
            folders,
            files,
            marks,
        } => {
            let held = watch::Held {
                folders,
                files,
                marks,
            };
            watch::wait((cwd, top), watch, held).await
        }
        FilesAsk::Search { search, query } => search::search((cwd, top), search, query).await,
        ask => {
            let (turns, within) = if uses_git(&ask) {
                (&GIT_TURNS, READ_WITHIN)
            } else {
                (&TURNS, ANSWER_IN)
            };
            let work = move || Ok(run(&cwd, top.as_deref(), ask, &home));
            in_turn(turns, within, TOO_LONG, work)
                .await
                .unwrap_or_else(|reason| Err(No::new(FilesWhy::Unreachable, reason)))
        }
    };
    if names {
        tokio::spawn(async {
            while let Some(left) = search::forget_names() {
                tokio::time::sleep(left + Duration::from_secs(1)).await;
            }
        });
    }
    if long {
        // Its other parts come within a moment, or never.
        tokio::spawn(async {
            tokio::time::sleep(edit::KEEP_PARTS + Duration::from_secs(1)).await;
            edit::forget_parts();
        });
    }
    answer.unwrap_or_else(FilesAnswer::from)
}

fn uses_git(ask: &FilesAsk) -> bool {
    use maxhq_protocol::files::FileSide::Committed;
    matches!(
        ask,
        FilesAsk::Marks { .. }
            | FilesAsk::Read {
                side: Committed,
                ..
            }
    )
}

/// Does what an ask that answers at once asks. This blocks.
fn run(cwd: &Path, top: Option<&str>, ask: FilesAsk, home: &Home) -> Result<FilesAnswer, No> {
    let place = place::Place::open(cwd, top)?;
    let asks = home.asks;
    let data = || {
        home.data.as_deref().ok_or_else(|| {
            No::new(
                FilesWhy::Failed,
                "There's no place here to keep deleted files.",
            )
        })
    };
    Ok(match ask {
        FilesAsk::Open => FilesAnswer::Opened { root: place.root() },
        FilesAsk::List { folders } => FilesAnswer::Listed {
            folders: list::list(&place, &folders)?,
        },
        FilesAsk::Read {
            path,
            side,
            from,
            version,
            secret,
        } => FilesAnswer::Read {
            part: edit::read(
                &place,
                &edit::Part {
                    path: &path,
                    side,
                    from,
                    version: version.as_deref(),
                    secret,
                    asks,
                },
            )?,
        },
        FilesAsk::Write { path, base, edits } => FilesAnswer::Written {
            facts: edit::write(&place, home.data.as_deref(), &path, base.as_deref(), &edits)?,
        },
        FilesAsk::MakeFolder { path } => {
            change::make_folder(&place, &path)?;
            FilesAnswer::Done
        }
        FilesAsk::Rename { from, to } => {
            change::rename(&place, &from, &to)?;
            FilesAnswer::Done
        }
        FilesAsk::Delete { paths, undo } => {
            change::delete(&place, data()?, &paths, undo)?;
            FilesAnswer::Done
        }
        FilesAsk::Undelete { undo } => {
            change::undelete(&place, data()?, undo)?;
            FilesAnswer::Done
        }
        FilesAsk::Marks { trusted } => marks::marks(&place, trusted.as_deref(), asks)?,
        FilesAsk::Find { query } => FilesAnswer::Matches {
            matches: search::find(&place, &query),
        },
        FilesAsk::StopSearch { search } => {
            search::stop(search);
            FilesAnswer::Done
        }
        // [`here`] answers these, since they wait.
        FilesAsk::Watch { .. } | FilesAsk::Search { .. } => {
            return Err(No::new(FilesWhy::Invalid, "That takes a while."))
        }
    })
}

/// What stands for some bytes: their SHA-256.
fn hash(bytes: &[u8]) -> String {
    let digest = digest(&SHA256, bytes);
    digest.as_ref().iter().fold(
        String::with_capacity(digest.as_ref().len() * 2),
        |mut text, byte| {
            use std::fmt::Write;
            let _ = write!(text, "{byte:02x}");
            text
        },
    )
}
