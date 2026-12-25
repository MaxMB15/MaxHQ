// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Landing an agent's work on the device it goes to, in a worktree made for
//! it. The checkout there, its branch and what's changed in it stay as they
//! are: only a branch with no commits of its own moves, and never one that's
//! checked out. Work that's only another device's word gets a branch of its
//! own, and no branch goes by a name git already reads as something else.
//!
//! The pack comes from a repository an agent could have prepared. Git first
//! takes it apart beside the repository, where it checks each object, every
//! name in it and that nothing is missing. Only then does it go in, and the
//! worktree is made, with no hook run and no program the repository here
//! names unless you agreed to it. Nothing fetches: a submodule stays empty,
//! and a file whose contents Git LFS has only on its server stays a pointer. Last, every file is
//! read back from the disk, so what's answered is what's there. A landing
//! that fails takes its worktree and its branch away again. What it put in
//! the repository's object store, which no branch points at, git clears.

use std::collections::HashSet;
use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_core::git::main_checkout;
use maxhq_os::fsmode;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::work::{
    BranchRenamed, EnvFile, WorkLanding, WorkLook, WorkPack, WorkPlace, WorkPrograms, WorkState,
    WorkStays, MAX_HISTORY, MAX_NAMES,
};
use maxhq_protocol::worktrees::ProjectWorktrees;
use maxhq_transfer::beneath::Dir;

use super::checkout::{failed, files_in, is_object, Checkout, TreeFile};
use super::look::awkward;
use super::pack::digest;
use super::{large, reason, ENV, LARGE, PACK, ROOM};
use crate::changes::git::{Git, Scratch};
use crate::changes::inside;
use crate::changes::snapshot::{read_still, Difference, Name, State};
use crate::clean_up::{self, hold};
use crate::db::Db;
use crate::guest::worktree::{self, check_name, WORKTREES};
use crate::worktrees::{self, Came, LandedBranch, Record, Tree};

/// How long a look at where work would land may take.
const LOOK_WITHIN: Duration = Duration::from_secs(30);

/// How long each half of a landing may take. A big repository writes many
/// files.
const LAND_WITHIN: Duration = Duration::from_secs(10 * 60);

/// How many names are tried for a branch that's free.
const MAX_TRIES: usize = 100;

/// Where work lands on this device.
#[derive(Clone, Debug)]
pub(crate) struct Where {
    /// The folder the agent goes to.
    pub(crate) folder: PathBuf,
    /// Where the worktree goes.
    pub(crate) home: Home,
    /// What the project's new worktrees get here.
    pub(crate) kept: ProjectWorktrees,
    /// The most work that lands here, in MB.
    pub(crate) limit_mb: u32,
    /// Whether it may hold what anyone wants: the device it comes from asked
    /// for the move, or it comes out of a container into a folder here.
    pub(crate) unproven: bool,
    /// The time now.
    pub(crate) now: Timestamp,
}

/// Where the worktrees of a repository go.
#[derive(Clone, Debug)]
pub(crate) enum Home {
    /// Into a folder of the device's own.
    Device {
        /// The folder that holds worktrees, as the setting has it.
        holder: String,
        /// The name of the project, for the worktree's folder.
        project: String,
    },
    /// Into the work folder of the container this runs in, each by its
    /// branch, where `guest::worktree` looks for the one of a new agent.
    Container(PathBuf),
}

impl Home {
    fn boxed(&self) -> bool {
        matches!(self, Self::Container(_))
    }

    /// The folder that holds the worktrees of the repository at `root`.
    fn holds(&self, root: &Path) -> Result<PathBuf, String> {
        match self {
            Self::Device { holder, .. } => worktrees::holder(holder, root),
            Self::Container(work) => Ok(work.join(WORKTREES)),
        }
    }

    /// Whether a worktree for `branch` has a place here. A device's gets a
    /// number behind its name when its own is taken.
    fn takes(&self, branch: &str) -> bool {
        match self {
            Self::Device { .. } => true,
            Self::Container(work) => !worktree::path(work, branch).exists(),
        }
    }

    /// The folder [`Home::make`] would make now.
    fn next(&self, root: &Path, branch: &str) -> Result<PathBuf, String> {
        match self {
            Self::Device { project, .. } => {
                let holder = self.holds(root)?;
                worktrees::next_folder(&holder.to_string_lossy(), project, branch)
                    .ok_or_else(|| "there are too many worktrees by that name".to_owned())
            }
            Self::Container(work) => Ok(worktree::path(work, branch)),
        }
    }

