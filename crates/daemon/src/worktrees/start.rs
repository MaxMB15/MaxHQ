// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where the branch of a new worktree starts. Without a look at the remote
//! an agent starts on whatever was fetched last, which may be a week old,
//! so [`pick`] has the one branch it starts from fetched first.
//!
//! The rule, for each case:
//!
//! - **The worktree's branch is here already.** It's checked out as it is,
//!   and nothing is fetched. One only the remote has is fetched and followed.
//! - **You picked a commit, a tag, or a branch the remote doesn't have, or
//!   there's no remote.** It starts there, and nothing is fetched.
//! - **You picked the remote's branch by its own name**, such as
//!   `origin/main`. It's fetched, and the worktree starts from it.
//! - **Anything else is a branch that's here and on the remote**, or the
//!   one MaxHQ picks when you picked none. The remote's is fetched. When
//!   the one here has nothing the remote lacks, so it's the same or behind,
//!   the worktree starts from the remote's newest commit. When it has
//!   commits that aren't pushed, so it's ahead or both moved on, the
//!   worktree starts from the one here: work that's only on this device is
//!   never left out without a word.
//! - **The fetch is off, fails or takes too long.** The same holds with what
//!   was fetched last.
//!
//! The branches here never move. What you may not expect, such as a start
//! from an older commit, comes back as a sentence for the conversation.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use maxhq_core::git::main_checkout;
use maxhq_protocol::worktrees::NewWorktree;

use crate::changes::{self, git::Git, READ_WITHIN};

/// How long the fetch before a worktree may take. An agent waits for it,
/// and a remote that's there answers for one branch well within it.
pub const FETCH_WITHIN: Duration = Duration::from_secs(8);

/// The remote that a new worktree's own branch is looked for on, as
/// `guest::add` does.
const ORIGIN: &str = "origin";

/// Where a new worktree starts.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Start {
    /// What its branch is made from, in place of what you picked. None when
    /// you picked nothing.
    pub(super) base: Option<String>,
    /// What it's made from when you picked nothing.
    pub(super) otherwise: Option<String>,
    /// What the conversation says about it, as sentences.
    pub(super) said: Option<String>,
}

/// A remote's branch.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Theirs {
    remote: String,
    branch: String,
}

impl Theirs {
    /// Its name, such as `origin/main`.
    fn name(&self) -> String {
        format!("{}/{}", self.remote, self.branch)
    }

    /// What's here of it, from the last fetch.
    fn fetched(&self) -> String {
        format!("refs/remotes/{}/{}", self.remote, self.branch)
    }
}

/// What a worktree is asked to start from.
#[derive(Debug, PartialEq, Eq)]
enum Base {
    /// A commit, a tag or a branch only this device has.
    Fixed(String),
    /// A remote's branch, with the branch here that may have more, unless
    /// you asked for the remote's by name.
    Followed {
        theirs: Theirs,
        ours: Option<String>,
    },
}

/// Where the worktree `new` asks for starts in the checkout at `root`, after
/// a fetch of at most `fetch`, or none with the setting off. This blocks.
pub(super) fn pick(
    root: &Path,
    new: &NewWorktree,
    fetch: Option<Duration>,
) -> Result<Start, String> {
    let git = Git::new(root, None, Instant::now() + READ_WITHIN);
    let look = Look { root, fetch };
    if let Some(branch) = &new.branch {
        if git.commit(&here(branch))?.is_some() {
            return Ok(Start::default());
        }
        let theirs = Theirs {
            remote: ORIGIN.to_owned(),
            branch: branch.clone(),
        };
        if new.base.is_none() && git.commit(&theirs.fetched())?.is_some() {
            let said = look
                .newest(&theirs)
                .err()
                .map(|why| not_fetched(&theirs, &why));
            return Ok(Start {
                said,
                ..Start::default()
            });
        }
    }
    let base = match &new.base {
        Some(picked) => picked_base(&git, picked)?,
        None => default_base(&git, root)?,
    };
    let (from, said) = match base {
        Base::Fixed(from) => (from, None),
        Base::Followed { theirs, ours } => look.follow(&theirs, ours.as_deref())?,
    };
    let (base, otherwise) = match new.base {
        Some(_) => (Some(from), None),
        None => (None, Some(from)),
    };
    Ok(Start {
        base,
        otherwise,
        said,
    })
}

