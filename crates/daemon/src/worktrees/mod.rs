// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Git worktrees on this device, one for an agent that asks for its own,
//! so two agents in one repository don't share a checkout. The session
//! manager says when one is made and when it goes (`session::worktrees`);
//! this does the work, off its loop. A container's agents get theirs from
//! their guest (`guest::worktree`), and both make them the same way.
//!
//! They all go in one folder, `~/.maxhq/worktrees` unless a setting names
//! another, as `<project>/<branch>`. It isn't in the repository, where
//! linters, test runners, file watchers and searches would read every
//! agent's copy of the code as part of the project, and `git status` would
//! list them. It isn't beside the repository either: that may be in
//! Documents or on the Desktop, which macOS guards. It's short, so a deep
//! tree stays within what Windows programs take, and has no space, which
//! `~/Library/Application Support` does.
//!
//! The database keeps a record of each worktree made here, and nothing
//! without one is ever removed. A branch never is. One that's still being
//! made when `maxd` stops goes at the next start.
//!
//! Git runs here outside any sandbox, in a repository whose config an agent
//! can write. `crate::changes` says what runs and what waits for a yes.

mod start;
#[cfg(test)]
mod tests;

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use maxhq_core::fs_ext;
use maxhq_core::git::{find_checkout, main_checkout};
use maxhq_core::ignored_files::{self, Ignored};
use maxhq_os::{fsmode, proc};
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::message::IgnoredFile;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::worktrees::{NewWorktree, ProjectWorktrees};
use maxhq_transfer::beneath::{Dir, FileType};
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use tracing::warn;

use crate::changes::{self, Programs};
use crate::clean_up::{self, hold};
use crate::db::Db;
use crate::guest::worktree::{self as guest, Git};
use crate::hub::Hub;
use crate::session::holders::{Checkout, Unsaved};

use self::start::Start;
pub use self::start::FETCH_WITHIN;

/// How long making or removing one may take. A big repository writes many
/// files.
const GIT_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The most bytes of one ignored file that comes along.
pub(crate) const MAX_COPIED: u64 = 32 * 1024 * 1024;

/// The most characters a project's and a branch's folder name takes.
const MAX_NAME: usize = 50;

/// How many names are tried for one that's free.
const MAX_TRIES: usize = 100;

/// How long a stopped agent's process gets to end before its worktree
/// stays. The holder kills one that doesn't quit sooner than that.
pub const END_WITHIN: Duration = if cfg!(test) {
    Duration::from_millis(300)
} else {
    Duration::from_secs(15)
};

/// How long until a record that couldn't be stored is tried again.
const STORE_AGAIN: Duration = Duration::from_secs(30);

/// What's kept about a worktree made here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    /// The repository's main checkout, or the one it was made from when
    /// the repository has none.
    pub repo: PathBuf,
    /// The folder that stands for its project, as the hub has it.
    pub project: String,
    /// The branch it was on last, as far as MaxHQ knows, for making it
    /// again.
    pub branch: String,
    /// The programs you agreed git may run, by their token.
    pub trusted: Option<String>,
    /// When it was made.
    pub made_at: Timestamp,
    /// The ignored files that came along.
    pub copied: Vec<Copied>,
    /// Set until an agent has it, so one a stopped `maxd` left half made
    /// goes.
    pub making: bool,
    /// What its branch was before an agent's work landed on it, until the
    /// agent has the worktree. One that goes first puts the branch back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landed: Option<LandedBranch>,
    /// Set for one that the work of an agent on another device landed in.
    /// Nothing in it runs by itself here, so the setup command doesn't.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub came: Option<Came>,
}

/// How an agent's work came from another device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Came {
    /// Whether that device asked for the move, so what you trusted of the
    /// project's files here doesn't count for these.
    pub unproven: bool,
}

/// A branch that an agent's work landed on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LandedBranch {
    /// The commit it was on, or none when it wasn't there.
    pub was: Option<String>,
    /// The commit it's on now.
    pub now: String,
}

/// An ignored file that came along.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Copied {
    /// Its path from the worktree's top folder.
    pub path: String,
    /// The SHA-256 of what it held then, in hex, which tells a change to
    /// it, since git doesn't.
    pub digest: String,
}

