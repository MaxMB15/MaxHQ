// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A project's code, on its way to a device that can't reach a remote that
//! has it. It goes as one git bundle over MaxHQ's own link, in parts, and
//! nothing is pushed anywhere.
//!
//! The bundle holds what a clone of the project's remote would: the
//! branches the checkout last saw there, under their own names. Commits that
//! aren't pushed and changes that aren't committed are the agent's work
//! rather than the project, so they aren't in it. With no remote, or one that
//! has nothing the agent works on, it's the checkout's own branches, every
//! commit on them included.
//!
//! An agent can write the repository's config, so git never packs in it. It
//! packs in an empty repository of MaxHQ's own that reads the other's
//! objects.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use maxhq_core::bounded;
use maxhq_core::git::{find_checkout, head_branch};
use maxhq_protocol::making::ProjectLook;
use maxhq_protocol::message::ManifestEntry;
use maxhq_transfer::{walk, Walk};

use crate::guest::worktree;

/// The bundle's name, the only file that goes.
pub(super) const BUNDLE: &str = "project.bundle";

/// How long reading what there is may take.
const LOOK_WITHIN: Duration = Duration::from_secs(8);
/// How long packing it may take.
const PACK_WITHIN: Duration = Duration::from_secs(20 * 60);
/// The most bytes a list of branches or files takes.
const MAX_LIST: usize = 32 * 1024 * 1024;

/// The branches a repository most likely starts on, when it doesn't say.
const LIKELY: &[&str] = &["main", "master", "dev", "develop", "trunk"];

/// Git in a repository an agent can write.
struct Git<'a> {
    dir: &'a Path,
    until: Instant,
}

impl Git<'_> {
    fn run(&self, args: &[&str], input: Option<Vec<u8>>) -> Result<String, String> {
        let mut command: Command = worktree::git(None);
        command.arg("-C").arg(self.dir);
        crate::changes::keep_safe(&mut command);
        command.args(args).env("GIT_OPTIONAL_LOCKS", "0");
        let ran = bounded::run(command, input, MAX_LIST, self.until)
            .map_err(|err| format!("git couldn't read the project: {err}"))?;
        if !ran.ok {
            let said = crate::clone::redact(ran.stderr.trim());
            return Err(format!("git couldn't read the project: {said}"));
        }
        Ok(String::from_utf8_lossy(&ran.stdout).trim_end().to_owned())
    }
}

/// What this device knows of the project in `cwd`, for another that has to
/// make a place for it. Only what it can tell soon.
pub(super) fn look(cwd: &Path, mut known: ProjectLook) -> ProjectLook {
    let Some(checkout) = find_checkout(cwd) else {
        return known;
    };
    let git = Git {
        dir: &checkout.root,
        until: Instant::now() + LOOK_WITHIN,
    };
    known.sends = git.run(&["rev-parse", "--verify", "HEAD"], None).is_ok()
        && git
            .run(&["rev-parse", "--is-shallow-repository"], None)
            .is_ok_and(|shallow| shallow == "false");
    (known.bytes, known.files) = size(&git).unzip();
    if let Ok(sent) = branches(&git, &checkout) {
        known.unpushed = !sent.pushed;
        known.starts = Some(sent.first);
    }
    known
}

/// About how many bytes a checkout takes: what git keeps and the files, and
/// how many of those are the files.
fn size(git: &Git<'_>) -> Option<(u64, u64)> {
    let counted = git.run(&["count-objects", "-v"], None).ok()?;
    let kib = |name: &str| {
        let line = counted.lines().find_map(|line| line.strip_prefix(name))?;
        line.trim().parse::<u64>().ok()
    };
    let kept = kib("size:")?.saturating_add(kib("size-pack:")?);
    let files = git
        .run(&["ls-tree", "-r", "-l", "--full-tree", "HEAD"], None)
        .ok()?;
    // Each line is the mode, the type, the object and its size, then a tab
    // and the path.
    let files = files
        .lines()
        .filter_map(|line| {
            line.split('\t')
                .next()?
                .split_whitespace()
                .nth(3)?
                .parse()
                .ok()
        })
        .fold(0, u64::saturating_add);
    Some((kept.saturating_mul(1024).saturating_add(files), files))
}

