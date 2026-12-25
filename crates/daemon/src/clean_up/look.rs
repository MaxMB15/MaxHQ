// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Looks at the worktrees of a repository and says where each stands. It
//! only reads, and runs none of the programs a repository's config names.
//! Whatever it can't tell counts against a worktree being finished, so a
//! git that fails or a file that can't be read never makes one go.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use maxhq_core::fs_ext;
use maxhq_core::git::shared_dir;
use maxhq_os::proc;
use maxhq_protocol::clean_up::{
    CleanUpLanded, CleanUpReason, CleanUpSettings, CleanUpStanding, CleanUpWorktree, MergedBranch,
    MAX_CLEAN_UP_NAMES, MAX_CLEAN_UP_PICKS,
};
use maxhq_protocol::pulls::PullState;
use maxhq_protocol::time::Timestamp;

use super::around::{plain, unmerged, Around, Checked};
use super::leftovers::Leftovers;
use crate::changes::git::{Git, Scratch};
use crate::changes::programs_of;
use crate::checkout::{Checkout, NotOpen};
use crate::worktrees::there;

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
    /// The repository's main folder.
    pub(super) repo: PathBuf,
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
    pub(super) settings: CleanUpSettings,
}

/// One worktree with what a clean-up needs besides what a client sees.
#[derive(Clone, Debug)]
pub(super) struct Found {
    pub(super) row: CleanUpWorktree,
    /// The parts a build made.
    pub(super) builds: Vec<PathBuf>,
    /// Whether the lock on it can come off, since who took it is gone.
    pub(super) lock_left: bool,
}