    /// Makes an empty folder for the worktree of `branch`.
    fn make(&self, root: &Path, branch: &str) -> Result<PathBuf, String> {
        match self {
            Self::Device { project, .. } => {
                let holder = self.holds(root)?;
                worktrees::free_folder(&holder.to_string_lossy(), project, branch)
            }
            Self::Container(work) => {
                let path = worktree::path(work, branch);
                let failed = |err: io::Error| format!("couldn't make {}: {err}", path.display());
                std::fs::create_dir_all(work.join(WORKTREES)).map_err(failed)?;
                // Making it is what claims it.
                std::fs::create_dir(&path).map_err(failed)?;
                Ok(path)
            }
        }
    }
}

/// Says where the work `look` describes would land, and which of its
/// commits are here. It changes nothing and runs no program the repository
/// names. It blocks.
pub(crate) fn landing(look: &WorkLook, at: &Where) -> WorkLanding {
    let limit_mb = Some(at.limit_mb);
    match find(look, at) {
        Ok(found) => WorkLanding { limit_mb, ..found },
        Err(why) => WorkLanding {
            limit_mb,
            boxed: Some(at.home.boxed()),
            stays: Some(why),
            ..WorkLanding::default()
        },
    }
}

/// A checkout a move still has to make, where work would land in a worktree
/// of it.
#[derive(Clone, Debug)]
pub(crate) struct NewCheckout {
    /// About how many bytes it takes, and how many of those are its files,
    /// which the worktree has again.
    pub(crate) bytes: u64,
    pub(crate) files: u64,
    /// The branch it starts on, when that's known.
    pub(crate) starts: Option<String>,
    /// Whether the agent's own branch comes with it, with every commit.
    pub(crate) whole: bool,
}

/// The same for a checkout that isn't in `at.folder` yet, as far as it can
/// be told before. It changes nothing.
pub(crate) fn landing_in_new(look: &WorkLook, at: &Where, new: &NewCheckout) -> WorkLanding {
    let limit_mb = Some(at.limit_mb);
    match foresee(look, at, new) {
        Ok(found) => WorkLanding { limit_mb, ..found },
        Err(why) => WorkLanding {
            limit_mb,
            stays: Some(why),
            ..WorkLanding::default()
        },
    }
}

fn foresee(look: &WorkLook, at: &Where, new: &NewCheckout) -> Result<WorkLanding, WorkStays> {
    let boxed = at.home.boxed();
    let holder = at.home.holds(&at.folder).map_err(failed)?;
    // The disks of these fold the case of names unless somebody chose
    // another kind. A container is Linux, whose disks take any name, and
    // what it's made with counts its disk.
    let folds = !boxed && cfg!(any(windows, target_os = "macos"));
    let odd = if boxed { &None } else { &look.odd_name };
    if let Some(why) = cant_hold(folds, &look.twins, odd) {
        return Err(why);
    }
    if !is_object(&look.head) {
        return Err(failed("the commit it's on can't be read".into()));
    }
    if !boxed {
        let needs = [new.bytes, new.files, look.work.bytes];
        let needs = needs.into_iter().fold(0, u64::saturating_add);
        room_for(&holder, needs)?;
    }
    // Git checks the branch out it starts on, and has no other yet.
    let starts: Vec<String> = new.starts.iter().cloned().collect();
    let names = Names {
        folds,
        here: starts
            .iter()
            .map(|name| (name.clone(), String::new()))
            .collect(),
        out: starts,
        remotes: vec!["origin".to_owned()],
    };
    let none = |_: &str| Ok(false);
    let chosen = choose(&names, at, look.branch.as_deref(), &look.head, none, none);
    let chosen = chosen.map_err(failed)?;
    Ok(WorkLanding {
        // Nothing else of it is known to be there.
        has: if new.whole && look.branch.is_some() {
            vec![look.head.clone()]
        } else {
            Vec::new()
        },
        lands: Some(lands(at, &at.folder, chosen)?),
        boxed: Some(boxed),
        ..WorkLanding::default()
    })
}

