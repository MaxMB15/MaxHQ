// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Looks at the worktrees of a repository and says where each stands. It
//! only reads, and runs none of the programs a repository's config names.
//! Whatever it can't tell counts against a worktree being finished, so a
//! git that fails or a file that can't be read never makes one go.
//!
//! [`look`] is the one place that decides whether anything in a worktree
//! would be lost. The list is made with it, and it's asked again right before
//! a removal. Its answer is what it couldn't prove: no reason means that every
//! file is git's or made again or in the main checkout too, that every commit
//! is on a branch, and that nothing uses it.

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use maxhq_core::fs_ext;
use maxhq_core::git::shared_dir;
use maxhq_core::names;
use maxhq_os::proc;
use maxhq_protocol::clean_up::{
    CleanUpLanded, CleanUpReason, CleanUpSettings, CleanUpStanding, CleanUpWorktree, MergedBranch,
    MAX_CLEAN_UP_NAMES, MAX_CLEAN_UP_PICKS,
};
use maxhq_protocol::model::Vendor;
use maxhq_protocol::pulls::PullState;
use maxhq_protocol::time::Timestamp;

use super::around::{plain, unmerged, Around};
use super::hold;
use super::leftovers::{later, with_slashes, Leftovers, Loose};
use super::maker::{Made, Makers};
use crate::changes::git::{Git, Scratch};
use crate::changes::programs_of;
use crate::checkout::{Checkout, NotOpen};
use crate::worktrees::{there, HIDE_NOTHING};

/// How long looking at one worktree may take.
const WITHIN: Duration = Duration::from_secs(120);

/// The most files a branch may have changed for its versions of them to be
/// looked for in the main branch's history.
const MAX_LANDED_FILES: usize = 300;

const DAY: u64 = 24 * 60 * 60 * 1_000;

/// A worktree as git lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Listed {
    /// Its folder, with no links in the path.
    pub(super) path: PathBuf,
    /// The repository's main folder, or a bare one's own.
    pub(super) repo: PathBuf,
    /// Whether the repository has no main checkout.
    pub(super) bare: bool,
    /// Why it's locked, when it is.
    pub(super) locked: Option<String>,
}

/// What you or an agent said about worktrees, and when they count as
/// finished.
#[derive(Clone, Debug, Default)]
pub(super) struct Said {
    /// The worktrees and repositories to leave alone.
    pub(super) kept: HashSet<PathBuf>,
    /// The worktrees agents said they're done with.
    pub(super) done: HashSet<PathBuf>,
    /// The worktrees MaxHQ made and has the record of, to make them again.
    pub(super) ours: HashSet<PathBuf>,
    /// The worktrees whose agent was deleted without them.
    pub(super) left: HashSet<PathBuf>,
    /// When a look last found something at work in a worktree. A program that
    /// runs leaves no trace in the files it reads.
    pub(super) used: HashMap<PathBuf, Timestamp>,
    pub(super) settings: CleanUpSettings,
}

/// One worktree with what a clean-up needs besides what a client sees.
#[derive(Clone, Debug)]
pub(super) struct Found {
    pub(super) row: CleanUpWorktree,
    /// The parts a build made.
    pub(super) builds: Vec<PathBuf>,
    /// The files git doesn't have and nothing makes again.
    pub(super) loose: Vec<Loose>,
    /// Whether MaxHQ made it.
    pub(super) ours: bool,
    /// Whether it counts as used at this look: a process or an agent was
    /// found at work in it, or none of its times can be right.
    pub(super) used: bool,
    /// The sub-agent Claude Code made it for, by its own record.
    pub(super) made: Option<Made>,
    /// Whether the lock on it can come off, since who took it is gone.
    pub(super) lock_left: bool,
}

/// A repository to look at.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Repo {
    /// A checkout of it, to run git in.
    pub(super) at: PathBuf,
    /// Its main folder, or a bare one's own.
    pub(super) folder: PathBuf,
    pub(super) bare: bool,
}

/// The worktrees of `repo` whose folders are there, without its main
/// checkout. This blocks, as all of this does.
pub(super) fn listed(repo: &Repo) -> Result<Vec<Listed>, String> {
    let git = Git::new(&repo.at, None, Instant::now() + WITHIN);
    let printed = git.surely(["worktree", "list", "--porcelain", "-z"])?;
    let mut found: Vec<Listed> = Vec::new();
    for line in printed.split(|&byte| byte == 0) {
        let Ok(line) = std::str::from_utf8(line) else {
            return Err("the path of one of its worktrees can't be read".to_owned());
        };
        if let Some(path) = line.strip_prefix("worktree ") {
            found.push(Listed {
                path: PathBuf::from(path),
                repo: repo.folder.clone(),
                bare: repo.bare,
                locked: None,
            });
        } else if let (Some(reason), Some(last)) = (line.strip_prefix("locked"), found.last_mut()) {
            last.locked = Some(reason.trim().to_owned());
        }
    }
    // The main checkout comes first.
    let rest = found.into_iter().skip(1);
    Ok(rest
        .filter(|one| one.path.is_dir())
        .map(|one| Listed {
            path: plain(one.path),
            ..one
        })
        .collect())
}

