// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files git ignores in a worktree: which of them a build made, which
//! the main checkout has as well, and which would be lost with it.
//!
//! A build folder isn't taken at its name. Agents keep notes, pictures and
//! whole checkouts in `target/`, beside what cargo made there, so only the
//! parts that carry cargo's own marks count as a build's.

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use maxhq_protocol::clean_up::{CleanUpReason, MAX_CLEAN_UP_NAMES};
use maxhq_transfer::folder_bytes;

use crate::changes::git::Git;
use crate::worktrees::there;

/// The most ignored files and folders looked at in one worktree.
const MAX_ENTRIES: usize = 20_000;

/// The largest file compared with the main checkout's.
const MAX_COMPARED: u64 = 4 * 1024 * 1024;

/// What cargo keeps at the top of a target folder, besides its profiles.
const CARGO_TOP: [&str; 5] = [
    "CACHEDIR.TAG",
    ".rustc_info.json",
    ".rustdoc_fingerprint.json",
    ".future-incompat-report.json",
    ".cargo-lock",
];

/// What a cargo profile's folder, such as `debug`, holds.
const CARGO_PROFILE: [&str; 3] = [".fingerprint", "deps", "incremental"];

/// Folders a tool makes again by itself, whatever is in them.
const MADE_AGAIN: [&str; 24] = [
    "node_modules",
    "dist",
    "build",
    "out",
    "coverage",
    "test-results",
    "playwright-report",
    ".next",
    ".turbo",
    ".vite",
    ".expo",
    ".gradle",
    ".kotlin",
    ".build",
    ".swiftpm",
    ".cache",
    ".venv",
    "Pods",
    "DerivedData",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".stryker-tmp",
];

/// Of those, the ones a tool fetches repositories of others into, so finding
/// one there says nothing. The rest is searched for one.
const FETCHED_INTO: [&str; 6] = [
    "node_modules",
    ".build",
    ".swiftpm",
    ".gradle",
    "Pods",
    "DerivedData",
];

/// Of those, the ones large enough to clear on their own.
const CLEARED: [&str; 5] = ["node_modules", ".next", ".turbo", ".gradle", "DerivedData"];

/// How far down an unknown folder is searched for a repository, and for
/// what the main checkout doesn't have.
const MAX_DEPTH: usize = 16;

/// The most of its files and folders looked at.
const MAX_WALKED: usize = 50_000;

/// What the ignored files of a worktree came to.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Leftovers {
    /// The parts a build made that can go on their own.
    pub(super) builds: Vec<PathBuf>,
    /// The files and folders that would be lost, from the worktree's top.
    pub(super) lost: Vec<String>,
    /// The folders that hold a repository of their own, which may have
    /// commits nobody else has.
    pub(super) holds: Vec<String>,
}

impl Leftovers {
    /// Reads them in the worktree at `tree`, whose main checkout is `repo`.
    /// This blocks.
    pub(super) fn read(git: &Git<'_>, tree: &Path, repo: &Path) -> Result<Self, String> {
        let listed = git.surely([
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "--no-empty-directory",
            "-z",
        ])?;
        let mut found = Self::default();
        let names = listed
            .split(|&byte| byte == 0)
            .filter(|name| !name.is_empty());
        for (at, name) in names.enumerate() {
            if at == MAX_ENTRIES {
                return Err("it has too many ignored files to look at".to_owned());
            }
            let name = std::str::from_utf8(name)
                .map_err(|_| "an ignored file's name can't be read".to_owned())?
                .trim_end_matches('/');
            found
                .take(&tree.join(name), &repo.join(name), name)
                .map_err(|err| format!("{name} couldn't be read: {err}"))?;
        }
        Ok(found)
    }