/// A worktree to make.
pub struct Ask {
    /// The folder the agent would have run in.
    pub folder: PathBuf,
    /// What you asked for.
    pub new: NewWorktree,
    /// The branch when you named none.
    pub branch: String,
    /// The name of the project, for its folder.
    pub project: String,
    /// The folder that holds the worktrees, as the setting has it.
    pub root: String,
    /// What comes along.
    pub kept: ProjectWorktrees,
    /// How long the fetch of the branch it starts from may take, or none
    /// with the setting off.
    pub fetch: Option<Duration>,
    /// The time now.
    pub now: Timestamp,
}

/// A worktree that's made.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tree {
    /// Its top folder.
    pub path: PathBuf,
    /// The folder in it that the one you picked is in the checkout.
    pub cwd: PathBuf,
    /// What's stored about it.
    pub record: Record,
    /// The ignored files that should have come along and couldn't.
    pub missed: Vec<String>,
    /// What the conversation says about where it starts, as sentences, when
    /// that isn't the remote's newest commit.
    pub said: Option<String>,
}

/// What came of making a worktree.
#[derive(Debug, PartialEq, Eq)]
pub enum Made {
    /// It's there, with its record stored as being made.
    Ready(Box<Tree>),
    /// Git would run these programs, so nothing was made.
    NeedsTrust(Programs),
}

/// What came of removing a worktree.
#[derive(Debug, PartialEq, Eq)]
pub enum Removed {
    /// Its folder is gone.
    Gone,
    /// It stays, for this reason, as a sentence.
    Kept(String),
}

/// Makes the worktree `ask` describes. One that couldn't be finished
/// leaves nothing but its branch behind.
pub async fn make(db: &Db, ask: Ask) -> Result<Made, String> {
    let looked = blocking(move || look(ask)).await??;
    let (ask, root, start) = match looked {
        Looked::Fine { ask, root, start } => (*ask, root, start),
        Looked::NeedsTrust(programs) => return Ok(Made::NeedsTrust(programs)),
    };
    let branch = ask.new.branch.clone().unwrap_or(ask.branch);
    guest::check_name("branch", &branch, false)?;
    let (held, project, named) = (ask.root, ask.project, branch.clone());
    let path = blocking(move || free_folder(&held, &project, &named)).await??;
    let mut record = Record {
        repo: main_checkout(&root).unwrap_or_else(|| root.clone()),
        project: String::new(),
        branch: branch.clone(),
        trusted: ask.new.trusted,
        made_at: ask.now,
        copied: Vec::new(),
        making: true,
        landed: None,
        came: None,
    };
    // The record goes in first, so a `maxd` that stops now knows the folder
    // is its own to clear.
    if let Err(err) = db.put_worktree(&path, &record) {
        let _ = std::fs::remove_dir(&path);
        return Err(format!("couldn't note the worktree: {err}"));
    }
    clean_up::start_over(db, &path);
    let git = ours(&root);
    let (base, otherwise) = (start.base.as_deref(), start.otherwise.as_deref());
    let added = guest::add(&git, &path, &branch, base, otherwise);
    if let Err(reason) = within(added).await {
        discard(db, &path, &record).await;
        return Err(reason);
    }
    let missed = bring_along(&root, &path, &ask.kept, &mut record).await;
    let inside = ask.folder.strip_prefix(&root).unwrap_or(Path::new(""));
    let cwd = Some(path.join(inside))
        .filter(|cwd| !inside.as_os_str().is_empty() && cwd.is_dir())
        .unwrap_or_else(|| path.clone());
    Ok(Made::Ready(Box::new(Tree {
        path,
        cwd,
        record,
        missed,
        said: start.said,
    })))
}

/// A worktree that went and is there again.
#[derive(Debug)]
pub struct Again {
    /// MaxHQ's record of it, which one that a CLI made hasn't.
    pub record: Option<Record>,
    /// Whether it came back whole, with what its setup command made and
    /// what an agent changed since.
    pub whole: bool,
    /// The files that couldn't come along to one made again.
    pub missed: Vec<String>,
    /// What to know about how it came back, as a sentence.
    pub said: Option<String>,
}