/// The oldest git that lists worktrees as they're read here.
const NEEDS: (u32, u32) = (2, 36);

/// That git is too old to list worktrees, as a sentence, when it is.
pub(super) fn too_old(repo: &Repo) -> Option<String> {
    let git = Git::new(&repo.at, None, Instant::now() + WITHIN);
    let (major, minor) = git.version().ok()??;
    let (least, and) = NEEDS;
    ((major, minor) < NEEDS).then(|| {
        format!(
            "Your git is {major}.{minor}. MaxHQ needs {least}.{and} or newer to look at worktrees."
        )
    })
}

/// Looks at one worktree.
pub(super) fn look(one: &Listed, around: &Around, said: &Said, now: Timestamp) -> Found {
    let mut look = Look::new(one, around, said, now);
    if let Err(reason) = look.all(around, said, now) {
        look.reason(CleanUpReason::Unknown { reason });
    }
    let mut found = look.found;
    let row = &mut found.row;
    // What matters most comes first.
    row.reasons
        .sort_by_key(|reason| std::cmp::Reverse(weight(reason)));
    row.standing = standing(row.landed.as_ref(), &row.reasons);
    let idle = Duration::from_millis(now.0.saturating_sub(row.changed_at.0));
    row.clear_builds = row.standing != CleanUpStanding::InUse
        && !row.kept
        && !found.builds.is_empty()
        && idle >= days(said.settings.build_days);
    if !row.clear_builds {
        row.builds.clear();
    }
    found
}

fn days(days: u16) -> Duration {
    Duration::from_millis(u64::from(days) * DAY)
}

/// Where a worktree stands with `reason` alone.
fn weight(reason: &CleanUpReason) -> CleanUpStanding {
    use CleanUpReason as Reason;
    use CleanUpStanding as Standing;
    match reason {
        Reason::Process { .. }
        | Reason::Agent { .. }
        // Not knowing is no reason to think that nothing does.
        | Reason::Unchecked { .. }
        | Reason::Locked { .. }
        | Reason::Recent => Standing::InUse,
        Reason::Changed { .. }
        | Reason::Hidden { .. }
        | Reason::UnderWay
        | Reason::NotMerged { .. }
        | Reason::NoBranch { .. }
        | Reason::Holds { .. }
        | Reason::Unknown { .. } => Standing::LookFirst,
        Reason::IgnoredFiles { .. }
        | Reason::PullOpen { .. }
        | Reason::PullClosed { .. }
        | Reason::Stashed
        | Reason::LockLeft { .. }
        | Reason::NoRemote
        | Reason::NotOurs
        | Reason::AgentDeleted
        | Reason::SessionLately
        | Reason::Settled { .. } => Standing::Suggested,
    }
}

/// Where a worktree stands with all its reasons: the one that holds it back
/// the most decides. Only commits that are in the remote's own main branch
/// are certain.
fn standing(landed: Option<&CleanUpLanded>, reasons: &[CleanUpReason]) -> CleanUpStanding {
    let landed = match landed {
        Some(CleanUpLanded::Merged { .. } | CleanUpLanded::Nothing { .. }) => {
            CleanUpStanding::Certain
        }
        Some(CleanUpLanded::Same { .. } | CleanUpLanded::Pull { .. }) => CleanUpStanding::Suggested,
        // Its commits are safe, but the work isn't merged, so it's not
        // finished.
        Some(CleanUpLanded::Carried { .. }) | None => CleanUpStanding::LookFirst,
    };
    reasons
        .iter()
        .map(weight)
        .fold(landed, CleanUpStanding::max)
}

/// A look at one worktree as it goes.
struct Look<'a> {
    one: &'a Listed,
    found: Found,
}

impl<'a> Look<'a> {
    fn new(one: &'a Listed, around: &Around, said: &Said, now: Timestamp) -> Self {
        let uses = around.uses(&one.path);
        // Not knowing keeps it for now, and says nothing for later.
        let known = |reason: &CleanUpReason| !matches!(reason, CleanUpReason::Unchecked { .. });
        let used = uses.iter().any(known);
        Self {
            one,
            found: Found {
                row: CleanUpWorktree {
                    path: one.path.display().to_string(),
                    repo: one.repo.display().to_string(),
                    branch: None,
                    commit: String::new(),
                    standing: CleanUpStanding::LookFirst,
                    landed: None,
                    reasons: uses,
                    changed_at: now,
                    bytes: None,
                    build_bytes: None,
                    title: None,
                    clear_builds: false,
                    builds: Vec::new(),
                    said_done: said.done.contains(&one.path),
                    kept: said.kept.contains(&one.path) || said.kept.contains(&one.repo),
                },
                builds: Vec::new(),
                loose: Vec::new(),
                ours: said.ours.contains(&one.path),
                used,
                made: None,
                lock_left: false,
            },
        }
    }

    fn reason(&mut self, reason: CleanUpReason) {
        self.found.row.reasons.push(reason);
    }