    /// Takes in the ignored file or folder at `path`, called `name` from the
    /// worktree's top. The main checkout has its own at `main`, if any.
    fn take(&mut self, path: &Path, main: &Path, name: &str) -> io::Result<()> {
        let meta = match path.symlink_metadata() {
            Ok(meta) => meta,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err),
        };
        // Only the link goes, and what it points at stays.
        if meta.is_symlink() {
            return Ok(());
        }
        if !meta.is_dir() {
            if !made_again(name) && !same(path, main) {
                self.lost.push(name.to_owned());
            }
            return Ok(());
        }
        let last = name.rsplit('/').next().unwrap_or(name);
        if is_target(path, last) {
            let parts = cargo_parts(path)?;
            self.builds.extend(parts.made);
            for rest in parts.rest {
                self.unknown(
                    &path.join(&rest),
                    &main.join(&rest),
                    format!("{name}/{rest}"),
                )?;
            }
        } else if name.split('/').any(|part| MADE_AGAIN.contains(&part)) {
            if !FETCHED_INTO.contains(&last) && matches!(walk(path, main)?, Walk::Repository) {
                self.holds.push(format!("{name}/"));
            } else if CLEARED.contains(&last) {
                self.builds.push(path.to_owned());
            }
        } else {
            self.unknown(path, main, name.to_owned())?;
        }
        Ok(())
    }

    /// Takes in something no tool is known to make. What the main checkout
    /// has too, a build made in both.
    fn unknown(&mut self, path: &Path, main: &Path, name: String) -> io::Result<()> {
        if path.symlink_metadata()?.is_dir() {
            match walk(path, main)? {
                Walk::Repository => self.holds.push(format!("{name}/")),
                Walk::InBoth => {}
                Walk::More => self.lost.push(format!("{name}/")),
            }
        } else if !same(path, main) {
            self.lost.push(name);
        }
        Ok(())
    }

    /// The reasons these files give to look before the worktree goes.
    pub(super) fn reasons(&self) -> Vec<CleanUpReason> {
        let first = |names: &[String]| -> Vec<String> {
            names.iter().take(MAX_CLEAN_UP_NAMES).cloned().collect()
        };
        let holds = (!self.holds.is_empty()).then(|| CleanUpReason::Holds {
            names: first(&self.holds),
        });
        let lost = (!self.lost.is_empty()).then(|| CleanUpReason::IgnoredFiles {
            names: first(&self.lost),
            more: u32::try_from(self.lost.len().saturating_sub(MAX_CLEAN_UP_NAMES))
                .unwrap_or(u32::MAX),
        });
        holds.into_iter().chain(lost).collect()
    }
}

/// What's in a folder that no tool is known to make.
enum Walk {
    /// A repository of its own.
    Repository,
    /// Nothing the same folder in the main checkout doesn't have by name.
    InBoth,
    /// Something it doesn't have.
    More,
}

/// Walks the folder at `path` beside the main checkout's at `main`, without
/// following a link. A part that can't be read, or that's too deep or too
/// much to look through, is an error, since a repository may be in it.
fn walk(path: &Path, main: &Path) -> io::Result<Walk> {
    let too_much = || io::Error::other("there's too much in it to look through");
    let mut left = vec![(path.to_owned(), main.to_owned(), 0)];
    let mut walked = 0;
    let mut more = !main.is_dir();
    while let Some((dir, beside, depth)) = left.pop() {
        if there(&dir.join(".git"))? {
            return Ok(Walk::Repository);
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            walked += 1;
            if walked > MAX_WALKED {
                return Err(too_much());
            }
            let twin = beside.join(entry.file_name());
            more |= twin.symlink_metadata().is_err();
            if entry.file_type()?.is_dir() {
                if depth == MAX_DEPTH {
                    return Err(too_much());
                }
                left.push((entry.path(), twin, depth + 1));
            }
        }
    }
    Ok(if more { Walk::More } else { Walk::InBoth })
}

/// Clears `builds`, the parts a build made in the worktree at `tree`, and
/// gives the bytes they took. The worktree keeps the time it last changed,
/// since clearing it isn't work in it.
pub(super) fn clear(tree: &Path, builds: &[PathBuf]) -> Result<u64, String> {
    let changed = tree.metadata().and_then(|meta| meta.modified());
    let mut bytes = 0;
    let mut failed = None;
    for part in builds {
        let size = folder_bytes(part).unwrap_or(0);
        let gone = match part.symlink_metadata() {
            Ok(meta) if meta.is_dir() => maxhq_transfer::remove_tree(part),
            Ok(_) => fs::remove_file(part),
            Err(err) => Err(err),
        };
        match gone {
            Ok(()) => bytes += size,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => failed = Some(format!("{} couldn't be cleared: {err}.", part.display())),
        }
    }
    if let Ok(changed) = changed {
        let _ = maxhq_os::fsmode::set_modified(tree, changed);
    }
    failed.map_or(Ok(bytes), Err)
}

/// Whether the folder at `path` called `name` is one cargo builds in.
fn is_target(path: &Path, name: &str) -> bool {
    name == "target"
        || (path.join("CACHEDIR.TAG").is_file() && path.join(".rustc_info.json").is_file())
}