/// Brings the worktree at `path` that went from `agent` back: whole when it's
/// still held, and else made again on its branch as that stands now.
pub async fn again(
    db: &Db,
    path: &Path,
    kept: &ProjectWorktrees,
    agent: AgentId,
) -> Result<Again, String> {
    let record = record_at(db, path).map(|(_, record)| record);
    let held = hold::held_from(db, path, agent);
    if !went(path) {
        // You brought it back yourself, or another agent's is there.
        if held.is_some() {
            return Err(format!("another worktree is at {} now", path.display()));
        }
        return Ok(Again {
            record,
            whole: true,
            missed: Vec::new(),
            said: None,
        });
    }
    if held.is_none() {
        // A disk that isn't there would get a second one in its place.
        let holds = path.parent().and_then(Path::parent);
        if !holds.is_some_and(Path::is_dir) {
            return Err(format!(
                "the folder that held the agent's worktree isn't there: {}",
                holds.unwrap_or(path).display()
            ));
        }
    }
    let aside = make_room(path)?;
    let also = |said: Option<String>| match (said, aside.clone()) {
        (Some(said), Some(aside)) => Some(format!("{said} {aside}")),
        (said, aside) => said.or(aside),
    };
    if let Some(id) = held {
        let said = hold::put_back(db, &id, path).await?;
        return Ok(Again {
            record,
            whole: true,
            missed: Vec::new(),
            said: also(said),
        });
    }
    let mut record = record.ok_or(
        "MaxHQ doesn't hold the agent's worktree any more, and didn't make it, so it can't make \
         it again",
    )?;
    let repo = record.repo.clone();
    let programs = blocking(move || changes::programs(&repo)).await??;
    if let Some(programs) =
        programs.filter(|programs| record.trusted.as_ref() != Some(&programs.token))
    {
        return Err(format!(
            "git would run programs this repository's settings name, and you haven't agreed to \
             these: {}. Make the worktree yourself with git worktree add {} {}, then send a \
             message",
            programs.settings.join(", "),
            path.display(),
            record.branch
        ));
    }
    record.making = true;
    db.put_worktree(path, &record)
        .map_err(|err| format!("couldn't note the worktree: {err}"))?;
    let repo = record.repo.clone();
    let git = ours(&repo);
    // One whose folder went some other way is still on git's list.
    if matches!(self::there(path), Ok(false)) {
        let args = ["worktree".as_ref(), "remove".as_ref(), path.as_os_str()];
        let _ = git.run(args).await;
    }
    let local = format!("refs/heads/{}", record.branch);
    let there = git
        .run(["rev-parse", "--verify", "--quiet", &local])
        .await
        .is_ok();
    let added = async {
        if !there {
            return Err(format!("the branch {} is gone", record.branch));
        }
        guest::add(&git, path, &record.branch, None, None).await
    };
    if let Err(reason) = within(added).await {
        // Nothing was in the folder, and the record stays for another try.
        clear(db, &record.repo, path).await;
        record.making = false;
        let _ = db.put_worktree(path, &record);
        return Err(reason);
    }
    let missed = bring_along(&repo, path, kept, &mut record).await;
    finished(db, path, &mut record);
    Ok(Again {
        record: Some(record),
        whole: false,
        missed,
        said: also(None),
    })
}

/// Tells the hub which project each worktree made here belongs to, before
/// anything looks one up.
pub fn show(db: &Db, hub: &Hub) {
    match db.worktrees() {
        Ok(rows) => {
            for (path, record) in rows {
                hub.known_worktree(&path, record.project);
            }
        }
        Err(err) => warn!(%err, "couldn't read the worktrees"),
    }
}

/// Notes that an agent has the worktree, so it's no longer one to clear.
pub fn finished(db: &Db, path: &Path, record: &mut Record) {
    record.making = false;
    record.landed = None;
    let Err(err) = db.put_worktree(path, record) else {
        return;
    };
    warn!(%err, path = %path.display(), "couldn't store the worktree");
    // Until it's stored, the next start takes it for one that's half made.
    if let Ok(runtime) = tokio::runtime::Handle::try_current() {
        let (db, path, record) = (db.clone(), path.to_owned(), record.clone());
        runtime.spawn(async move {
            loop {
                tokio::time::sleep(STORE_AGAIN).await;
                match db.worktree(&path) {
                    // Something else has been stored since, or it went.
                    Some(now) if now.making => {}
                    _ => return,
                }
                if db.put_worktree(&path, &record).is_ok() {
                    return;
                }
            }
        });
    }
}