/// The place a worktree of the repository at `root` gets on the `chosen`
/// branch.
fn lands(at: &Where, root: &Path, chosen: Chosen) -> Result<WorkPlace, WorkStays> {
    let path = at.home.next(root, &chosen.name).map_err(failed)?;
    Ok(WorkPlace {
        // A container's paths have slashes, whatever this device's have.
        path: match at.home {
            Home::Container(_) => path.to_string_lossy().replace('\\', "/"),
            Home::Device { .. } => path.display().to_string(),
        },
        branch: chosen.name,
        renamed: chosen.renamed,
    })
}

fn find(look: &WorkLook, at: &Where) -> Result<WorkLanding, WorkStays> {
    let boxed = at.home.boxed();
    let open = Checkout::open(&at.folder, true, LOOK_WITHIN, boxed);
    let checkout = open.map_err(|why| match why {
        WorkStays::NoRepo => WorkStays::NoCheckout,
        why => why,
    })?;
    let (git, root) = (&checkout.git, &checkout.tree.root);
    let holder = at.home.holds(root).map_err(failed)?;
    let has = known(git, &look.history).map_err(failed)?;
    if has.is_empty() {
        return Err(WorkStays::NoShared);
    }
    let names = Names::read(git).map_err(failed)?;
    if let Some(why) = cant_hold(names.folds, &look.twins, &look.odd_name) {
        return Err(why);
    }
    if !is_object(&look.head) {
        return Err(failed("the commit it's on can't be read".into()));
    }
    // The worktree has every file of the checkout, which is about as big
    // here as it is there.
    let files = files_in(git, None, "HEAD").map_err(failed)?;
    room_for(
        &holder,
        files
            .iter()
            .fold(look.work.bytes, |sum, file| sum.saturating_add(file.bytes)),
    )?;
    let history: HashSet<&String> = look.history.iter().collect();
    let chosen = choose(
        &names,
        at,
        look.branch.as_deref(),
        &look.head,
        |name| reads(git, name),
        |tip| Ok(history.contains(&tip.to_owned())),
    )
    .map_err(failed)?;
    let env_there = if at.unproven {
        worktrees::comes_along(root, &at.kept)
    } else {
        Vec::new()
    };
    Ok(WorkLanding {
        has,
        lands: Some(lands(at, root, chosen)?),
        limit_mb: None,
        programs: checkout.programs.map(|programs| WorkPrograms {
            there: true,
            settings: programs.settings,
            token: programs.token,
        }),
        stays: None,
        boxed: Some(boxed),
        env_there: env_there.into_iter().take(MAX_NAMES).collect(),
    })
}

/// Why files of `needs` bytes don't fit on the disk that `folder` is on, or
/// is to be on. One that can't be read is found out as it fills.
fn room_for(folder: &Path, needs: u64) -> Result<(), WorkStays> {
    let there = folder.ancestors().find(|path| path.exists());
    let Some(Ok(free)) = there.map(maxhq_os::disk::free_space) else {
        return Ok(());
    };
    let free = free.saturating_sub(ROOM.keep_bytes);
    if needs > free {
        return Err(WorkStays::NoRoom { needs, free });
    }
    Ok(())
}

/// Which of `history` a branch, tag or remote branch here leads to, so
/// everything they build on is here too.
fn known(git: &Git<'_>, history: &[String]) -> Result<Vec<String>, String> {
    let named = history.iter().take(MAX_HISTORY);
    let asked: Vec<&String> = named.filter(|id| is_object(id)).collect();
    let mut list = String::new();
    for id in &asked {
        list.push_str(id);
        list.push('\n');
    }
    let check = git.command(["cat-file", "--batch-check=%(objectname) %(objecttype)"]);
    let found = git.must(check, Some(list.into_bytes()))?;
    let found = String::from_utf8_lossy(&found);
    let there: Vec<&str> = found
        .lines()
        .filter_map(|line| line.strip_suffix(" commit"))
        .collect();
    if there.is_empty() {
        return Ok(Vec::new());
    }
    let mut list = there.join("\n").into_bytes();
    list.push(b'\n');
    // What's reachable from these and from nothing that's named. What only a
    // held worktree keeps isn't here for anyone to work on, and goes some day.
    let held = format!("--exclude={}/*", hold::KEPT_REFS);
    let others = ["--not", &held, "--single-worktree", "--all"];
    let command = git.command(["rev-list", "--stdin"].iter().chain(&others));
    let loose = git.must(command, Some(list))?;
    let loose = String::from_utf8_lossy(&loose);
    let loose: HashSet<&str> = loose.lines().collect();
    Ok(there
        .into_iter()
        .filter(|id| !loose.contains(id))
        .map(str::to_owned)
        .collect())
}