/// Packs the code of the project in `cwd` into a file in `into`, which is
/// the move's own folder.
pub(super) fn pack(cwd: &Path, into: &Path) -> Result<Walk, String> {
    let checkout = find_checkout(cwd).ok_or("The agent's folder isn't in a git repository.")?;
    let until = Instant::now() + PACK_WITHIN;
    let git = Git {
        dir: &checkout.root,
        until,
    };
    if git.run(&["rev-parse", "--is-shallow-repository"], None)? != "false" {
        return Err(
            "The copy of the project there holds only part of its history, so it can't be sent. \
             Run git fetch --unshallow in it first."
                .to_owned(),
        );
    }
    let objects = git.run(
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "objects",
        ],
        None,
    )?;
    let format = git.run(&["rev-parse", "--show-object-format"], None)?;
    let Sent {
        branches, first, ..
    } = branches(&git, &checkout)?;

    let failed = |err: std::io::Error| format!("couldn't pack the project: {err}");
    let own = into.join("repo.git");
    fs::create_dir_all(&own).map_err(failed)?;
    let fresh = Git { dir: &own, until };
    let object_format = format!("--object-format={format}");
    let made = ["init", "--quiet", "--bare", "--template=", &object_format];
    // It isn't a repository yet, which the safe options don't mind.
    fresh.run(&made, None)?;
    let info = own.join("objects").join("info");
    fs::create_dir_all(&info).map_err(failed)?;
    fs::write(info.join("alternates"), format!("{objects}\n")).map_err(failed)?;
    let wanted: String = branches
        .iter()
        .map(|(name, commit)| format!("create refs/heads/{name}\0{commit}\0"))
        .collect();
    let bare = format!("--git-dir={}", own.display());
    let with = |args: &[&str]| -> Vec<String> {
        std::iter::once(bare.clone())
            .chain(args.iter().map(|arg| (*arg).to_owned()))
            .collect()
    };
    let run = |args: &[&str], input: Option<Vec<u8>>| {
        let args = with(args);
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        fresh.run(&args, input)
    };
    run(&["update-ref", "--stdin", "-z"], Some(wanted.into_bytes()))?;
    run(
        &["symbolic-ref", "HEAD", &format!("refs/heads/{first}")],
        None,
    )?;
    let out = into.join("out");
    fs::create_dir_all(&out).map_err(failed)?;
    let bundle = out.join(BUNDLE);
    let to = bundle.to_string_lossy();
    run(
        &["bundle", "create", "--quiet", &to, "--branches", "HEAD"],
        None,
    )?;
    walk(&bundle).map_err(|failure| format!("The project can't be sent: {}", failure.message))
}

/// The code that goes.
struct Sent {
    /// The branches, each with its commit.
    branches: Vec<(String, String)>,
    /// The one a checkout starts on.
    first: String,
    /// Whether they're what the remote has, rather than the checkout's own.
    pushed: bool,
}

/// Whether any of what's checked out builds on is on the remote, as far as
/// the checkout knows. Two histories share a commit only if they share one
/// nothing comes before.
fn is_pushed(git: &Git<'_>) -> Result<bool, String> {
    let roots = |not: &[&str]| {
        let args = ["rev-list", "--max-parents=0", "HEAD"];
        git.run(&[&args, not].concat(), None)
    };
    Ok(roots(&[])? != roots(&["--not", "--remotes=origin"])?)
}

fn branches(git: &Git<'_>, checkout: &maxhq_core::git::Checkout) -> Result<Sent, String> {
    let list = |under: &str| -> Result<Vec<(String, String)>, String> {
        let listed = git.run(
            &[
                "for-each-ref",
                "--format=%(refname)%00%(objectname)%00%(symref)",
                under,
            ],
            None,
        )?;
        let prefix = format!("{under}/");
        Ok(listed
            .lines()
            .filter_map(|line| {
                let mut parts = line.split('\0');
                let (name, commit) = (parts.next()?, parts.next()?);
                let plain = parts.next().is_none_or(str::is_empty);
                let name = name.strip_prefix(&prefix).filter(|_| plain)?;
                Some((name.to_owned(), commit.to_owned()))
            })
            .collect())
    };
    let pushed = checkout.remote.is_some() && is_pushed(git)?;
    let (branches, starts) = if !pushed {
        (list("refs/heads")?, head_branch(&checkout.root))
    } else {
        let head = git.run(
            &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
            None,
        );
        let head = head
            .ok()
            .and_then(|head| head.strip_prefix("refs/remotes/origin/").map(str::to_owned));
        (list("refs/remotes/origin")?, head)
    };
    let there = |name: &str| branches.iter().any(|(branch, _)| branch == name);
    let first = starts
        .filter(|name| there(name))
        .or_else(|| {
            LIKELY
                .iter()
                .find(|name| there(name))
                .map(|name| (*name).to_owned())
        })
        .or_else(|| branches.first().map(|(name, _)| name.clone()))
        .ok_or("The project has no commits yet, so there's nothing to send.")?;
    Ok(Sent {
        branches,
        first,
        pushed,
    })
}

/// Where the bundle lands once all of it came, if `entries` are that and
/// nothing else.
pub(super) fn landing(dir: &Path, entries: &[ManifestEntry]) -> Result<PathBuf, String> {
    match entries {
        [entry] if entry.path == BUNDLE => Ok(dir.join(BUNDLE)),
        _ => Err("What the other device sends isn't a project's code.".to_owned()),
    }
}