    /// Fills in the row, or says why it couldn't.
    fn all(&mut self, around: &Around, said: &Said, now: Timestamp) -> Result<(), String> {
        self.lock();
        let (git, checkout) = self.open()?;
        let branch = git.branch()?;
        let commit = git.commit("HEAD")?.ok_or("it has no commits yet")?;
        self.found.row.branch.clone_from(&branch);
        self.found.row.commit.clone_from(&commit);
        self.changed(&git, said, now)?;
        let reasons = &self.found.row.reasons;
        if (reasons.iter()).any(|reason| weight(reason) == CleanUpStanding::InUse) {
            // What's in use stays whatever else there is to say.
            return Ok(());
        }
        let left = self.own(&git, &checkout, branch.as_deref())?;
        // A build, a test or a program changes files that git doesn't have.
        if let Some(newest) = left.newest.map(stamp)
            && newest > self.found.row.changed_at
        {
            self.last_used(newest, said, now);
        }
        self.landed(&git, around, branch.as_deref(), &commit)?;
        self.found.row.builds = left.folders;
        self.found.builds = left.builds;
        self.found.loose = left.loose;
        let made = match self.found.ours {
            true => None,
            false => around.makers.of(&self.one.repo, &self.one.path),
        };
        // Nothing is heard of a session you deleted, so it couldn't get its
        // worktree back by itself.
        let deleted = made.as_ref().is_some_and(|made| {
            let session = names::agent(Vendor::Claude, &made.session);
            around.deleted.contains(&session)
        });
        if deleted || said.left.contains(&self.one.path) {
            self.reason(CleanUpReason::AgentDeleted);
        }
        if !self.found.ours {
            let idle = |made: &Made| {
                let since = now.0.saturating_sub(made.last.0);
                Duration::from_millis(since) >= days(said.settings.after_days)
                    && !around.at_work.contains(&made.session)
            };
            match &made {
                None => self.reason(CleanUpReason::NotOurs),
                // A session of your own was in it too.
                Some(_) if around.others_in(&self.one.path) => {
                    self.reason(CleanUpReason::NotOurs);
                }
                // It may still give its sub-agent more to do.
                Some(made) if !idle(made) => self.reason(CleanUpReason::SessionLately),
                Some(_) => {}
            }
            self.found.row.title = made.as_ref().and_then(|made| made.title.clone());
            self.found.made = made;
            let settled = around.settled_in(&self.one.path);
            self.found.row.reasons.extend(settled);
        }
        Ok(())
    }

    /// Git and the checkout in its folder, once that's known to be this
    /// worktree and git to run nothing and hide nothing there.
    fn open(&self) -> Result<(Git<'static>, Checkout), String> {
        let path = &self.one.path;
        // A process is matched by the folder's real path.
        if fs_ext::canonicalize(path).ok().as_ref() != Some(path) {
            return Err("its folder can't be read".to_owned());
        }
        if self.one.bare {
            // It has nothing to compare with.
            return Err("its repository is a bare one".to_owned());
        }
        let until = Instant::now() + WITHIN;
        let git = Git::new(path, None, until);
        // The settings come first, since every later call goes by them. A
        // filter is one more thing git runs.
        let known =
            runs_nothing(&git)?.ok_or("git would run programs its repository's settings name")?;
        rewrites(&git)?;
        let git = (HIDE_NOTHING.iter()).fold(git.without_filters()?, |git, (name, value)| {
            git.with(name, value)
        });
        let checkout =
            Checkout::open(path, |settings| settings == known, until).map_err(|err| match err {
                NotOpen::NoCheckout => "it isn't a checkout any more".to_owned(),
                NotOpen::NeedsYes(_) => {
                    "its repository's git settings wait for your yes".to_owned()
                }
                NotOpen::Failed(reason) => reason,
            })?;
        // A folder where another repository was put isn't this worktree.
        let same = shared_dir(&self.one.repo)
            .is_some_and(|shared| shared == plain(checkout.repository().to_owned()));
        if checkout.root() != path.as_path() || !same {
            return Err("another repository is in its folder now".to_owned());
        }
        Ok((git, checkout))
    }

    /// What only this worktree has, whether or not its work is finished, and
    /// what git doesn't have in it.
    fn own(
        &mut self,
        git: &Git<'_>,
        checkout: &Checkout,
        branch: Option<&str>,
    ) -> Result<Leftovers, String> {
        // Refs of its own, as a bisect has, go with it.
        let own = [
            "for-each-ref",
            "refs/bisect",
            "refs/worktree",
            "refs/rewritten",
        ];
        if checkout.under_way()?.is_some() || !git.surely(own)?.is_empty() {
            self.reason(CleanUpReason::UnderWay);
        }
        if there(&checkout.repository().join("info/grafts")).unwrap_or(true) {
            return Err("its repository has commits that stand in for others".to_owned());
        }
        self.files(git)?;
        self.inside(git)?;
        let commits = left_behind(git, branch)?;
        if commits > 0 {
            self.reason(CleanUpReason::NoBranch { commits });
        }
        let left = Leftovers::read(git, &self.one.path, &self.one.repo)?;
        self.found.row.reasons.extend(left.reasons());
        Ok(left)
    }