/// Removes a worktree nothing ran in yet, with its record. One that an
/// agent's work landed in takes its branch back too.
pub async fn discard(db: &Db, path: &Path, record: &Record) {
    clear(db, &record.repo, path).await;
    put_back(record).await;
    if let Err(err) = db.remove_worktree(path) {
        warn!(%err, path = %path.display(), "couldn't forget the worktree");
    }
}

/// Clears the worktrees a `maxd` that stopped left half made, and forgets
/// the ones that are gone. `used` says whether an agent has one, whose
/// record stays so it can be made again.
pub async fn clean_up(db: &Db, used: impl Fn(&Path) -> bool) {
    let rows = db.worktrees().unwrap_or_else(|err| {
        warn!(%err, "couldn't read the worktrees");
        Vec::new()
    });
    for (path, mut record) in rows {
        if record.making {
            // An agent that has it was working in it, and only the word that
            // it was made got lost.
            if used(&path) && matches!(there(&path.join(".git")), Ok(true)) {
                finished(db, &path, &mut record);
                continue;
            }
            clear(db, &record.repo, &path).await;
            put_back(&record).await;
            if used(&path) {
                finished(db, &path, &mut record);
                continue;
            }
        }
        // A folder that's there, or whose disk isn't, keeps its record.
        let gone = !path.exists()
            && path
                .parent()
                .is_some_and(|project| project.parent().is_some_and(Path::is_dir));
        if gone
            && !used(&path)
            && let Err(err) = db.remove_worktree(&path)
        {
            warn!(%err, path = %path.display(), "couldn't forget the worktree");
        }
    }
}