/// The worktrees of the repository at `repo` whose folders are there,
/// without its main checkout. This blocks, as all of this does.
pub(super) fn listed(repo: &Path) -> Result<Vec<Listed>, String> {
    let git = Git::new(repo, None, Instant::now() + WITHIN);
    let printed = git.surely(["worktree", "list", "--porcelain", "-z"])?;
    let mut found: Vec<Listed> = Vec::new();
    for line in printed.split(|&byte| byte == 0) {
        let Ok(line) = std::str::from_utf8(line) else {
            return Err("the path of one of its worktrees can't be read".to_owned());
        };
        if let Some(path) = line.strip_prefix("worktree ") {
            found.push(Listed {
                path: PathBuf::from(path),
                repo: repo.to_owned(),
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

/// Looks at one worktree. `all` are the folders of every worktree known, or
/// why they couldn't all be listed.
pub(super) fn look(
    one: &Listed,
    all: &Checked<Vec<PathBuf>>,
    around: &Around,
    said: &Said,
    now: Timestamp,
) -> Found {
    let mut look = Look {
        one,
        found: Found {
            row: CleanUpWorktree {
                path: one.path.display().to_string(),
                repo: one.repo.display().to_string(),
                branch: None,
                commit: String::new(),
                standing: CleanUpStanding::LookFirst,
                landed: None,
                reasons: around.uses(&one.path),
                changed_at: now,
                bytes: None,
                build_bytes: None,
                clear_builds: false,
                said_done: said.done.contains(&one.path),
                kept: said.kept.contains(&one.path) || said.kept.contains(&one.repo),
            },
            builds: Vec::new(),
            lock_left: false,
        },
    };
    if let Err(reason) = look.all(all, around, said, now) {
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
        | Reason::ByHand => Standing::Suggested,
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

impl Look<'_> {
    fn reason(&mut self, reason: CleanUpReason) {
        self.found.row.reasons.push(reason);
    }

    /// Fills in the row, or says why it couldn't.
    fn all(
        &mut self,
        all: &Checked<Vec<PathBuf>>,
        around: &Around,
        said: &Said,
        now: Timestamp,
    ) -> Result<(), String> {
        let path = &self.one.path;
        self.lock();
        // A process is matched by the folder's real path.
        if fs_ext::canonicalize(path).ok().as_ref() != Some(path) {
            return Err("its folder can't be read".to_owned());
        }
        let until = Instant::now() + WITHIN;
        let git = Git::new(path, None, until);
        // The settings come first, since every later call goes by them. A
        // filter is one more thing git runs, also as it removes a worktree.
        if programs_of(&git, false)?.is_some() {
            return Err("git would run programs its repository's settings name".to_owned());
        }
        let checkout = Checkout::open(path, |_| false, until).map_err(|err| match err {
            NotOpen::NoCheckout => "it isn't a checkout any more".to_owned(),
            NotOpen::NeedsYes(_) => "its repository's git settings wait for your yes".to_owned(),
            NotOpen::Failed(reason) => reason,
        })?;
        // A folder where another repository was put isn't this worktree.
        let same = shared_dir(&self.one.repo)
            .is_some_and(|shared| shared == plain(checkout.repository().to_owned()));
        if checkout.root() != path.as_path() || !same {
            return Err("another repository is in its folder now".to_owned());
        }
        let head = checkout.head()?;
        let commit = head.commit.ok_or("it has no commits yet")?;
        self.found.row.branch.clone_from(&head.branch);
        self.found.row.commit.clone_from(&commit);
        self.changed(&git, said, now)?;
        if self
            .found
            .row
            .reasons
            .iter()
            .any(|reason| weight(reason) == CleanUpStanding::InUse)
        {
            // What's in use stays whatever else there is to say.
            return Ok(());
        }
        if checkout.under_way()?.is_some() {
            self.reason(CleanUpReason::UnderWay);
        }
        self.files(&git)?;
        let all = all.as_ref().map_err(Clone::clone)?;
        self.inside(&git, all)?;
        self.landed(&git, around, head.branch.as_deref(), &commit)?;
        let left = Leftovers::read(&git, path, &self.one.repo)?;
        self.found.row.reasons.extend(left.reasons());
        // A build folder that another worktree was put in isn't only a
        // build's.
        let free = |part: &PathBuf| {
            !all.iter()
                .any(|other| other != path && other.starts_with(part))
        };
        self.found.builds = left.builds.into_iter().filter(free).collect();
        if !around.by_tool(&self.one.repo, path) {
            self.reason(CleanUpReason::ByHand);
        }
        Ok(())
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
    /// something came or went at its top.
    fn changed(&mut self, git: &Git<'_>, said: &Said, now: Timestamp) -> Result<(), String> {
        let places = git.own_paths(&["HEAD", "index", "logs/HEAD", "ORIG_HEAD"])?;
        let failed = |err: io::Error| format!("MaxHQ couldn't tell when it last changed: {err}");
        let when = |place: &Path| place.symlink_metadata().and_then(|meta| meta.modified());
        // Its folder and HEAD are always there. The others come in time.
        let (head, others) = places
            .split_first()
            .ok_or("git didn't say where it keeps what it knows")?;
        let mut last = when(&self.one.path).map_err(failed)?;
        last = last.max(when(head).map_err(failed)?);
        for place in others {
            if there(place).map_err(failed)? {
                last = last.max(when(place).map_err(failed)?);
            }
        }
        // A merge or the like that's under way shows by files in here.
        if let Some(own) = head.parent() {
            std::fs::read_dir(own).map_err(failed)?;
        }
        let last = last
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_or(0, |since| {
                u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
            });
        self.found.row.changed_at = Timestamp(last);
        let idle = Duration::from_millis(now.0.saturating_sub(last));
        if idle < days(said.settings.after_days) {
            self.reason(CleanUpReason::Recent);
        }
        Ok(())
    }

    /// Its files that aren't committed, and those git was told not to look
    /// at, which would go unseen.
    fn files(&mut self, git: &Git<'_>) -> Result<(), String> {
        let status = [
            "status",
            "--porcelain",
            "-z",
            "--no-renames",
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
    fn inside(&mut self, git: &Git<'_>, all: &[PathBuf]) -> Result<(), String> {
        let path = &self.one.path;
        let failed = |err: io::Error| format!("a file in it couldn't be looked at: {err}");
        let mut names: Vec<String> = (all.iter())
            .filter(|other| *other != path)
            .filter_map(|other| other.strip_prefix(path).ok())
            // One way to write it on every system.
            .map(|inside| format!("{}/", inside.display()).replace('\\', "/"))
            .collect();
        let mut hidden = 0u32;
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
            let name = String::from_utf8_lossy(name);
            let place = path.join(&*name);
            let skips = (about.first()).is_some_and(|tag| tag.is_ascii_lowercase() || *tag == b'S');
            if skips && there(&place).map_err(failed)? {
                hidden += 1;
            }
            let submodule = about.get(2..8) == Some(&b"160000"[..]);
            if submodule && there(&place.join(".git")).map_err(failed)? {
                names.push(format!("{name}/"));
            }
        }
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
        match branch {
            None => {
                let named = ["--not", "--branches", "--remotes", "--tags"];
                let commits = count(git, commit, named.map(str::to_owned))?;
                if commits > 0 {
                    self.reason(CleanUpReason::NoBranch { commits });
                }
            }
            Some(branch) => {
                // The newest one says how its branch ended.
                if let Some(reason) = pulls.first().and_then(|pull| unmerged(pull)) {
                    self.reason(reason);
                }
                if stashed(git, branch)? {
                    self.reason(CleanUpReason::Stashed);
                }
            }
        }
        Ok(())
    }

    /// Whether HEAD was ever on another commit in this worktree. One that
    /// wasn't had nothing committed in it.
    fn moved(&self, git: &Git<'_>) -> Result<bool, String> {
        let log = git.own_paths(&["logs/HEAD"])?;
        let Some(text) = log
            .first()
            .and_then(|log| std::fs::read_to_string(log).ok())
        else {
            return Ok(true);
        };
        let mut commits = text.lines().filter_map(|line| line.split(' ').nth(1));
        let first = commits.next();
        Ok(first.is_none() || commits.any(|commit| Some(commit) != first))
    }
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
    if programs_of(&git, false)?.is_some() {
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
        let format =
            "--format=%(objectname) %(committerdate:unix) %(worktreepath)%00%(refname:lstrip=2)";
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
        let by_hand = CleanUpReason::ByHand;
        let changed = CleanUpReason::Changed { files: 1 };
        for (landed, reasons, stands) in [
            (Some(&merged), vec![], CleanUpStanding::Certain),
            (Some(&same), vec![], CleanUpStanding::Suggested),
            (None, vec![], CleanUpStanding::LookFirst),
            (Some(&carried), vec![], CleanUpStanding::LookFirst),
            (
                Some(&merged),
                vec![by_hand.clone()],
                CleanUpStanding::Suggested,
            ),
            (
                Some(&merged),
                vec![by_hand, changed.clone()],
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
    fn a_cli_names_its_process_in_its_lock() {
        let reason = "claude agent agent-1 (pid 4242 start Thu Dec 24 20:43:25 2026)";
        assert_eq!(locked_by(reason), Some(4242));
        assert_eq!(locked_by("on the travel drive"), None);
        assert_eq!(locked_by("(pid x)"), None);
        assert_eq!(locked_by(""), None);
    }
}