    /// Whether a lock holds it. A CLI locks a worktree with its own process
    /// ID while an agent works there, so one whose process is gone was left
    /// behind. Any other lock is someone's word to leave it alone.
    fn lock(&mut self) {
        let Some(reason) = self.one.locked.clone() else {
            return;
        };
        if locked_by(&reason).is_some_and(|pid| !proc::alive(pid)) {
            self.found.lock_left = true;
            self.reason(CleanUpReason::LockLeft { reason });
        } else {
            self.reason(CleanUpReason::Locked { reason });
        }
    }

    /// When it last changed: when git last wrote what it keeps about it, or
    /// something came or went at its top. Or when a look found something at
    /// work in it.
    fn changed(&mut self, git: &Git<'_>, said: &Said, now: Timestamp) -> Result<(), String> {
        if self.found.used {
            // That says it already.
            return Ok(());
        }
        let places = git.own_paths(&["HEAD", "index", "logs/HEAD", "ORIG_HEAD"])?;
        let failed = |err: io::Error| format!("MaxHQ couldn't tell when it last changed: {err}");
        // A time that's still to come says nothing: the clock was ahead then.
        let when = |last: Option<SystemTime>, place: &Path| {
            let written = place.symlink_metadata().and_then(|meta| meta.modified());
            Ok::<_, String>(later(last, written.map_err(failed)?))
        };
        // Its folder and HEAD are always there. The others come in time.
        let (head, others) = places
            .split_first()
            .ok_or("git didn't say where it keeps what it knows")?;
        let mut last = when(when(None, &self.one.path)?, head)?;
        for place in others {
            if there(place).map_err(failed)? {
                last = when(last, place)?;
            }
        }
        if let Some(own) = head.parent() {
            // A merge or the like that's under way shows by files in here.
            std::fs::read_dir(own).map_err(failed)?;
            // Git may keep its refs and their logs in tables instead.
            let tables = own.join("reftable/tables.list");
            if there(&tables).map_err(failed)? {
                last = when(last, &tables)?;
            }
        }
        let used = said.used.get(&self.one.path).copied();
        let last = last.map(stamp).max(used);
        // With every time still to come, its days count from the first look.
        self.found.used = last.is_none();
        self.last_used(last.unwrap_or(now), said, now);
        Ok(())
    }

    /// Notes when it was last used, and that it's too soon when it is.
    fn last_used(&mut self, last: Timestamp, said: &Said, now: Timestamp) {
        self.found.row.changed_at = last;
        let idle = Duration::from_millis(now.0.saturating_sub(last.0));
        if idle < days(said.settings.after_days) {
            self.reason(CleanUpReason::Recent);
        }
    }

    /// Its files that aren't committed, and those git was told not to look
    /// at, which would go unseen.
    fn files(&mut self, git: &Git<'_>) -> Result<(), String> {
        let status = [
            "status",
            "--porcelain",
            "-z",
            "--no-renames",
            "--untracked-files=normal",
            "--ignore-submodules=dirty",
        ];
        let printed = git.surely(status)?;
        let changed = printed
            .split(|&byte| byte == 0)
            .filter(|one| !one.is_empty());
        let files = u32::try_from(changed.count()).unwrap_or(u32::MAX);
        if files > 0 {
            self.reason(CleanUpReason::Changed { files });
        }
        Ok(())
    }

    /// The checkouts inside it, and the files git doesn't look at.
    fn inside(&mut self, git: &Git<'_>) -> Result<(), String> {
        let path = &self.one.path;
        let failed = |err: io::Error| format!("a file in it couldn't be looked at: {err}");
        let mut names: Vec<String> = Vec::new();
        let mut hidden = 0u32;
        let mut folders: HashSet<PathBuf> = HashSet::new();
        // `H 100644 <hash> 0<tab><path>`: a small letter for a file that's
        // assumed unchanged, an S for one that's skipped, and mode 160000
        // for a submodule.
        let printed = git.surely(["ls-files", "-v", "--stage", "-z"])?;
        for entry in printed
            .split(|&byte| byte == 0)
            .filter(|entry| !entry.is_empty())
        {
            let tab = entry.iter().position(|&byte| byte == b'\t');
            let Some((about, name)) = tab.map(|at| (&entry[..at], &entry[at + 1..])) else {
                return Err("git listed its files in a way MaxHQ can't read".to_owned());
            };
            let name = std::str::from_utf8(name)
                .map_err(|_| "the name of a file in it can't be read".to_owned())?;
            let place = path.join(name);
            let skips = (about.first()).is_some_and(|tag| tag.is_ascii_lowercase() || *tag == b'S');
            if skips && there(&place).map_err(failed)? {
                hidden += 1;
            }
            if about.get(2..8) == Some(&b"160000"[..]) {
                // Git says nothing of what's in a submodule's folder, and one
                // that was never set up is empty.
                let empty = match std::fs::read_dir(&place) {
                    Ok(mut inside) => inside.next().is_none(),
                    Err(_) => !there(&place).map_err(failed)?,
                };
                if !empty {
                    names.push(format!("{name}/"));
                }
            }
            let above = Path::new(name).ancestors().skip(1);
            for folder in above.take_while(|one| !one.as_os_str().is_empty()) {
                if !folders.insert(folder.to_owned()) {
                    break;
                }
            }
        }
        // Git never names a repository inside a folder whose files it has.
        for folder in &folders {
            if there(&path.join(folder).join(".git")).map_err(failed)? {
                names.push(format!("{}/", with_slashes(&folder.to_string_lossy())));
            }
        }
        names.sort_unstable();
        if hidden > 0 {
            self.reason(CleanUpReason::Hidden { files: hidden });
        }
        if !names.is_empty() {
            names.truncate(MAX_CLEAN_UP_NAMES);
            self.reason(CleanUpReason::Holds { names });
        }
        Ok(())
    }

