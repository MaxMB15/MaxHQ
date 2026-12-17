// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Packing an agent's work on the device it leaves: one git pack with its
//! commits, what's staged and every changed file, then what Git LFS keeps
//! for them, then the ignored files a project's setting sends along. All of
//! it goes in a folder of its own. The checkout is only read: the trees and
//! contents git makes on the way land in that folder too, and no commit,
//! branch, stash or index in the repository changes.

use std::fs::File;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_os::fsmode;
use maxhq_protocol::message::{EntryKind, ManifestEntry};
use maxhq_protocol::work::{EnvFile, WorkPack, WorkState};
use maxhq_protocol::worktrees::ProjectWorktrees;
use maxhq_transfer::{manifest, Walk, MAX_BYTES};
use ring::digest::{Context, SHA256};

use super::checkout::{is_object, Checkout};
use super::look::env_files;
use super::{large, reason, ENV, LARGE, PACK, TOP};
use crate::changes::snapshot::{read_still, State};
use crate::worktrees::MAX_COPIED;

/// How long packing may take. A big repository has many files to read.
const PACK_WITHIN: Duration = Duration::from_secs(10 * 60);

/// What to pack.
pub(crate) struct Ask<'a> {
    /// The agent's folder.
    pub(crate) cwd: &'a Path,
    /// The commits the other device has.
    pub(crate) has: &'a [String],
    /// The ignored files that go along, when the project's setting says so.
    pub(crate) env: Option<&'a ProjectWorktrees>,
    /// The token of the programs you agreed git may run.
    pub(crate) trusted: Option<&'a str>,
    /// Whether it's in the container this runs in.
    pub(crate) boxed: bool,
}

/// Packs the work around an agent's folder into `into`, an empty folder
/// only this user can look in. Returns what's in it and where each file is.
/// It blocks.
pub(super) fn pack(ask: &Ask<'_>, into: &Path) -> Result<(WorkPack, Walk), String> {
    let open =
        Checkout::open(ask.cwd, false, PACK_WITHIN, ask.boxed).map_err(|why| reason(&why))?;
    open.agreed(ask.trusted)?;
    open.head().map_err(|why| reason(&why))?;
    let root = open.tree.root.clone();
    // Git LFS's filter keeps the contents of a changed file it reads, and
    // the repository isn't the place for that now.
    let fresh = into.join("lfs");
    let kept = large::storage(&open, false)?;
    let checkout = Checkout {
        git: open.git.with("lfs.storage", &fresh.to_string_lossy()),
        ..open
    };
    let git = &checkout.git;
    let taken = checkout.reader().take()?;
    let State {
        head,
        staged,
        files,
    } = taken.state.clone();

    let mut wanted = format!("{head}\n{staged}\n{files}\n").into_bytes();
    for id in ask.has.iter().filter(|id| is_object(id)) {
        wanted.extend(format!("^{id}\n").into_bytes());
    }
    let mut packed = Packed::default();
    packed.folder(TOP);
    let objects = into.join("objects.pack");
    let to = File::create(&objects).map_err(failed)?;
    let mut command = git.command([
        "pack-objects",
        "--revs",
        "--thin",
        "--stdout",
        "--delta-base-offset",
        "-q",
    ]);
    taken.hand_to(&mut command);
    if !git.fill(command, wanted.clone(), &to, MAX_BYTES)? {
        return Err(too_big());
    }
    drop(to);
    packed.file(PACK, objects, None)?;

    let mut state = WorkState {
        head,
        staged,
        files,
        ..WorkState::default()
    };
    if fresh.is_dir() || kept.is_dir() {
        let found = large::pointed(&checkout, Some(&taken), &["--stdin"], &wanted)?;
        let mut here = Vec::new();
        for oid in found.into_keys() {
            let at = [&fresh, &kept]
                .map(|storage| large::place(storage, &oid))
                .into_iter()
                .find(|at| at.is_file());
            // One that isn't here never was, and the other device asks the
            // server for it as this one would.
            if let Some(at) = at {
                here.push((oid, at));
            }
        }
        if !here.is_empty() {
            packed.folder(LARGE);
        }
        for (oid, at) in here {
            packed.file(&format!("{LARGE}/{oid}"), at, Some(&oid))?;
            state.large.push(oid);
        }
    }

    let env = match ask.env {
        Some(kept) => env_files(&checkout.reader().ignored()?, &root, kept),
        None => Vec::new(),
    };
    if !env.is_empty() {
        packed.folder(ENV);
    }
    for (at, (path, _)) in env.into_iter().enumerate() {
        // It's copied first, so what's sent is what was read.
        let copy = into.join(format!("env-{at}"));
        read_still(&root, &path, MAX_COPIED)
            .and_then(|bytes| keep(&copy, &bytes))
            .map_err(|err| format!("couldn't read {path}: {err}"))?;
        let sha256 = packed.file(&format!("{ENV}/{at}"), copy, None)?;
        state.env_files.push(EnvFile { path, sha256 });
    }
    manifest::check(&packed.walk.entries).map_err(|failure| failure.message)?;
    let inside = real(ask.cwd)
        .strip_prefix(real(&root))
        .map(|inside| {
            let parts = inside.components();
            let parts = parts.map(|part| part.as_os_str().to_string_lossy().into_owned());
            parts.collect::<Vec<_>>().join("/")
        })
        .unwrap_or_default();
    let pack = WorkPack {
        entries: packed.walk.entries.clone(),
        state,
        inside,
        boxed: ask.boxed,
    };
    Ok((pack, packed.walk))
}