/// Why the disk or the system here can't hold files by these names. `folds`
/// says whether two that differ only in case are one.
fn cant_hold(
    folds: bool,
    twins: &Option<(String, String)>,
    odd_name: &Option<String>,
) -> Option<WorkStays> {
    if let Some((first, second)) = twins.as_ref().filter(|_| folds) {
        return Some(WorkStays::TwinNames {
            first: first.clone(),
            second: second.clone(),
        });
    }
    odd_name
        .as_ref()
        .filter(|_| cfg!(windows))
        .map(|path| WorkStays::OddName { path: path.clone() })
}

/// Whether the disk takes two names that differ only in case for one, as
/// git found when it made the repository.
fn folds_case(git: &Git<'_>) -> Result<bool, String> {
    let set = git.maybe(["config", "--type=bool", "--get", "core.ignorecase"])?;
    Ok(set.as_deref() == Some("true"))
}

/// The branch work lands on.
#[derive(Debug, PartialEq, Eq)]
struct Chosen {
    name: String,
    /// The commit it's on here, or none when it's new.
    was: Option<String>,
    /// Why it isn't the one that was asked for.
    renamed: Option<BranchRenamed>,
}

/// The names a repository has, which a new branch has to fit beside.
struct Names {
    /// Whether two that differ only in case are one.
    folds: bool,
    /// Its branches, each with its last commit.
    here: Vec<(String, String)>,
    /// The branches that are checked out.
    out: Vec<String>,
    remotes: Vec<String>,
}

impl Names {
    fn read(git: &Git<'_>) -> Result<Self, String> {
        let here = git.lines([
            "for-each-ref",
            "--format=%(objectname) %(refname)",
            "refs/heads",
        ])?;
        let out = git.lines(["worktree", "list", "--porcelain"])?;
        Ok(Self {
            folds: folds_case(git)?,
            here: here
                .iter()
                .filter_map(|line| line.split_once(" refs/heads/"))
                .map(|(tip, name)| (name.to_owned(), tip.to_owned()))
                .collect(),
            out: out
                .iter()
                .filter_map(|line| line.strip_prefix("branch refs/heads/"))
                .map(str::to_owned)
                .collect(),
            remotes: git.lines(["remote"])?,
        })
    }
}

/// Whether git already reads `name` as something else, such as a tag.
fn reads(git: &Git<'_>, name: &str) -> Result<bool, String> {
    git.says_yes(git.command(["rev-parse", "--verify", "--quiet", name]))
}

/// Picks the branch that work on commit `head` lands on: the `wanted` one
/// when it's free, or when nothing has it checked out and `ours` says that
/// its last commit is one the work builds on. Any other gets a number
/// behind its name, and so does one that's here already when the work may
/// be anyone's. `reads` says whether git takes a name for something else.
fn choose(
    names: &Names,
    at: &Where,
    wanted: Option<&str>,
    head: &str,
    reads: impl Fn(&str) -> Result<bool, String>,
    ours: impl Fn(&str) -> Result<bool, String>,
) -> Result<Chosen, String> {
    let Names {
        folds,
        here,
        out,
        remotes,
    } = names;
    let same = |name: &str| {
        if *folds {
            name.to_lowercase()
        } else {
            name.to_owned()
        }
    };
    // A branch is a file in git's folder, so `fix` and `fix/login` can't
    // both be there.
    let free = |name: &str| {
        let name = same(name);
        here.iter().all(|(other, _)| {
            let other = same(other);
            other != name
                && !other.starts_with(&format!("{name}/"))
                && !name.starts_with(&format!("{other}/"))
        })
    };
    // A branch `origin/main` here would stand for the remote's own in every
    // command you type, and one named as a tag would hide behind it.
    let remotes = |name: &str| {
        let name = same(name);
        remotes.iter().any(|remote| {
            let remote = same(remote);
            name == remote || name.starts_with(&format!("{remote}/"))
        })
    };
    let fits = |name: &str| -> Result<bool, String> {
        if !free(name) || remotes(name) || !at.home.takes(name) {
            return Ok(false);
        }
        Ok(!reads(name)?)
    };
    let chosen = |name: &str, was: Option<&str>, renamed| Chosen {
        name: name.to_owned(),
        was: was.map(str::to_owned),
        renamed,
    };
    let (base, renamed) = match wanted {
        None => {
            let short = head.get(..8).unwrap_or(head);
            (format!("maxhq/moved-{short}"), BranchRenamed::Detached)
        }
        Some(wanted) if check_name("branch", wanted, false).is_err() => {
            (plain(wanted), BranchRenamed::Name)
        }
        Some(wanted) => {
            let there = here.iter().find(|(name, _)| *name == wanted);
            let renamed = match there {
                _ if fits(wanted)? => return Ok(chosen(wanted, None, None)),
                _ if out.iter().any(|name| name == wanted) => BranchRenamed::CheckedOut,
                _ if at.unproven => BranchRenamed::Name,
                Some((_, tip)) if at.home.takes(wanted) && ours(tip)? => {
                    return Ok(chosen(wanted, Some(tip), None))
                }
                Some(_) => BranchRenamed::OwnCommits,
                None => BranchRenamed::Name,
            };
            (wanted.to_owned(), renamed)
        }
    };
    let flat = base.replace('/', "-");
    let names = [base, flat].into_iter().flat_map(|base| {
        (1..=MAX_TRIES).map(move |n| {
            if n == 1 {
                base.clone()
            } else {
                format!("{base}-{n}")
            }
        })
    });
    for name in names {
        if fits(&name)? {
            return Ok(chosen(&name, None, Some(renamed)));
        }
    }
    Err("every name for its branch is taken".to_owned())
}