    /// Where its commits are safe, if they are.
    fn landed(
        &mut self,
        git: &Git<'_>,
        around: &Around,
        branch: Option<&str>,
        commit: &str,
    ) -> Result<(), String> {
        let mains = git.mains()?;
        if !mains.remote {
            self.reason(CleanUpReason::NoRemote);
        }
        let mut commits = Vec::new();
        for name in &mains.names {
            // A worktree of the main branch itself would be merged into it
            // by definition.
            if branch == Some(name) {
                continue;
            }
            if let Some(at) = git.base_commit(name)? {
                commits.push((name.clone(), at));
            }
        }
        let pulls = branch.map_or_else(Vec::new, |name| around.pulls_of(&self.one.repo, name));
        for (into, at) in &commits {
            if git.comes_after(at, commit)? {
                let into = into.clone();
                self.found.row.landed = Some(if self.moved(git)? {
                    CleanUpLanded::Merged { into }
                } else {
                    CleanUpLanded::Nothing { into }
                });
                break;
            }
        }
        if self.found.row.landed.is_none() {
            let merged = pulls.iter().find(|pull| {
                (pull.snapshot.as_ref())
                    .is_some_and(|read| read.state == PullState::Merged && read.head_sha == commit)
            });
            self.found.row.landed = match merged {
                Some(pull) => Some(CleanUpLanded::Pull {
                    number: pull.key.number,
                }),
                None => (commits.iter())
                    .find(|(_, at)| has_changes(git, at, commit))
                    .map(|(into, _)| CleanUpLanded::Same { into: into.clone() }),
            };
        }
        if self.found.row.landed.is_none()
            && let Some(branch) = branch
            && let Some(by) = carried(git, branch, commit)?
        {
            self.found.row.landed = Some(CleanUpLanded::Carried { by });
        }
        if self.found.row.landed.is_none() {
            let not = commits.iter().map(|(_, at)| format!("^{at}"));
            let commits = count(git, commit, not)?;
            self.reason(CleanUpReason::NotMerged { commits });
        }
        if let Some(branch) = branch {
            // The newest one says how its branch ended.
            if let Some(reason) = pulls.first().and_then(|pull| unmerged(pull)) {
                self.reason(reason);
            }
            if stashed(git, branch)? {
                self.reason(CleanUpReason::Stashed);
            }
        }
        Ok(())
    }

    /// Whether HEAD was ever on another commit in this worktree. One that
    /// wasn't had nothing committed in it.
    fn moved(&self, git: &Git<'_>) -> Result<bool, String> {
        Ok(hold::logged(git, "HEAD")?.len() != 1)
    }
}

pub(super) fn stamp(at: SystemTime) -> Timestamp {
    let since = at.duration_since(SystemTime::UNIX_EPOCH);
    Timestamp(since.map_or(0, |since| {
        u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
    }))
}

/// Another branch on a remote that has `commit` and so all that led to it,
/// where the work of `branch` went on.
fn carried(git: &Git<'_>, branch: &str, commit: &str) -> Result<Option<String>, String> {
    let contains = format!("--contains={commit}");
    let format = "--format=%(refname:lstrip=2)%00%(symref)";
    let names = git.lines(["for-each-ref", &contains, format, "refs/remotes"])?;
    Ok(names.iter().find_map(|line| {
        let (name, symref) = line.split_once('\0')?;
        let (_, own) = name.split_once('/')?;
        (symref.is_empty() && own != branch).then(|| name.to_owned())
    }))
}

/// How many commits lead to `commit` without those `not` leaves out.
fn count(
    git: &Git<'_>,
    commit: &str,
    not: impl IntoIterator<Item = String>,
) -> Result<u32, String> {
    let mut args = vec![
        "rev-list".to_owned(),
        "--count".to_owned(),
        commit.to_owned(),
    ];
    args.extend(not);
    let printed = git.maybe(args)?.ok_or("git couldn't count its commits")?;
    printed
        .parse()
        .map_err(|_| "git couldn't count its commits".to_owned())
}