/// The files that go, as a transfer lists them, with where each one is.
struct Packed {
    walk: Walk,
}

impl Default for Packed {
    fn default() -> Self {
        Self {
            walk: Walk {
                name: TOP.to_owned(),
                entries: Vec::new(),
                sources: Vec::new(),
                skipped: Vec::new(),
            },
        }
    }
}

impl Packed {
    fn folder(&mut self, path: &str) {
        self.walk.entries.push(ManifestEntry {
            path: path.to_owned(),
            kind: EntryKind::Dir,
            size: 0,
            executable: false,
            sha256: None,
        });
        self.walk.sources.push(None);
    }

    /// Lists the file `at`, and returns its SHA-256, which has to be
    /// `named` when it goes by that.
    fn file(&mut self, path: &str, at: PathBuf, named: Option<&str>) -> Result<String, String> {
        let (sha256, size) = digest(&at).map_err(failed)?;
        if named.is_some_and(|named| named != sha256) {
            return Err(format!("what Git LFS keeps as {sha256} isn't what it was"));
        }
        self.walk.entries.push(ManifestEntry {
            path: path.to_owned(),
            kind: EntryKind::File,
            size,
            executable: false,
            sha256: Some(sha256.clone()),
        });
        self.walk.sources.push(Some(at));
        Ok(sha256)
    }
}

/// Writes a file that only this user reads.
fn keep(to: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut to = File::create_new(to)?;
    fsmode::set_file_mode(&to, 0o600)?;
    to.write_all(bytes)
}

/// A file's SHA-256 in hex, and its size.
pub(super) fn digest(path: &Path) -> io::Result<(String, u64)> {
    let mut file = File::open(path)?;
    let mut hash = Context::new(&SHA256);
    let mut size = 0;
    let mut buf = vec![0; 256 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            let hash = hash.finish();
            let hex = hash.as_ref().iter().map(|byte| format!("{byte:02x}"));
            return Ok((hex.collect(), size));
        }
        hash.update(&buf[..n]);
        size += n as u64;
    }
}

fn real(path: &Path) -> PathBuf {
    path.canonicalize()
        .map_or_else(|_| path.to_owned(), maxhq_os::path::plain)
}

fn failed(err: io::Error) -> String {
    format!("couldn't pack the work: {err}")
}

fn too_big() -> String {
    format!(
        "the work is more than the {} one move takes",
        maxhq_core::moving::work::size(MAX_BYTES)
    )
}