/// Whether a tool makes the file at `name` again by itself.
fn made_again(name: &str) -> bool {
    let mut parts = name.rsplit('/');
    let last = parts.next().unwrap_or(name);
    matches!(last, ".DS_Store" | ".eslintcache" | "next-env.d.ts")
        || [".tsbuildinfo", ".pyc"]
            .iter()
            .any(|end| last.ends_with(end))
        || parts.any(|part| MADE_AGAIN.contains(&part))
}

/// Whether the file at `one` holds what the one at `other` does. One that's
/// too large or can't be read doesn't.
fn same(one: &Path, other: &Path) -> bool {
    let read = |path: &Path| -> io::Result<Vec<u8>> {
        let meta = path.symlink_metadata()?;
        if !meta.is_file() || meta.len() > MAX_COMPARED {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut bytes = Vec::new();
        fs::File::open(path)?
            .take(MAX_COMPARED + 1)
            .read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    matches!((read(one), read(other)), (Ok(one), Ok(other)) if one == other)
}

/// A target folder's parts.
struct CargoParts {
    /// The ones cargo made.
    made: Vec<PathBuf>,
    /// The names of the others.
    rest: Vec<String>,
}

/// Tells cargo's own parts of the folder at `target` from the rest.
fn cargo_parts(target: &Path) -> io::Result<CargoParts> {
    let mut parts = CargoParts {
        made: Vec::new(),
        rest: Vec::new(),
    };
    for entry in fs::read_dir(target)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        let kind = entry.file_type()?;
        let cargos = if kind.is_dir() {
            is_profile(&path) || is_platform(&path)? || is_empty(&path)?
        } else {
            kind.is_file() && (CARGO_TOP.contains(&name.as_str()) || name == ".DS_Store")
        };
        if cargos {
            parts.made.push(path);
        } else {
            parts.rest.push(name);
        }
    }
    parts.rest.sort_unstable();
    Ok(parts)
}

/// Whether `dir` is a profile's folder, such as `debug`, by what cargo keeps
/// in one.
fn is_profile(dir: &Path) -> bool {
    CARGO_PROFILE.iter().any(|name| dir.join(name).is_dir()) && dir.join(".cargo-lock").is_file()
}

/// Whether `dir` is a platform's folder, such as `aarch64-apple-darwin`,
/// which holds nothing but profiles.
fn is_platform(dir: &Path) -> io::Result<bool> {
    let mut any = false;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            if !is_profile(&entry.path()) {
                return Ok(false);
            }
            any = true;
        } else if !CARGO_TOP.iter().any(|name| entry.file_name() == **name) {
            return Ok(false);
        }
    }
    Ok(any)
}

fn is_empty(dir: &Path) -> io::Result<bool> {
    Ok(fs::read_dir(dir)?.next().is_none())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    fn profile(dir: &Path) {
        fs::create_dir_all(dir.join(".fingerprint/app-1")).unwrap();
        fs::write(dir.join(".cargo-lock"), "").unwrap();
        fs::write(dir.join("app"), "a program").unwrap();
    }

    fn names(mut paths: Vec<PathBuf>) -> Vec<String> {
        paths.sort();
        paths
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn only_what_carries_cargos_marks_is_cargos() {
        let temp = TempDir::new();
        let target = temp.path().join("target");
        profile(&target.join("debug"));
        profile(&target.join("aarch64-apple-darwin/release"));
        fs::write(target.join("CACHEDIR.TAG"), "Signature").unwrap();
        // What people and agents put there.
        fs::create_dir_all(target.join("notes")).unwrap();
        fs::write(target.join("notes/plan.md"), "keep me").unwrap();
        fs::write(target.join("lint.log"), "keep me").unwrap();
        // One that only looks like a profile by its name.
        fs::create_dir_all(target.join("release")).unwrap();
        fs::write(target.join("release/report.pdf"), "keep me").unwrap();
        // A platform's folder with something else in it isn't only cargo's.
        profile(&target.join("x86_64-unknown-linux-gnu/debug"));
        fs::create_dir_all(target.join("x86_64-unknown-linux-gnu/shots")).unwrap();

        let parts = cargo_parts(&target).unwrap();
        assert_eq!(
            names(parts.made),
            ["CACHEDIR.TAG", "aarch64-apple-darwin", "debug"]
        );
        assert_eq!(
            parts.rest,
            ["lint.log", "notes", "release", "x86_64-unknown-linux-gnu"]
        );
    }
}