/// Moves the worktree at `path` into the holding place ([`hold`]) once the
/// processes in `pids` ended, when everything in it is pushed and nothing in
/// it would be lost. The `agents` come back to it when you write to them, so
/// with any it has to be on a branch it can be made from. The caller made
/// sure that no other agent uses it.
pub async fn remove(
    db: &Db,
    unsaved: Arc<dyn Unsaved>,
    path: &Path,
    pids: &[u32],
    agents: Vec<AgentId>,
) -> Removed {
    let kept = |reason: &str| Removed::Kept(reason.to_owned());
    let Some((at, mut record)) = record_at(db, path) else {
        return kept("MaxHQ didn't make it.");
    };
    let until = Instant::now() + END_WITHIN;
    while pids.iter().any(|pid| proc::alive(*pid)) {
        if Instant::now() >= until {
            return kept("The agent's process is still running there.");
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let there = match there(path) {
        Ok(there) => there,
        Err(err) => return Removed::Kept(format!("MaxHQ couldn't look at its folder: {err}.")),
    };
    if there {
        match branch_of(path).await {
            Ok(Some(branch)) => record.branch = branch,
            Ok(None) if !agents.is_empty() => {
                return kept("No branch is checked out in it, so it couldn't be made again.")
            }
            Ok(None) => {}
            Err(reason) => return Removed::Kept(format!("MaxHQ couldn't tell: {reason}.")),
        }
        match unsaved.unsaved(Checkout::Folder(path.to_owned())).await {
            Some(false) => {}
            Some(true) => return kept("It has changes or commits that aren't pushed."),
            None => return kept("MaxHQ couldn't tell whether everything in it is saved."),
        }
        // The clean-up's own proof, so nothing goes here that it would keep.
        let (tree, of) = (path.to_owned(), record.clone());
        let lost = blocking(move || {
            proposals(&tree).or_else(|| {
                let top = Dir::open(&tree).ok();
                clean_up::lost(&of.repo, &tree, |name| {
                    let one = of.copied.iter().find(|one| one.path == name);
                    (one.zip(top.as_ref()))
                        .is_some_and(|(one, top)| digest_of(top, name) == Some(one.digest.clone()))
                })
            })
        });
        match lost.await {
            Ok(None) => {}
            Ok(Some(reason)) | Err(reason) => return Removed::Kept(reason),
        }
    }
    if there {
        // A terminal or a dev server in it would go on in the held one. What
        // the agent's CLI ran takes a moment to end.
        let until = Instant::now() + END_WITHIN;
        loop {
            let tree = path.to_owned();
            match blocking(move || clean_up::in_use(&tree)).await {
                Ok(None) => break,
                Ok(Some(_)) if Instant::now() < until => {
                    tokio::time::sleep(END_WITHIN / 10).await;
                }
                Ok(Some(reason)) | Err(reason) => return Removed::Kept(reason),
            }
        }
    }
    // Stored before it goes, so whatever stops `maxd` now can't leave the
    // agent to come back on an older branch.
    if let Err(err) = db.put_worktree(&at, &record) {
        return Removed::Kept(format!("MaxHQ couldn't note that it goes: {err}."));
    }
    if there {
        // Whatever the checks missed is held with the rest.
        let ask = hold::Ask {
            repo: &record.repo,
            path,
            bytes: None,
            by_itself: !agents.is_empty(),
            half_made: false,
            agents,
            session: None,
        };
        if let Err(reason) = hold::hold(db, ask).await {
            return Removed::Kept(reason);
        }
    }
    if let Some(project) = path.parent() {
        // It only goes when it's empty.
        let _ = std::fs::remove_dir(project);
    }
    Removed::Gone
}

/// Every setting of git's that could hide a file or a change from
/// `git status`, with the value that hides nothing, from its own list of
/// them (`git help --config`). The rest of that list changes how an answer
/// looks, or what git writes. Ignore rules, in `core.excludesFile` and
/// elsewhere, hide files too. [`crate::clean_up`] lists every file without
/// them, and `git worktree remove` never counts an ignored one.
pub(crate) const HIDE_NOTHING: [(&str, &str); 9] = [
    // `no` leaves new files out.
    ("status.showUntrackedFiles", "normal"),
    // These remember what was there, and can be behind.
    ("core.untrackedCache", "false"),
    ("core.fsmonitor", "false"),
    // Marks each file it writes as one not to look at again.
    ("core.ignoreStat", "false"),
    // `minimal` compares fewer times, and no inode, when it tells whether a
    // file changed.
    ("core.checkStat", "default"),
    ("core.trustctime", "true"),
    // On a disk that tells `A` from `a`, this takes one for the other.
    ("core.ignoreCase", "false"),
    // A submodule's changes.
    ("diff.ignoreSubmodules", "none"),
    // Lets one commit stand for another, also when it asks what's merged.
    ("core.useReplaceRefs", "false"),
];

/// `path` with no links in it and each name as the disk has it, as far as
/// it's there. What's missing at its end is taken as it is.
pub(crate) fn real(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    for top in path.ancestors() {
        if let Ok(found) = fs_ext::canonicalize(top) {
            return rest.iter().rev().fold(found, |at, name| at.join(name));
        }
        rest.extend(top.file_name());
    }
    path.to_owned()
}

/// Whether `folder` is `top` or in it, however either was typed.
pub(crate) fn is_in(folder: &Path, top: &Path) -> bool {
    folder.starts_with(top) || real(folder).starts_with(real(top))
}

/// The record of the worktree at `path` and the path it's kept under, which
/// may have links in it.
pub(crate) fn record_at(db: &Db, path: &Path) -> Option<(PathBuf, Record)> {
    if let Some(record) = db.worktree(path) {
        return Some((path.to_owned(), record));
    }
    let at = real(path);
    let mut rows = db.worktrees().unwrap_or_default().into_iter();
    rows.find(|(path, _)| real(path) == at)
}

/// The branch the worktree at `path` has checked out, or none on a detached
/// HEAD. Git says so, since its own files differ by how it keeps refs.
pub(crate) async fn branch_of(path: &Path) -> Result<Option<String>, String> {
    let head = ["rev-parse", "--symbolic-full-name", "HEAD"];
    let head = within(ours(path).run(head)).await?;
    // It says `HEAD` for one that's detached.
    Ok(head.trim().strip_prefix("refs/heads/").map(str::to_owned))
}

/// Whether the worktree at `path` went. What makes its folder again, as a
/// build that still runs does, leaves no `.git` in it.
pub(crate) fn went(path: &Path) -> bool {
    matches!(there(&path.join(".git")), Ok(false))
}

/// Makes room at `path` for a worktree that comes back, and says where what was
/// in the way is now, as a sentence.
pub(crate) fn make_room(path: &Path) -> Result<Option<String>, String> {
    let aside = put_aside(path)?;
    Ok(aside.map(|aside| {
        format!(
            "Something made the worktree's folder again while it was gone. What was in it is in \
             {} now.",
            aside.display()
        )
    }))
}

/// Puts what's at `path` in the way of a worktree under a name of its own
/// beside it, and gives that. An empty folder just goes.
fn put_aside(path: &Path) -> Result<Option<PathBuf>, String> {
    match std::fs::remove_dir(path) {
        Ok(()) => return Ok(None),
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {}
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let aside = (1..=MAX_TRIES)
        .map(|n| match n {
            1 => path.with_file_name(format!("{name}-left")),
            n => path.with_file_name(format!("{name}-left-{n}")),
        })
        .find(|aside| matches!(there(aside), Ok(false)))
        .ok_or_else(|| format!("something else is at {}", path.display()))?;
    std::fs::rename(path, &aside)
        .map_err(|err| format!("something else is at {}: {err}", path.display()))?;
    Ok(Some(aside))
}

/// Whether something is at `path`. Not being allowed to look isn't a no.
pub(crate) fn there(path: &Path) -> io::Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(err) => match err.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => Ok(false),
            _ => Err(err),
        },
    }
}

