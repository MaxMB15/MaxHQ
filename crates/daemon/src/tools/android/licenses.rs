// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The licenses you accepted, in a file of maxd's: each one's ID, the
//! SHA-256 of the text you read and the day you accepted it.
//!
//! The file is `licenses.json`. A maxd from before US spelling kept it as
//! [`EARLIER`], so that one is read while the new one isn't there yet, and
//! the first license you accept writes both lists to the new file. The
//! old file is left where it is.

use std::path::{Path, PathBuf};

use maxhq_core::fs::{write_atomic, Atomic};
use serde::{Deserialize, Serialize};
use tracing::warn;

/// The record's file name.
pub const FILE: &str = "licenses.json";

/// The record's file name before US spelling, read while [`FILE`] isn't
/// there yet.
pub const EARLIER: &str = "licences.json";

/// One license you accepted.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Accepted {
    /// The license's ID, such as `android-sdk-license`.
    pub id: String,
    /// The SHA-256 of the text you accepted, in lowercase hex.
    pub text_sha256: String,
    /// The day you accepted it, as `YYYY-MM-DD`.
    pub accepted_on: String,
}

/// Whether `accepted` holds the license `id` with the text `text_sha256`.
pub fn holds(accepted: &[Accepted], id: &str, text_sha256: &str) -> bool {
    accepted
        .iter()
        .any(|license| license.id == id && license.text_sha256 == text_sha256)
}

/// The record file.
#[derive(Clone, Debug)]
pub struct Licenses {
    path: PathBuf,
}

impl Licenses {
    /// The record at `path`, or at [`EARLIER`] beside it while `path`
    /// isn't there yet.
    pub fn at(path: PathBuf) -> Self {
        Self { path }
    }

    /// Every license you accepted. A missing file holds none, and so does
    /// one that doesn't read, so nothing is accepted that you didn't.
    pub fn read(&self) -> Vec<Accepted> {
        match read_at(&self.path) {
            Some(accepted) => accepted,
            None => self
                .earlier()
                .and_then(|earlier| read_at(&earlier))
                .unwrap_or_default(),
        }
    }

    /// Records that you accepted the license `id` with the text
    /// `text_sha256` today.
    pub fn accept(&self, id: &str, text_sha256: &str) -> std::io::Result<()> {
        let mut accepted = self.read();
        if holds(&accepted, id, text_sha256) {
            return Ok(());
        }
        accepted.push(Accepted {
            id: id.to_owned(),
            text_sha256: text_sha256.to_owned(),
            accepted_on: jiff::Zoned::now().date().to_string(),
        });
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let bytes = serde_json::to_vec_pretty(&accepted).map_err(std::io::Error::other)?;
        write_atomic(&self.path, &bytes, Atomic::PRIVATE)
    }

    /// The file a maxd from before US spelling kept beside this one.
    fn earlier(&self) -> Option<PathBuf> {
        let earlier = self.path.with_file_name(EARLIER);
        (earlier != self.path).then_some(earlier)
    }
}

/// The licenses in the file at `path`: `None` when there's no file, and
/// none when it doesn't read.
fn read_at(path: &Path) -> Option<Vec<Accepted>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return None,
        Err(err) => {
            warn!(%err, "couldn't read the accepted licenses");
            return Some(Vec::new());
        }
    };
    Some(serde_json::from_slice(&bytes).unwrap_or_else(|err| {
        warn!(%err, "the accepted licenses don't read");
        Vec::new()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    fn accepted(id: &str) -> Accepted {
        Accepted {
            id: id.to_owned(),
            text_sha256: "ab12".to_owned(),
            accepted_on: "2026-11-30".to_owned(),
        }
    }

    #[test]
    fn the_record_from_before_us_spelling_reads_until_the_new_one_is_written() {
        let dir = TempDir::new();
        let earlier = dir.path().join(EARLIER);
        let before = vec![accepted("android-sdk-license")];
        std::fs::write(&earlier, serde_json::to_vec(&before).unwrap()).unwrap();
        let record = Licenses::at(dir.path().join(FILE));

        assert_eq!(record.read(), before);
        assert!(holds(&record.read(), "android-sdk-license", "ab12"));

        record
            .accept("android-sdk-preview-license", "cd34")
            .unwrap();
        let now = record.read();
        let ids: Vec<&str> = now.iter().map(|license| license.id.as_str()).collect();
        assert_eq!(ids, ["android-sdk-license", "android-sdk-preview-license"]);
        // The new file holds both, and the old one is left as it was.
        let written: Vec<Accepted> =
            serde_json::from_slice(&std::fs::read(dir.path().join(FILE)).unwrap()).unwrap();
        assert_eq!(written, now);
        let left: Vec<Accepted> =
            serde_json::from_slice(&std::fs::read(&earlier).unwrap()).unwrap();
        assert_eq!(left, before);
    }

    #[test]
    fn the_new_record_wins_once_it_is_there() {
        let dir = TempDir::new();
        std::fs::write(
            dir.path().join(EARLIER),
            serde_json::to_vec(&[accepted("old")]).unwrap(),
        )
        .unwrap();
        std::fs::write(
            dir.path().join(FILE),
            serde_json::to_vec(&[accepted("new")]).unwrap(),
        )
        .unwrap();
        let record = Licenses::at(dir.path().join(FILE));
        assert_eq!(record.read(), [accepted("new")]);
    }

    #[test]
    fn no_record_holds_none() {
        let dir = TempDir::new();
        assert!(Licenses::at(dir.path().join(FILE)).read().is_empty());
    }
}