/// How many commits were made here that no branch or tag has, such as ones
/// made on a detached HEAD that went on elsewhere since. Only what's the
/// worktree's own names those. The log of its branch stays, so what that
/// names isn't lost. Of the branches on a remote only the main ones count: a
/// fetch drops one that was deleted there.
fn left_behind(git: &Git<'_>, branch: Option<&str>) -> Result<u32, String> {
    if hold::logged(git, "HEAD")?.is_empty() {
        return Err("git keeps no log of where it was".to_owned());
    }
    let mut asked = hold::own_commits(git)?;
    if let Some(branch) = branch {
        for commit in hold::logged(git, &format!("refs/heads/{branch}"))? {
            asked.insert(format!("^{commit}"));
        }
    }
    for main in git.mains()?.names {
        if let Some(at) = git.base_commit(&main)? {
            asked.insert(format!("^{at}"));
        }
    }
    let list = [
        "rev-list",
        "--count",
        "--ignore-missing",
        "--stdin",
        "--not",
        "--branches",
        "--tags",
    ];
    let asked: String = asked.iter().map(|one| format!("{one}\n")).collect();
    let printed = git.must(git.command(list), Some(asked.into_bytes()))?;
    let count = String::from_utf8_lossy(&printed);
    (count.trim().parse()).map_err(|_| "git couldn't count its commits".to_owned())
}

/// The files in the held worktree at `tree` that weren't there or were
/// different when it was `found`, at most as many as a list names.
pub(super) fn new_in(tree: &Path, found: &Found) -> Result<Vec<String>, String> {
    let git = Git::new(tree, None, Instant::now() + WITHIN);
    let git = (HIDE_NOTHING.iter()).fold(git.without_filters()?, |git, (name, value)| {
        git.with(name, value)
    });
    let left = Leftovers::read(&git, tree, Path::new(&found.row.repo))?;
    let mut new: Vec<String> = (left.loose.into_iter())
        .filter(|one| !found.loose.contains(one))
        .map(|one| one.path)
        .collect();
    let changed = ["diff", "--name-only", "-z", "--no-ext-diff", "HEAD", "--"];
    let changed = git.must(git.command(changed), None)?;
    let changed = String::from_utf8_lossy(&changed);
    // One that goes has nothing that isn't committed.
    new.extend(
        changed
            .split('\0')
            .filter(|name| !name.is_empty())
            .map(str::to_owned),
    );
    new.truncate(MAX_CLEAN_UP_NAMES);
    Ok(new)
}

/// Why something would be lost with the worktree at `path` of the repository
/// at `repo` if it went now, whether or not its work is finished, as a
/// sentence. None when nothing would. `copied` says that a file is as MaxHQ
/// put it there. This blocks.
pub(super) fn lost(repo: &Path, path: &Path, copied: impl Fn(&str) -> bool) -> Option<String> {
    let one = Listed {
        path: plain(path.to_owned()),
        repo: plain(repo.to_owned()),
        bare: false,
        locked: None,
    };
    // Who works in it is for the one that asks.
    let around = Around {
        processes: Ok(Vec::new()),
        agents: Ok(Vec::new()),
        pulls: Vec::new(),
        makers: Makers::default(),
        at_work: HashSet::new(),
        deleted: HashSet::new(),
    };
    let mut look = Look::new(&one, &around, &Said::default(), Timestamp::now());
    let found = look.open().and_then(|(git, checkout)| {
        let branch = git.branch()?;
        look.own(&git, &checkout, branch.as_deref())
    });
    let left = match found {
        Ok(left) => left,
        Err(reason) => return Some(format!("MaxHQ couldn't tell: {reason}.")),
    };
    (look.found.row.reasons.iter()).find_map(|reason| match reason {
        CleanUpReason::IgnoredFiles { .. } => (left.loose.iter())
            .find(|one| !one.twin && !copied(&one.path))
            .map(|one| format!("{} is only in it.", one.path)),
        reason => Some(said_of(reason)),
    })
}

/// A reason to keep a worktree, as a sentence.
fn said_of(reason: &CleanUpReason) -> String {
    use CleanUpReason as Reason;
    match reason {
        Reason::Process { name, .. } => format!("{name} runs in it."),
        Reason::Unchecked { reason, .. } => {
            format!("MaxHQ couldn't check whether anything uses it: {reason}.")
        }
        Reason::Changed { .. } | Reason::Hidden { .. } => {
            "It has changes that aren't committed.".to_owned()
        }
        Reason::UnderWay => "A merge or rebase in it isn't finished.".to_owned(),
        Reason::NoBranch { .. } => "It has commits that are on no branch.".to_owned(),
        Reason::Holds { names } => {
            let first = names.first().map_or("it", String::as_str);
            format!("Another repository is in {first}.")
        }
        _ => "It isn't finished.".to_owned(),
    }
}

/// What stands for the settings of the repository that name a program, when git
/// runs none of them here. Those are hooks, which any git but one is told to
/// leave alone. None when it would run one.
fn runs_nothing(git: &Git<'_>) -> Result<Option<String>, String> {
    let Some(programs) = programs_of(git, false)? else {
        return Ok(Some(String::new()));
    };
    let hooks = (programs.settings.iter()).all(|setting| setting.starts_with("hook."));
    Ok((hooks && !git.runs_hooks()?).then_some(programs.token))
}