/// The branch `name` on this device.
fn here(name: &str) -> String {
    format!("refs/heads/{name}")
}

/// What a worktree starts from when you picked nothing: the branch the
/// checkout left last, as the Changes view compares with it.
fn default_base(git: &Git<'_>, root: &Path) -> Result<Base, String> {
    let name = changes::starts_from(root)?;
    let base = picked_base(git, &name)?;
    Ok(match base {
        // It names the remote's branch, and nobody asked for that one over
        // the one here.
        Base::Followed { theirs, ours: None } => {
            let ours = git.commit(&here(&theirs.branch))?.is_some();
            Base::Followed {
                ours: ours.then(|| theirs.branch.clone()),
                theirs,
            }
        }
        base => base,
    })
}

/// What `name` stands for, in the order git looks: a tag, a branch here, a
/// remote's branch, then a commit.
fn picked_base(git: &Git<'_>, name: &str) -> Result<Base, String> {
    let fixed = || Base::Fixed(name.to_owned());
    // One counted back from something isn't its newest commit.
    if name.contains(['~', '^']) || git.commit(&format!("refs/tags/{name}"))?.is_some() {
        return Ok(fixed());
    }
    let remotes = git.remotes()?;
    if git.commit(&here(name))?.is_some() {
        let theirs = (git.remote_of(name, &remotes)?).map(|remote| Theirs {
            remote,
            branch: name.to_owned(),
        });
        return Ok(match theirs {
            Some(theirs) if git.commit(&theirs.fetched())?.is_some() => Base::Followed {
                theirs,
                ours: Some(name.to_owned()),
            },
            _ => Base::Fixed(here(name)),
        });
    }
    // The longest one, since a remote's name can hold a slash too.
    let theirs = (remotes.iter())
        .filter_map(|remote| {
            let branch = name.strip_prefix(remote.as_str())?.strip_prefix('/')?;
            (!branch.is_empty()).then(|| Theirs {
                remote: remote.clone(),
                branch: branch.to_owned(),
            })
        })
        .max_by_key(|theirs| theirs.remote.len());
    Ok(match theirs {
        Some(theirs) => Base::Followed { theirs, ours: None },
        None => fixed(),
    })
}

/// Follows a remote's branch from one checkout.
struct Look<'a> {
    root: &'a Path,
    fetch: Option<Duration>,
}

impl Look<'_> {
    /// Where to start for a branch that's on a remote, and what to say.
    fn follow(
        &self,
        theirs: &Theirs,
        ours: Option<&str>,
    ) -> Result<(String, Option<String>), String> {
        let fetched = self.newest(theirs);
        let git = Git::new(self.root, None, Instant::now() + READ_WITHIN);
        let apart = match ours {
            Some(ours) => git.apart(&here(ours), &theirs.fetched())?,
            None => None,
        };
        let missed = fetched.err();
        if git.commit(&theirs.fetched())?.is_none() {
            let name = theirs.name();
            return Err(match missed {
                Some(why) => format!("{name} isn't here yet, and {}", no_fetch(theirs, &why)),
                None => format!("{name} isn't here yet, so fetch it first"),
            });
        }
        Ok(match (ours, apart) {
            (Some(ours), Some((ahead, behind))) if ahead > 0 => {
                let mut said = vec![unpushed(ours, theirs, ahead, behind)];
                said.extend(missed.map(|why| no_fetch(theirs, &why)));
                (here(ours), Some(said.join(" ")))
            }
            _ => (
                theirs.fetched(),
                missed.map(|why| not_fetched(theirs, &why)),
            ),
        })
    }

    /// Has the newest commit of `theirs` here, unless the setting is off,
    /// or says why it couldn't.
    fn newest(&self, theirs: &Theirs) -> Result<(), String> {
        let Some(within) = self.fetch else {
            return Ok(());
        };
        let repo = main_checkout(self.root).unwrap_or_else(|| self.root.to_owned());
        shared((repo, theirs.fetched()), || {
            Git::new(self.root, None, Instant::now() + within).fetch(&theirs.remote, &theirs.branch)
        })
    }
}