/// A branch's name with what MaxHQ's own may not have in it taken out.
fn plain(name: &str) -> String {
    let plain: String = name
        .chars()
        .map(|c| match c {
            '.' | '_' | '-' | '/' => c,
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        })
        .collect();
    if check_name("branch", &plain, false).is_ok() {
        plain
    } else {
        "maxhq/moved".to_owned()
    }
}

/// Work that's unpacked and checked, with everything git needs to know of
/// it in the repository.
struct Unpacked {
    /// The checkout it's for.
    root: PathBuf,
    /// The folder the repository's contents for Git LFS go in.
    storage: PathBuf,
    /// How many bytes its files have, as git stores them.
    bytes: u64,
    chosen: Chosen,
    /// The token of the programs you agreed to, when git runs any.
    trusted: Option<String>,
    /// Whether it's in the container this runs in.
    boxed: bool,
}

/// Lands `pack`, whose files are in the folder `staged`, in a worktree of
/// its own on `branch` or one by a name close to it. Gives the worktree,
/// noted as being made until an agent has it, and what it holds.
pub(super) async fn land(
    db: &Db,
    staged: &Path,
    pack: &WorkPack,
    branch: &str,
    trusted: Option<&str>,
    at: Where,
) -> Result<(Tree, WorkState, WorkPlace), String> {
    let (from, wanted) = (staged.to_owned(), pack.clone());
    let (asked, agreed) = (branch.to_owned(), trusted.map(str::to_owned));
    let to = at.clone();
    let unpacked =
        worktrees::blocking(move || unpack(&to, &from, &wanted, &asked, agreed.as_deref()))
            .await??;
    let name = unpacked.chosen.name.clone();
    let path = at.home.make(&unpacked.root, &name)?;
    let mut record = Record {
        repo: main_checkout(&unpacked.root).unwrap_or_else(|| unpacked.root.clone()),
        project: String::new(),
        branch: name.clone(),
        trusted: unpacked.trusted.clone(),
        made_at: at.now,
        copied: Vec::new(),
        making: true,
        landed: Some(LandedBranch {
            was: unpacked.chosen.was.clone(),
            now: pack.state.head.clone(),
        }),
        came: Some(Came {
            unproven: at.unproven,
        }),
    };
    // The record goes in first, so a `maxd` that stops now knows what to
    // clear.
    if let Err(err) = db.put_worktree(&path, &record) {
        let _ = std::fs::remove_dir(&path);
        return Err(format!("couldn't note the worktree: {err}"));
    }
    clean_up::start_over(db, &path);
    let root = unpacked.root.clone();
    let renamed = unpacked.chosen.renamed;
    let (from, wanted, to) = (staged.to_owned(), pack.clone(), path.clone());
    let filled = worktrees::blocking(move || fill(&unpacked, &from, &wanted, &to)).await;
    let (state, left) = match filled.and_then(|filled| filled) {
        Ok(filled) => filled,
        Err(reason) => {
            worktrees::discard(db, &path, &record).await;
            return Err(reason);
        }
    };
    // What came along first, so this device's own copies never replace it.
    // Files that may be anyone's don't find the keys kept here beside them.
    let mut missed = if at.unproven {
        Vec::new()
    } else {
        worktrees::bring_along(&root, &path, &at.kept, &mut record).await
    };
    missed.extend(left.into_iter().map(|name| format!("{name} (Git LFS)")));
    if let Err(err) = db.put_worktree(&path, &record) {
        worktrees::discard(db, &path, &record).await;
        return Err(format!("couldn't note the worktree: {err}"));
    }
    let place = WorkPlace {
        path: path.display().to_string(),
        branch: name,
        renamed,
    };
    let tree = Tree {
        cwd: folder_in(&path, &pack.inside),
        path,
        record,
        missed,
        said: None,
    };
    Ok((tree, state, place))
}