/// Makes sure that git has each file as it is on disk. A filter in your own
/// config, such as one that strips the results out of notebooks, has git call
/// a file unchanged though it holds more than git does. Git LFS keeps all of
/// a file, so it's fine.
fn rewrites(git: &Git<'_>) -> Result<(), String> {
    let settings = git.surely(["config", "--list", "-z", "--name-only"])?;
    let settings = String::from_utf8_lossy(&settings).into_owned();
    let filters: HashSet<&str> = (settings.split('\0'))
        .filter_map(|name| name.strip_prefix("filter."))
        .filter_map(|rest| {
            rest.strip_suffix(".clean")
                .or(rest.strip_suffix(".process"))
        })
        .filter(|name| *name != "lfs")
        .collect();
    if filters.is_empty() {
        return Ok(());
    }
    let files = git.surely(["ls-files", "-z"])?;
    let told = git.must(
        git.command(["check-attr", "-z", "--stdin", "filter"]),
        Some(files),
    )?;
    // Each file is its path, the attribute and its value.
    let told: Vec<&[u8]> = told.split(|&byte| byte == 0).collect();
    let found = told.as_chunks::<3>().0.iter().find_map(|one| {
        let value = std::str::from_utf8(one[2]).ok()?;
        filters.contains(value).then(|| (one[0], value))
    });
    match found {
        None => Ok(()),
        Some((path, filter)) => Err(format!(
            "git keeps {} without all that's in it, by the filter {filter}",
            String::from_utf8_lossy(path)
        )),
    }
}

/// The process that took a lock, as Claude Code's reason names it:
/// `claude agent agent-1 (pid 4242 start …)`.
fn locked_by(reason: &str) -> Option<u32> {
    let (_, rest) = reason.split_once("(pid ")?;
    let digits = rest.split(|c: char| !c.is_ascii_digit()).next()?;
    digits.parse().ok()
}

/// Whether changes were stashed while `branch` was checked out.
fn stashed(git: &Git<'_>, branch: &str) -> Result<bool, String> {
    if git.surely(["for-each-ref", "refs/stash"])?.is_empty() {
        return Ok(false);
    }
    let notes = git.surely(["stash", "list", "--format=%gs"])?;
    if notes.is_empty() {
        return Err("the stashes of its repository couldn't be listed".to_owned());
    }
    Ok(String::from_utf8_lossy(&notes).lines().any(|note| {
        ["WIP on ", "On "].iter().any(|start| {
            (note.strip_prefix(start))
                .and_then(|rest| rest.strip_prefix(branch))
                .is_some_and(|rest| rest.starts_with(':'))
        })
    }))
}

/// Whether the commit `main` already has what the branch at `commit` did,
/// as after its pull request was squashed. Either `main`'s history has each
/// file it changed as the branch left it, or merging it now would change
/// nothing. Anything that fails is a no.
fn has_changes(git: &Git<'_>, main: &str, commit: &str) -> bool {
    in_history(git, main, commit).unwrap_or(false)
        || merges_to_nothing(git, main, commit).unwrap_or(false)
}

/// Whether each file the branch changed was in `main` at some time since
/// the branch left it, exactly as the branch left the file.
fn in_history(git: &Git<'_>, main: &str, commit: &str) -> Result<bool, String> {
    let Some(base) = git.maybe(["merge-base", main, commit])? else {
        return Ok(false);
    };
    let raw = [
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--ignore-submodules=dirty",
        "-z",
    ];
    let diff = git.must(
        git.command(
            ["diff", "--no-ext-diff"]
                .iter()
                .chain(&raw)
                .chain(&[base.as_str(), commit]),
        ),
        None,
    )?;
    let wanted = versions(&diff);
    if wanted.is_empty() || wanted.len() > MAX_LANDED_FILES {
        return Ok(false);
    }
    let range = format!("{base}..{main}");
    let mut log = git.command(
        ["log", "--no-ext-diff", "--format=", "-m"]
            .iter()
            .chain(&raw)
            .chain(&[range.as_str(), "--"]),
    );
    for (path, _) in &wanted {
        log.arg(String::from_utf8_lossy(path).as_ref());
    }
    let had = versions(&git.must(log, None)?);
    Ok(wanted.is_subset(&had))
}

/// Each path and the file it had after a change, from what `--raw -z` printed: a
/// line `:<mode> <mode> <before> <after> <status>`, then the path.
fn versions(raw: &[u8]) -> HashSet<(Vec<u8>, Vec<u8>)> {
    let mut found = HashSet::new();
    let mut parts = raw.split(|&byte| byte == 0);
    while let Some(about) = parts.next() {
        let about = about.trim_ascii_start();
        if !about.starts_with(b":") {
            continue;
        }
        let after = about.split(|&byte| byte == b' ').nth(3);
        if let (Some(after), Some(path)) = (after, parts.next()) {
            found.insert((path.to_vec(), after.to_vec()));
        }
    }
    found
}