/// What looking at the folder came to.
enum Looked {
    /// A worktree can be made from the checkout at `root`, and starts at
    /// `start`.
    Fine {
        ask: Box<Ask>,
        root: PathBuf,
        start: Start,
    },
    NeedsTrust(Programs),
}

/// Checks that a worktree can be made, and what git would run, then says
/// where it starts, which takes a fetch. It blocks.
fn look(mut ask: Ask) -> Result<Looked, String> {
    let checkout = find_checkout(&ask.folder)
        .ok_or("that folder isn't in a git repository, so there's nothing to make a worktree of")?;
    let root = checkout.root;
    ask.root = holder(&ask.root, &root)?.to_string_lossy().into_owned();
    if let Some(programs) = changes::programs(&root)?
        && ask.new.trusted.as_ref() != Some(&programs.token)
    {
        return Ok(Looked::NeedsTrust(programs));
    }
    let start = start::pick(&root, &ask.new, ask.fetch)?;
    Ok(Looked::Fine {
        ask: Box::new(ask),
        root,
        start,
    })
}

/// The folder that holds a repository's worktrees, as the setting `named`
/// has it, which can't be inside the checkout at `root`.
pub(crate) fn holder(named: &str, root: &Path) -> Result<PathBuf, String> {
    let home = maxhq_os::home::home_dir();
    let held = crate::folders::expand(named, home.as_deref())?;
    if held.starts_with(root) || main_checkout(root).is_some_and(|main| held.starts_with(main)) {
        return Err(format!(
            "the folder for worktrees, {}, is inside this repository. Pick another in the \
             device's settings",
            held.display()
        ));
    }
    Ok(held)
}

/// The folders the worktree of `branch` may go in under `root`: one by its
/// name, then the same with a number behind it.
fn folders_for(root: &str, project: &str, branch: &str) -> impl Iterator<Item = PathBuf> {
    let project = Path::new(root).join(folder_name(project));
    let name = folder_name(branch);
    (1..=MAX_TRIES).map(move |n| {
        project.join(if n == 1 {
            name.clone()
        } else {
            format!("{name}-{n}")
        })
    })
}

/// The folder [`free_folder`] would make now.
pub(crate) fn next_folder(root: &str, project: &str, branch: &str) -> Option<PathBuf> {
    folders_for(root, project, branch).find(|path| !path.exists())
}

/// Makes an empty folder for the worktree of `branch` under `root`, with a
/// number behind its name when that's taken. Making it is what claims it,
/// so two starts at once never get the same one.
pub(crate) fn free_folder(root: &str, project: &str, branch: &str) -> Result<PathBuf, String> {
    let held = Path::new(root).join(folder_name(project));
    let failed = |err: io::Error| format!("couldn't make {}: {err}", held.display());
    std::fs::create_dir_all(&held).map_err(failed)?;
    for path in folders_for(root, project, branch) {
        match std::fs::create_dir(&path) {
            Ok(()) => return Ok(path),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(failed(err)),
        }
    }
    Err(format!(
        "{} has too many worktrees called {}",
        held.display(),
        folder_name(branch)
    ))
}

/// `name` as a folder's name that every system takes: letters, digits and
/// `.`, `_` and `-`, with no dot at either end, and none of the names
/// Windows keeps for devices.
fn folder_name(name: &str) -> String {
    let plain: String = name
        .chars()
        .map(|c| match c {
            '.' | '_' | '-' => c,
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        })
        .take(MAX_NAME)
        .collect();
    let plain = plain.trim_matches(['.', '-']);
    if plain.is_empty() || is_device_name(plain) {
        format!("worktree-{plain}").trim_end_matches('-').to_owned()
    } else {
        plain.to_owned()
    }
}

