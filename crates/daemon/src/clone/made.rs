// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The checkout a move makes, and how MaxHQ tells later that it's that one
//! and nobody used it.
//!
//! Git clones into a folder of the move's own beside the place, named by the
//! move, and only a finished clone moves there. So whatever a stopped clone
//! left is the move's for sure, and a folder that comes there meanwhile is
//! never touched. The finished one keeps a note in its `.git` with the move
//! and what the repository was like. If the move is off after all, only a
//! checkout with that note goes, and only while it's as it was made.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use maxhq_core::bounded;
use maxhq_protocol::ids::IdempotencyKey;
use serde::{Deserialize, Serialize};

use crate::clean_up::hold;
use crate::guest::worktree;

/// The note's name in `.git`.
const NOTE: &str = "maxhq-move";

/// How long git may take to say what a checkout is like.
const LOOK_WITHIN: Duration = Duration::from_secs(60);

/// The most bytes git may say about one.
const LOOK_BYTES: usize = 16 * 1024 * 1024;

/// What a clone that a move makes is, besides a clone.
#[derive(Clone, Debug)]
pub struct ForMove {
    /// The move.
    pub key: IdempotencyKey,
    /// Set when git clones from what the other device sent.
    pub sent: Option<Sent>,
}

/// Where code another device sent belongs.
#[derive(Clone, Debug)]
pub struct Sent {
    /// The project's remote, if it has one, which the checkout follows.
    pub remote: Option<String>,
    /// Whether the branches that came are the remote's. Otherwise they're
    /// only on that device, and nothing here may say they were pushed.
    pub pushed: bool,
}

/// What a checkout was like when it was made.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Note {
    key: IdempotencyKey,
    /// Stands for its config, its branches and the commits they're on.
    state: String,
}

/// Where the move `key` clones what goes to `folder`.
pub fn staging(folder: &Path, key: IdempotencyKey) -> PathBuf {
    folder.with_file_name(format!(".maxhq-move-{key}"))
}

/// Finishes the clone in `staged` and moves it to `folder`, unless something
/// came there meanwhile.
pub fn land(staged: &Path, folder: &Path, made: &ForMove) -> Result<(), String> {
    if let Some(sent) = &made.sent {
        follow(staged, sent)?;
    }
    let note = Note {
        key: made.key,
        state: state(staged)?,
    };
    let note = serde_json::to_vec(&note).map_err(|err| err.to_string())?;
    fs::write(staged.join(".git").join(NOTE), note)
        .map_err(|err| format!("Couldn't write in {}: {err}", staged.display()))?;
    free(folder)?;
    fs::rename(staged, folder).map_err(|err| format!("Couldn't make {}: {err}", folder.display()))
}

/// Refuses a `folder` where something came since you said yes.
pub fn free(folder: &Path) -> Result<(), String> {
    if taken(folder) {
        return Err(format!(
            "{} came there meanwhile, and MaxHQ leaves it as it is.",
            folder.display()
        ));
    }
    Ok(())
}

/// Whether there's anything at `folder`, or that can't be told.
pub fn taken(folder: &Path) -> bool {
    !matches!(fs::symlink_metadata(folder), Err(err) if err.kind() == io::ErrorKind::NotFound)
}

/// Has a checkout that was cloned from what another device sent follow the
/// project's own remote, if it has one. Branches that aren't on that stay
/// here as the checkout's own.
fn follow(checkout: &Path, sent: &Sent) -> Result<(), String> {
    if let (Some(remote), true) = (&sent.remote, sent.pushed) {
        git(checkout, &["remote", "set-url", "--", "origin", remote])?;
        return Ok(());
    }
    let listed = git(
        checkout,
        &[
            "for-each-ref",
            "--format=%(refname:lstrip=3)",
            "refs/remotes/origin",
        ],
    )?;
    let here = git(
        checkout,
        &["for-each-ref", "--format=%(refname)", "refs/heads"],
    )?;
    for branch in listed.lines().filter(|branch| *branch != "HEAD") {
        if here
            .lines()
            .any(|name| name == format!("refs/heads/{branch}"))
        {
            continue;
        }
        let from = format!("refs/remotes/origin/{branch}");
        git(checkout, &["branch", "--no-track", "--", branch, &from])?;
    }
    git(checkout, &["remote", "remove", "origin"])?;
    if let Some(remote) = &sent.remote {
        git(checkout, &["remote", "add", "--", "origin", remote])?;
    }
    Ok(())
}