/// Takes the pack apart beside the repository where it lands, checks all of
/// it, then puts it in. No branch leads to it yet.
fn unpack(
    at: &Where,
    staged: &Path,
    pack: &WorkPack,
    branch: &str,
    trusted: Option<&str>,
) -> Result<Unpacked, String> {
    let boxed = at.home.boxed();
    let open = Checkout::open(&at.folder, true, LAND_WITHIN, boxed);
    let checkout = open.map_err(|why| reason(&why))?;
    checkout.agreed(trusted)?;
    let Checkout { git, tree, .. } = &checkout;
    let WorkState {
        head,
        staged: index,
        files,
        ..
    } = &pack.state;
    if ![head, index, files].into_iter().all(|id| is_object(id)) {
        return Err("the work names something that isn't in git".to_owned());
    }
    // Git's own store comes second here, so what's new stays out of it.
    let beside = Scratch::new(tree, None, git)?;
    let import = || {
        git.command([
            "index-pack",
            "--stdin",
            "--fix-thin",
            // Refuses an object that's broken or points at one that's
            // missing, and names such as `.git` and `..` in a folder.
            "--strict",
        ])
    };
    let open = || File::open(staged.join(PACK)).map_err(|err| format!("the work is gone: {err}"));
    let mut command = import();
    beside.hand_to(&mut command);
    git.feed(command, open()?)?;
    for (id, kind) in [(head, "commit"), (index, "tree"), (files, "tree")] {
        let mut command = git.command(["cat-file", "-t", id]);
        beside.hand_to(&mut command);
        let found = git.must(command, None)?;
        if String::from_utf8_lossy(&found).trim() != kind {
            return Err("the work isn't what it says it is".to_owned());
        }
    }
    // Everything it builds on is here, as after a fetch.
    let mut command = git.command([
        "rev-list",
        "--objects",
        "--quiet",
        "--stdin",
        "--not",
        "--all",
    ]);
    beside.hand_to(&mut command);
    let all = format!("{head}\n{index}\n{files}\n");
    git.must(command, Some(all.into_bytes()))?;
    let mut bytes = 0u64;
    for id in [index, files] {
        let found = files_in(git, Some(&beside), id)?;
        bytes = found
            .iter()
            .fold(0, |sum, file| sum.saturating_add(file.bytes));
        check_names(git, &found)?;
    }
    let names = Names::read(git)?;
    let builds_on = |tip: &str| {
        let mut command = git.command(["merge-base", "--is-ancestor", tip, head]);
        beside.hand_to(&mut command);
        git.says_yes(command)
    };
    let taken = |name: &str| reads(git, name);
    let chosen = choose(&names, at, Some(branch), head, taken, builds_on)?;
    git.feed(import(), open()?)?;
    let storage = large::storage(&checkout, true)?;
    Ok(Unpacked {
        root: tree.root.clone(),
        storage,
        bytes,
        chosen,
        trusted: checkout.programs.map(|programs| programs.token),
        boxed,
    })
}

/// Refuses names that could leave the worktree, or that can't all be there
/// on this disk.
fn check_names(git: &Git<'_>, files: &[TreeFile]) -> Result<(), String> {
    for file in files {
        let path = file.name.text();
        let gits = |part: &str| ["..", ".", ".git", "git~1"].contains(&&*part.to_lowercase());
        if !inside(&path) || path.split('/').any(gits) {
            return Err(format!(
                "the work has a file by a name git can't have: {path}"
            ));
        }
    }
    let (twins, odd_name) = awkward(files.iter().map(|file| &file.name));
    match cant_hold(folds_case(git)?, &twins, &odd_name) {
        Some(why) => Err(reason(&why)),
        None => Ok(()),
    }
}