/// Whether Windows keeps `name` for a device, whatever comes after a dot.
pub(crate) fn is_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default();
    let numbered = |of: &str| {
        stem.len() == of.len() + 1
            && stem
                .get(..of.len())
                .is_some_and(|start| start.eq_ignore_ascii_case(of))
            && stem.ends_with(|c: char| c.is_ascii_digit())
    };
    ["con", "prn", "aux", "nul"]
        .iter()
        .any(|device| stem.eq_ignore_ascii_case(device))
        || numbered("com")
        || numbered("lpt")
}

/// Copies the ignored files `kept` wants from the checkout at `from`, and
/// notes them in `record`. Returns the ones that couldn't come.
pub(crate) async fn bring_along(
    from: &Path,
    to: &Path,
    kept: &ProjectWorktrees,
    record: &mut Record,
) -> Vec<String> {
    if kept.copy.is_empty() {
        record.copied.clear();
        return Vec::new();
    }
    let (from, to, kept) = (from.to_owned(), to.to_owned(), kept.clone());
    match blocking(move || copy_ignored(&from, &to, &kept)).await {
        Ok((copied, missed)) => {
            record.copied = copied;
            missed
        }
        Err(err) => {
            warn!(%err, "the copy of the ignored files stopped");
            Vec::new()
        }
    }
}

/// The ignored files of the checkout at `from` that a new worktree gets.
/// This blocks.
pub(crate) fn comes_along(from: &Path, kept: &ProjectWorktrees) -> Vec<String> {
    if kept.copy.is_empty() {
        return Vec::new();
    }
    let found = ignored_that_come(from, kept).files;
    found.into_iter().map(|file| file.path).collect()
}

fn ignored_that_come(from: &Path, kept: &ProjectWorktrees) -> Ignored {
    let mut git = guest::git(None);
    changes::keep_safe(&mut git);
    ignored_files::list_where(git, from, |path| kept.copies(path))
}

/// Copies ignored files into a new worktree, each with its mode. It goes
/// folder by folder from both tops and refuses a link at any part, so a
/// file comes only from the checkout and lands only in the worktree.
fn copy_ignored(from: &Path, to: &Path, kept: &ProjectWorktrees) -> (Vec<Copied>, Vec<String>) {
    let found = ignored_that_come(from, kept);
    let mut copied = Vec::new();
    let mut missed = Vec::new();
    for IgnoredFile { path, .. } in found.files {
        match copy_one(from, to, &path) {
            Ok(Some(digest)) => copied.push(Copied { path, digest }),
            // The branch has a file there itself.
            Ok(None) => {}
            Err(err) => {
                warn!(%err, %path, "couldn't copy an ignored file into a worktree");
                missed.push(path);
            }
        }
    }
    if found.truncated {
        missed.push("…".to_owned());
    }
    (copied, missed)
}

