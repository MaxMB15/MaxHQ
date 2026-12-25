// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A file a download fetches in one piece or several: into a `.part` file
//! beside where it goes, carrying on from what's there, checked against its
//! size and SHA-256 and only then renamed into place. A file that doesn't
//! match is deleted, so the next try starts clean.

use std::path::{Path, PathBuf};

use crate::{resume, Kind, Progress};

/// What a device keeps free beyond a download, so the disk never fills.
pub const HEADROOM: u64 = 2 << 30;

/// One file to fetch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Wanted {
    /// Where it comes from.
    pub url: String,
    /// Where it goes once checked.
    pub path: PathBuf,
    /// Its size in bytes.
    pub size: u64,
    /// Its SHA-256, in hex.
    pub sha256: String,
}

impl Wanted {
    /// The file it's written to until it's checked.
    pub fn part(&self) -> PathBuf {
        part(&self.path)
    }
}

/// The `.part` file beside `path`.
pub fn part(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".part");
    path.with_file_name(name)
}

/// The bytes already in the `.part` file, or 0.
pub fn have(wanted: &Wanted) -> u64 {
    std::fs::metadata(wanted.part()).map_or(0, |meta| meta.len())
}

/// Whether the disk has room for the rest of a download and the headroom.
pub fn room(free: u64, wanted: &Wanted, have: u64) -> Result<(), String> {
    let needs = wanted.size.saturating_sub(have) + HEADROOM;
    if free >= needs {
        return Ok(());
    }
    Err(format!(
        "There isn't room for it: it needs {} free and the disk has {}.",
        gigabytes(needs),
        gigabytes(free)
    ))
}

fn gigabytes(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1e9)
}

/// Downloads `wanted`, carrying on from its `.part` file, checks it and
/// renames it into place. A file that doesn't match its checksum is
/// deleted. Dropping the future pauses it.
pub async fn fetch(
    client: &reqwest::Client,
    wanted: &Wanted,
    progress: Progress<'_>,
) -> Result<(), String> {
    if let Some(dir) = wanted.path.parent() {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|err| format!("couldn't make {}: {err}", dir.display()))?;
    }
    let part = wanted.part();
    let got = resume(
        client,
        &wanted.url,
        &part,
        Some(wanted.size),
        Kind::Model,
        progress,
    )
    .await?;
    if got.size != wanted.size || got.sha256 != wanted.sha256 {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(if got.size == wanted.size {
            "The download didn't match its checksum, so it was deleted. Try again.".to_owned()
        } else {
            format!(
                "The download was {} bytes, not {}, so it was deleted. Try again.",
                got.size, wanted.size
            )
        });
    }
    tokio::fs::rename(&part, &wanted.path)
        .await
        .map_err(|err| format!("couldn't put the download in place: {err}"))
}