/// Whether merging `commit` into `main` would leave `main`'s files as they
/// are. The merge is made in a folder of its own, and nothing in the
/// repository changes.
fn merges_to_nothing(git: &Git<'_>, main: &str, commit: &str) -> Result<bool, String> {
    // A merge driver is a program too, and one that does nothing would keep
    // `main`'s side and look like this.
    if git
        .maybe([
            "config",
            "--name-only",
            "--get-regexp",
            r"^merge\..*\.driver$",
        ])?
        .is_some()
    {
        return Ok(false);
    }
    let Some(tree) = git.tree()? else {
        return Ok(false);
    };
    let scratch = Scratch::new(&tree, None, git)?;
    let mut merge = git.command(["merge-tree", "--write-tree", main, commit]);
    scratch.hand_to(&mut merge);
    // A conflict is an error here, which says it isn't there.
    let merged = git.must(merge, None)?;
    let now = git.maybe(["rev-parse", "--verify", &format!("{main}^{{tree}}")])?;
    let merged = String::from_utf8_lossy(&merged);
    Ok(now.is_some() && merged.lines().next() == now.as_deref())
}

/// The branches of the repository at `repo` whose commits are all in one of
/// the remote's main branches, that no worktree has checked out and whose
/// last commit is older than `idle`.
pub(super) fn merged_branches(
    repo: &Path,
    idle: u16,
    now: Timestamp,
) -> Result<Vec<MergedBranch>, String> {
    let git = Git::new(repo, None, Instant::now() + WITHIN);
    if runs_nothing(&git)?.is_none() {
        return Ok(Vec::new());
    }
    let mains = git.mains()?;
    if !mains.remote {
        return Ok(Vec::new());
    }
    // The branch of the same name here goes with its remote one.
    let own: HashSet<&str> = (mains.names.iter())
        .map(|name| name.split_once('/').map_or(name.as_str(), |(_, own)| own))
        .collect();
    let before = now.0.saturating_sub(u64::from(idle) * DAY) / 1_000;
    let mut found: Vec<MergedBranch> = Vec::new();
    for main in &mains.names {
        let Some(at) = git.base_commit(main)? else {
            continue;
        };
        let merged = format!("--merged={at}");
        // One that only stands for another branch has none of its own.
        let format = "--format=%(if)%(symref)%(then)%(else)%(objectname) \
             %(committerdate:unix) %(worktreepath)%00%(refname:lstrip=2)%(end)";
        for line in git.lines(["for-each-ref", &merged, format, "refs/heads"])? {
            let Some((about, name)) = line.split_once('\0') else {
                continue;
            };
            let mut about = about.splitn(3, ' ');
            let (commit, date) = (about.next().unwrap_or(""), about.next().unwrap_or(""));
            let free = about.next().is_none_or(str::is_empty);
            let old = date.parse::<u64>().is_ok_and(|date| date < before);
            if free && old && !own.contains(name) && !found.iter().any(|one| one.name == name) {
                found.push(MergedBranch {
                    name: name.to_owned(),
                    commit: commit.to_owned(),
                });
            }
        }
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found.truncate(MAX_CLEAN_UP_PICKS);
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reason_that_holds_it_back_most_decides() {
        let merged = CleanUpLanded::Merged {
            into: "origin/main".into(),
        };
        let same = CleanUpLanded::Same {
            into: "origin/main".into(),
        };
        let carried = CleanUpLanded::Carried {
            by: "origin/next".into(),
        };
        let not_ours = CleanUpReason::NotOurs;
        let changed = CleanUpReason::Changed { files: 1 };
        for (landed, reasons, stands) in [
            (Some(&merged), vec![], CleanUpStanding::Certain),
            (Some(&same), vec![], CleanUpStanding::Suggested),
            (None, vec![], CleanUpStanding::LookFirst),
            (Some(&carried), vec![], CleanUpStanding::LookFirst),
            (
                Some(&merged),
                vec![not_ours.clone()],
                CleanUpStanding::Suggested,
            ),
            (
                Some(&merged),
                vec![not_ours, changed.clone()],
                CleanUpStanding::LookFirst,
            ),
            (
                Some(&merged),
                vec![changed, CleanUpReason::Recent],
                CleanUpStanding::InUse,
            ),
        ] {
            assert_eq!(standing(landed, &reasons), stands, "{landed:?} {reasons:?}");
        }
    }

    #[test]
    fn a_filter_that_leaves_things_out_is_told_by_the_files_it_has() {
        let repo = crate::changes::tests::Repo::new();
        let filter = |name: &str| {
            let git = Git::new(&repo.root, None, Instant::now() + WITHIN);
            rewrites(&git.with(&format!("filter.{name}.clean"), "strip-results"))
        };
        assert_eq!(filter("strip"), Ok(()), "no file has it");
        let told = |attributes: &str| {
            std::fs::write(repo.root.join(".git/info/attributes"), attributes).unwrap();
        };
        told("a.txt filter=strip\n");
        assert!(filter("strip").unwrap_err().contains("a.txt"));
        // Git LFS keeps all of a file.
        told("a.txt filter=lfs\n");
        assert_eq!(filter("lfs"), Ok(()));
    }

    #[test]
    fn a_cli_names_its_process_in_its_lock() {
        let reason = "claude agent agent-1 (pid 4242 start Thu Dec 24 20:43:25 2026)";
        assert_eq!(locked_by(reason), Some(4242));
        assert_eq!(locked_by("on the travel drive"), None);
        assert_eq!(locked_by("(pid x)"), None);
        assert_eq!(locked_by(""), None);
    }
}