/// A start from the branch here, since it has work the remote lacks.
fn unpushed(ours: &str, theirs: &Theirs, ahead: u32, behind: u32) -> String {
    let count = |n: u32| match n {
        1 => "1 commit".to_owned(),
        n => format!("{n} commits"),
    };
    let theirs = theirs.name();
    let start = format!(
        "This worktree starts from {ours} on this device, which has {} that {theirs} doesn't.",
        count(ahead)
    );
    match behind {
        0 => start,
        behind => format!("{start} {theirs} has {} it goes without.", count(behind)),
    }
}

/// A start from what was fetched last.
fn not_fetched(theirs: &Theirs, why: &str) -> String {
    format!(
        "This worktree starts from {} as it was last fetched here. {}",
        theirs.name(),
        no_fetch(theirs, why)
    )
}

fn no_fetch(theirs: &Theirs, why: &str) -> String {
    let why = why.trim_end_matches('.');
    format!("MaxHQ couldn't fetch {}: {why}.", theirs.name())
}

/// Which branch a fetch is for: the repository's main checkout and the
/// branch as it's kept here.
type For = (PathBuf, String);

/// The last fetch of one branch, with when it ended.
type Last = Arc<Mutex<Option<(Instant, Result<(), String>)>>>;

/// The fetches that run.
static FETCHES: LazyLock<Mutex<HashMap<For, Last>>> = LazyLock::new(Mutex::default);

/// What `fetch` gives, or what the one that ran for the same branch gave
/// when this waited for it: agents started together share one.
fn shared(what: For, fetch: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let asked = Instant::now();
    let last = {
        let mut fetches = lock(&FETCHES);
        // One nobody holds has ended, and the next start wants its own.
        fetches.retain(|_, last| Arc::strong_count(last) > 1);
        fetches.entry(what).or_default().clone()
    };
    let mut last = lock(&last);
    if let Some((ended, result)) = &*last
        && *ended >= asked
    {
        return result.clone();
    }
    let result = fetch();
    *last = Some((Instant::now(), result.clone()));
    result
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Barrier;

    use super::*;

    fn what(name: &str) -> For {
        (PathBuf::from(name), "refs/remotes/origin/main".into())
    }

    #[test]
    fn starts_at_the_same_time_share_one_fetch_and_a_later_one_has_its_own() {
        let ran = AtomicUsize::new(0);
        let at_once = 4;
        let ready = Barrier::new(at_once);
        std::thread::scope(|scope| {
            for _ in 0..at_once {
                scope.spawn(|| {
                    ready.wait();
                    let result = shared(what("together"), || {
                        ran.fetch_add(1, Ordering::SeqCst);
                        // The others ask while this one runs.
                        std::thread::sleep(Duration::from_millis(300));
                        Err("offline".into())
                    });
                    assert_eq!(result, Err("offline".into()));
                });
            }
        });
        assert_eq!(ran.load(Ordering::SeqCst), 1);
        let later = shared(what("together"), || {
            ran.fetch_add(1, Ordering::SeqCst);
            Ok(())
        });
        assert_eq!(later, Ok(()));
        assert_eq!(ran.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn the_words_count_what_each_side_has() {
        let theirs = Theirs {
            remote: "origin".into(),
            branch: "main".into(),
        };
        assert_eq!(
            unpushed("main", &theirs, 1, 0),
            "This worktree starts from main on this device, which has 1 commit that origin/main \
             doesn't."
        );
        assert_eq!(
            unpushed("main", &theirs, 2, 5),
            "This worktree starts from main on this device, which has 2 commits that origin/main \
             doesn't. origin/main has 5 commits it goes without."
        );
        assert_eq!(
            not_fetched(&theirs, "git took too long"),
            "This worktree starts from origin/main as it was last fetched here. MaxHQ couldn't \
             fetch origin/main: git took too long."
        );
    }
}