/// Copies the file at `path` and returns what it holds, as a digest, or
/// none when there's one already.
fn copy_one(from: &Path, to: &Path, path: &str) -> io::Result<Option<String>> {
    let mut folders: Vec<String> = path.split('/').map(str::to_owned).collect();
    let name = folders.pop().ok_or(io::ErrorKind::InvalidInput)?;
    let source = Dir::open(from)?
        .dir_by_parts(&folders)?
        .read_regular(&name)?;
    let meta = source.metadata()?;
    let mut bytes = Vec::new();
    source.take(MAX_COPIED + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_COPIED {
        return Err(io::Error::other("it's too big"));
    }
    let mut into = Dir::open(to)?;
    for folder in &folders {
        into.make_dir(folder, 0o755)?;
        into = into.dir(std::slice::from_ref(folder))?;
    }
    if into.kind(&name)?.is_some() {
        return Ok(None);
    }
    let mut file = into.open_file(&name, true)?;
    // Its mode first, so nobody reads a secret before it's kept from them.
    fsmode::set_file_mode(&file, fsmode::mode_of(&meta) & 0o777)?;
    file.write_all(&bytes)?;
    Ok(Some(hex(&bytes)))
}

/// Why skill proposals in the worktree at `path` keep it.
fn proposals(path: &Path) -> Option<String> {
    let names = Dir::open(path)
        .and_then(|top| top.dir(&[".maxhq".to_owned(), "proposals".to_owned()]))
        .and_then(|dir| dir.names());
    (names.is_ok_and(|names| !names.is_empty()))
        .then(|| "It has skill proposals you haven't answered.".to_owned())
}

/// What the file at `path` holds now, as a digest. None when it's gone,
/// and an empty one, which matches nothing, when it can't be read.
fn digest_of(top: &Dir, path: &str) -> Option<String> {
    let mut folders: Vec<String> = path.split('/').map(str::to_owned).collect();
    let name = folders.pop()?;
    let read = || {
        let mut bytes = Vec::new();
        top.dir_by_parts(&folders)?
            .read_regular(&name)?
            .take(MAX_COPIED + 1)
            .read_to_end(&mut bytes)?;
        Ok::<_, io::Error>(hex(&bytes))
    };
    match read() {
        Ok(digest) => Some(digest),
        Err(err) if err.kind() == io::ErrorKind::NotFound => None,
        Err(_) => Some(String::new()),
    }
}

/// Lets the owner change every folder below `dir`, without following a
/// link. One that can't be changed is left, and git says so.
fn open_up(dir: &Dir) {
    let mut left = vec![];
    let mut push = |dir: &Dir| {
        for name in dir.names().unwrap_or_default() {
            if matches!(dir.kind(&name), Ok(Some(FileType::Directory)))
                && let Ok(below) = dir.dir(&[name])
            {
                left.push(below);
            }
        }
        left.pop()
    };
    let mut next = push(dir);
    while let Some(dir) = next {
        let _ = dir.set_own_mode(0o755);
        next = push(&dir);
    }
}

/// Takes the folder of a worktree nothing ran in away. What's in it is held
/// all the same, since all that says so is a record.
async fn clear(db: &Db, repo: &Path, path: &Path) {
    // Git locks one while it makes it.
    let unlock = ["worktree".as_ref(), "unlock".as_ref(), path.as_os_str()];
    let _ = within(ours(repo).run(unlock)).await;
    // An empty folder is what claims a name.
    let _ = std::fs::remove_dir(path);
    let cleared = if matches!(there(path), Ok(false)) {
        // Only git's note of it is left, if that.
        let args = ["worktree".as_ref(), "remove".as_ref(), path.as_os_str()];
        let _ = within(ours(repo).run(args)).await;
        Ok(())
    } else {
        let ask = hold::Ask {
            repo,
            path,
            bytes: None,
            by_itself: true,
            half_made: true,
            agents: Vec::new(),
            session: None,
        };
        hold::hold(db, ask).await.map(|_| ())
    };
    if let Err(reason) = cleared {
        warn!(reason, path = %path.display(), "a half-made worktree stays");
    }
}

/// Puts the branch an agent's work landed on back to where it was, unless
/// it has moved on since.
async fn put_back(record: &Record) {
    let Some(landed) = &record.landed else {
        return;
    };
    let branch = format!("refs/heads/{}", record.branch);
    let mut args = vec!["update-ref", "--no-deref"];
    match &landed.was {
        Some(was) => args.extend([branch.as_str(), was, &landed.now]),
        None => args.extend(["-d", &branch, &landed.now]),
    }
    let put = match hold::hooked(&[&record.repo]).await {
        Ok(()) => within(ours(&record.repo).run(args)).await,
        Err(reason) => Err(reason),
    };
    if let Err(err) = put {
        warn!(%err, branch = record.branch, "couldn't put a branch back");
    }
}

/// Removes a folder and what's in it, if it's there. Only for what's in the
/// holding place and past its days.
pub(crate) fn remove_tree(path: &Path) -> io::Result<()> {
    if let Ok(top) = Dir::open(path) {
        open_up(&top);
    }
    match maxhq_transfer::remove_tree(path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

/// Git on this device, in the checkout at `repo`.
pub(crate) fn ours(repo: &Path) -> Git<'_> {
    Git {
        repo,
        user: None,
        ours: true,
    }
}

/// What `work` gives, or an error once it took too long.
pub(crate) async fn within<T>(work: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    tokio::time::timeout(GIT_TIMEOUT, work)
        .await
        .unwrap_or_else(|_| Err("git took too long".to_owned()))
}

/// Runs `work` where blocking is fine.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|err| format!("the work stopped: {err}"))
}

fn hex(bytes: &[u8]) -> String {
    digest(&SHA256, bytes)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