/// Forgets that a checkout was made for a move, once its agent is in it.
pub fn keep(folder: &Path) {
    let _ = fs::remove_file(folder.join(".git").join(NOTE));
}

/// Whether the checkout in `folder` is the one the move `key` made.
pub fn is_by(folder: &Path, key: IdempotencyKey) -> bool {
    note(folder).is_some_and(|note| note.key == key)
}

fn note(folder: &Path) -> Option<Note> {
    let read = fs::read(folder.join(".git").join(NOTE)).ok()?;
    serde_json::from_slice(&read).ok()
}

/// Why the checkout in `folder` was used since the move made it, or none
/// when it's as it was. Whatever can't be told counts as used.
pub fn used(folder: &Path) -> Option<String> {
    let Some(note) = note(folder) else {
        return Some("MaxHQ can't tell any more that it made it.".to_owned());
    };
    // Its config is compared before git reads it.
    match state(folder) {
        Ok(state) if state == note.state => {}
        Ok(_) => return Some("Its commits, branches or settings changed since.".to_owned()),
        Err(reason) => return Some(format!("Git can't say what's in it: {reason}")),
    }
    // Work that landed in one and that no agent got is held, and is still
    // on the device it came from.
    if !hold::only_half_made(&folder.join(".git")) {
        return Some("It has worktrees.".to_owned());
    }
    let all = [
        "status",
        "--porcelain",
        "--ignored",
        "--untracked-files=all",
    ];
    match git(folder, &all) {
        Ok(changes) if changes.is_empty() => None,
        Ok(_) => Some("It has files that changed or are new.".to_owned()),
        Err(reason) => Some(format!("Git can't say what's in it: {reason}")),
    }
}

/// Takes the checkout in `folder` away, which the move `key` made. It moves
/// aside first, so nothing is left half gone under its own name.
pub fn remove(folder: &Path, key: IdempotencyKey) -> Result<(), String> {
    let aside = staging(folder, key);
    fs::rename(folder, &aside)
        .map_err(|err| format!("Couldn't remove {}: {err}", folder.display()))?;
    clear(folder, key)
}

/// Removes what the move `key` left beside `folder`.
pub fn clear(folder: &Path, key: IdempotencyKey) -> Result<(), String> {
    let staged = staging(folder, key);
    match maxhq_transfer::remove_tree(&staged) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => {
            Err(format!("Couldn't remove {}: {err}", staged.display()))
        }
        _ => Ok(()),
    }
}

/// What stands for a checkout's config, its branches and their commits. The
/// config is read as bytes first, so git only runs with one that's known.
fn state(checkout: &Path) -> Result<String, String> {
    let config = fs::read(checkout.join(".git").join("config")).map_err(|err| err.to_string())?;
    let head = fs::read(checkout.join(".git").join("HEAD")).map_err(|err| err.to_string())?;
    let refs = git(
        checkout,
        &["for-each-ref", "--format=%(refname) %(objectname)"],
    )?;
    // These go with the worktrees that are held, which count apart.
    let kept = format!("{}/", hold::KEPT_REFS);
    let refs = refs.lines().filter(|line| !line.starts_with(&kept));
    let refs = refs.collect::<Vec<_>>().join("\n");
    let parts = [&config[..], &head[..], refs.as_bytes()];
    let all: Vec<u8> = parts
        .iter()
        .flat_map(|part| {
            let len = u64::try_from(part.len()).unwrap_or(u64::MAX).to_le_bytes();
            len.into_iter().chain(part.iter().copied())
        })
        .collect();
    Ok(maxhq_transfer::receive::sha256_hex(&all))
}

/// What git says in `checkout`, with nothing in the repository run.
fn git(checkout: &Path, args: &[&str]) -> Result<String, String> {
    let mut command: Command = worktree::git(None);
    command.arg("-C").arg(checkout);
    crate::changes::keep_safe(&mut command);
    command.args(args).env("GIT_OPTIONAL_LOCKS", "0");
    let until = Instant::now() + LOOK_WITHIN;
    let ran = bounded::run(command, None, LOOK_BYTES, until).map_err(|err| err.to_string())?;
    if !ran.ok {
        return Err(super::redact(ran.stderr.trim()));
    }
    Ok(String::from_utf8_lossy(&ran.stdout).trim_end().to_owned())
}