/// Makes the worktree at `path`, writes its files, stages what was staged,
/// and gives what it holds then, read back from the disk, with the files
/// Git LFS has to fetch first.
fn fill(
    unpacked: &Unpacked,
    staged: &Path,
    pack: &WorkPack,
    path: &Path,
) -> Result<(WorkState, Vec<String>), String> {
    let Unpacked {
        root,
        storage,
        bytes,
        chosen,
        boxed,
        ..
    } = unpacked;
    let state = &pack.state;
    // A small pack can hold files that fill the disk.
    room_for(path, *bytes).map_err(|why| reason(&why))?;
    for oid in &state.large {
        put_large(&staged.join(LARGE).join(oid), storage, oid)
            .map_err(|err| format!("couldn't keep a file of Git LFS's: {err}"))?;
    }
    let git = within(root);
    let branch = format!("refs/heads/{}", chosen.name);
    if let Some(was) = &chosen.was {
        // Git takes it only while the branch is still where it was.
        let args = ["update-ref", "--no-deref", &branch, &state.head, was];
        git.must(git.command(args), None)?;
    }
    let mut command = git.command(["worktree", "add", "--quiet", "--no-checkout"]);
    if chosen.was.is_some() {
        command.arg(path).arg(&chosen.name);
    } else {
        command
            .args(["--no-track", "-b", &chosen.name])
            .arg(path)
            .arg(&state.head);
    }
    git.must(command, None)?;

    let git = within(path);
    let mut command = git.command(["read-tree", "-u", "--reset", &state.files]);
    // Git LFS leaves its pointers, so nothing asks a server, and then the
    // contents that are here already go in.
    command.env("GIT_LFS_SKIP_SMUDGE", "1");
    git.must(command, None)?;
    let left = fill_large(&git, path, storage, &state.files)?;
    // This only stages, and the files stay as they're written.
    git.must(git.command(["read-tree", "--reset", &state.staged]), None)?;
    let refresh = ["update-index", "-q", "--ignore-submodules", "--refresh"];
    git.says_yes(git.command(refresh))?;
    for (at, env) in state.env_files.iter().enumerate() {
        put_env(&staged.join(ENV).join(at.to_string()), path, env)
            .map_err(|err| format!("couldn't write {}: {err}", env.path))?;
    }
    let held = read_back(path, state, storage, *boxed)?;
    Ok((held, left))
}

/// Writes the files of the tree `files` whose contents Git LFS keeps here,
/// and names the first few whose contents aren't, which stay pointers.
fn fill_large(
    git: &Git<'_>,
    root: &Path,
    storage: &Path,
    files: &str,
) -> Result<Vec<String>, String> {
    let mut here = Vec::new();
    let mut left = Vec::new();
    for (name, oid) in large::pointers_in(git, files)? {
        if large::place(storage, &oid).is_file() {
            // Git writes it again only when it's gone.
            let at = name.under(root);
            std::fs::remove_file(&at).map_err(|err| format!("couldn't write {at:?}: {err}"))?;
            here.extend_from_slice(&name.0);
            here.push(0);
        } else if left.len() < MAX_NAMES {
            left.push(name.text());
        }
    }
    if !here.is_empty() {
        let args = ["checkout-index", "--force", "-u", "-z", "--stdin"];
        git.must(git.command(args), Some(here))?;
    }
    Ok(left)
}

/// Git in `dir` for writing files there, all of them, whatever part of the
/// repository the checkout beside it has.
fn within(dir: &Path) -> Git<'static> {
    let git = Git::new(dir, None, std::time::Instant::now() + LAND_WITHIN)
        .with("core.sparseCheckout", "false");
    // A worktree nested deep passes Windows' old limit on a path.
    #[cfg(windows)]
    let git = git.with("core.longpaths", "true");
    git
}

/// Reads back what the worktree at `path` holds, every file of it, and
/// gives it when that's what was `sent`.
fn read_back(
    path: &Path,
    sent: &WorkState,
    storage: &Path,
    boxed: bool,
) -> Result<WorkState, String> {
    let open = Checkout::open(path, true, LAND_WITHIN, boxed).map_err(|why| reason(&why))?;
    let checkout = Checkout {
        git: open.git.with("core.sparseCheckout", "false"),
        ..open
    };
    let different = |what: &str| {
        Err(format!(
            "what landed isn't what was sent: {what} came out different"
        ))
    };
    let env = sent.env_files.iter();
    let beside = env.map(|env| Name(env.path.clone().into_bytes())).collect();
    let taken = checkout.reader().take_whole(&sent.files, &beside)?;
    let wanted = State {
        head: sent.head.clone(),
        staged: sent.staged.clone(),
        files: sent.files.clone(),
    };
    match taken.differs(&checkout.git, &wanted)? {
        None => {}
        Some(Difference::Commit) => return different("the commit"),
        Some(Difference::Staged(name) | Difference::File(name)) => {
            return different(&name.map_or_else(|| "a file".to_owned(), |name| name.text()))
        }
    }
    let mut env_files = Vec::new();
    for EnvFile { path: file, sha256 } in &sent.env_files {
        let held = read_still(path, file, worktrees::MAX_COPIED)
            .map_err(|err| format!("couldn't read {file} back: {err}"))?;
        let held = maxhq_transfer::receive::sha256_hex(&held);
        if held != *sha256 {
            return different(file);
        }
        env_files.push(EnvFile {
            path: file.clone(),
            sha256: held,
        });
    }
    for oid in &sent.large {
        let held = digest(&large::place(storage, oid)).map_err(|err| err.to_string())?;
        if held.0 != *oid {
            return different("a file of Git LFS's");
        }
    }
    let State {
        head,
        staged,
        files,
    } = taken.state;
    Ok(WorkState {
        head,
        staged,
        files,
        env_files,
        large: sent.large.clone(),
    })
}

/// Puts what Git LFS keeps as `oid` in its folder, unless it's there.
fn put_large(from: &Path, storage: &Path, oid: &str) -> io::Result<()> {
    if !large::is_oid(oid) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let to = large::place(storage, oid);
    if to.is_file() {
        return Ok(());
    }
    // Everything in that folder goes by what it holds, and stays when the
    // landing fails.
    if digest(from)?.0 != oid {
        return Err(io::Error::other("it isn't what its name says"));
    }
    let folder = to.parent().ok_or(io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(folder)?;
    // In one go, so nothing finds half of it there.
    let part = folder.join(format!(".maxhq-{}", uuid::Uuid::now_v7().simple()));
    let put = std::fs::copy(from, &part).and_then(|_| std::fs::rename(&part, &to));
    if put.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    put
}

/// Writes an ignored file that came along, through no link, and only where
/// there's no file yet. Only its owner reads it, since such files hold keys.
fn put_env(from: &Path, to: &Path, env: &EnvFile) -> io::Result<()> {
    let (folders, name) = env_parts(&env.path)?;
    let mut into = Dir::open(to)?;
    for folder in &folders {
        into.make_dir(folder, 0o755)?;
        into = into.dir(std::slice::from_ref(folder))?;
    }
    if into.kind(&name)?.is_some() {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let mut file = into.open_file(&name, true)?;
    fsmode::set_file_mode(&file, 0o600)?;
    io::copy(&mut File::open(from)?, &mut file)?;
    file.flush()
}

/// The folders and the name in an ignored file's path, when it stays in the
/// worktree and out of git's folder.
fn env_parts(path: &str) -> io::Result<(Vec<String>, String)> {
    let mut parts: Vec<String> = path.split('/').map(str::to_owned).collect();
    let fine = inside(path) && !parts.iter().any(|part| part.eq_ignore_ascii_case(".git"));
    let name = parts.pop().filter(|_| fine);
    Ok((parts, name.ok_or(io::ErrorKind::InvalidInput)?))
}

/// The folder `inside` in the worktree at `path`, when it's there and no
/// link leads to it, or the worktree's top.
fn folder_in(path: &Path, inside: &str) -> PathBuf {
    let parts: Vec<String> = inside.split('/').map(str::to_owned).collect();
    let there = crate::changes::inside(inside)
        && Dir::open(path).is_ok_and(|top| top.dir_by_parts(&parts).is_ok());
    if there {
        path.join(parts.iter().collect::<PathBuf>())
    } else {
        path.to_owned()
    }
}
