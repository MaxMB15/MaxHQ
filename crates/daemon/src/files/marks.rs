// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What git says of the files: which differ from the last commit, and what
//! that commit has of one. Git runs here with the options that keep it from
//! running what the repository names, as for the Changes pane. What no
//! option can stop waits for the same yes.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Instant, UNIX_EPOCH};

use maxhq_core::secret_names;
use maxhq_protocol::files::{
    FileFacts, FileMark, FilesAnswer, FilesWhy, MarkKind, MAX_EDITED_FILE, MAX_FILE_MARKS,
};

use super::edit::{self, holds_secret, named_secret};
use super::place::{missing, Last, Place};
use super::text;
use super::{hash, No};
use crate::changes::git::Git;
use crate::changes::{self, READ_WITHIN};

/// The most bytes of git's list.
const MAX_LIST: usize = 4 * 1024 * 1024;

/// What git changes in its own folder as it commits, stages or moves to
/// another branch.
const OWN: [&str; 3] = ["index", "HEAD", "logs/HEAD"];

/// Which checkouts to remember this of. Past it all are read again.
const MOST_KNOWN: usize = 64;

/// What's known of a checkout since its marks were read.
#[derive(Default)]
struct Known {
    /// Where [`OWN`] are.
    own: Vec<PathBuf>,
    /// The tokens of the settings you agreed to, for the commit's side of a
    /// file, whose ask has no place for one.
    agreed: HashSet<String>,
}

static KNOWN: Mutex<Option<HashMap<PathBuf, Known>>> = Mutex::new(None);

fn known() -> MutexGuard<'static, Option<HashMap<PathBuf, Known>>> {
    KNOWN.lock().unwrap_or_else(PoisonError::into_inner)
}

fn no(reason: String) -> No {
    No::new(FilesWhy::Failed, format!("Git couldn't say: {reason}"))
}

/// The marks, or the settings to agree to first when `asks` is on. In a
/// container the agent can run anything there already, so nothing asks.
pub(super) fn marks(place: &Place, trusted: Option<&str>, asks: bool) -> Result<FilesAnswer, No> {
    if !place.is_checkout() {
        return Ok(FilesAnswer::Marks {
            marks: Vec::new(),
            truncated: false,
            stamp: String::new(),
        });
    }
    let git = Git::new(place.path(), None, Instant::now() + READ_WITHIN);
    let mut token = None;
    if asks && let Some(programs) = changes::programs_of(&git, false).map_err(no)? {
        if trusted != Some(programs.token.as_str()) {
            return Ok(FilesAnswer::NeedsTrust {
                settings: programs.settings,
                token: programs.token,
            });
        }
        token = Some(programs.token);
    }
    let own = git.own_paths(&OWN).map_err(no)?;
    // Before git reads, so a commit meanwhile shows as one after.
    let looks = looks_of(&own);
    let listed = git.status(MAX_LIST).map_err(no)?;
    let (marks, truncated) = match &listed {
        Some(listed) => read(listed),
        None => (Vec::new(), true),
    };
    let stamp = format!(
        "{}-{looks}",
        hash(&serde_json::to_vec(&marks).unwrap_or_default())
    );
    let mut all = known();
    let all = all.get_or_insert_default();
    if all.len() >= MOST_KNOWN && !all.contains_key(place.path()) {
        all.clear();
    }
    let known = all.entry(place.path().to_owned()).or_default();
    known.own = own;
    known.agreed.extend(token);
    Ok(FilesAnswer::Marks {
        marks,
        truncated,
        stamp,
    })
}

/// Whether git did something since the marks with this stamp were read. It
/// runs no git. A file that changes isn't looked at here.
pub(super) fn moved(place: &Place, stamp: &str) -> bool {
    if !place.is_checkout() {
        return !stamp.is_empty();
    }
    let own = match known().as_ref().and_then(|all| all.get(place.path())) {
        Some(known) => known.own.clone(),
        None => return true,
    };
    stamp.rsplit_once('-').map(|(_, looks)| looks) != Some(looks_of(&own).as_str())
}

/// What git's own files look like, as one short text.
fn looks_of(own: &[PathBuf]) -> String {
    let looks: Vec<Option<(u64, u128)>> = own.iter().map(|path| look(path)).collect();
    hash(format!("{looks:?}").as_bytes())[..16].to_owned()
}

fn look(path: &Path) -> Option<(u64, u128)> {
    let meta = std::fs::metadata(path).ok()?;
    let since = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some((meta.len(), since.as_nanos()))
}

/// Reads `git status`' list, and whether it had more than fits.
fn read(listed: &[u8]) -> (Vec<FileMark>, bool) {
    let mut entries = listed.split(|&byte| byte == 0);
    let mut marks = Vec::new();
    while let Some(entry) = entries.next() {
        let Some((&[index, work, b' '], path)) = entry.split_first_chunk::<3>() else {
            continue;
        };
        // Where a file was before it moved comes as an entry of its own.
        if matches!(index, b'R' | b'C') || matches!(work, b'R' | b'C') {
            entries.next();
        }
        let Ok(path) = std::str::from_utf8(path) else {
            continue;
        };
        if marks.len() == MAX_FILE_MARKS {
            return (marks, true);
        }
        marks.push(FileMark {
            path: path.to_owned(),
            mark: kind(index, work),
        });
    }
    (marks, false)
}

/// What git's two letters for a file come to: the first for what's staged and
/// the second for what isn't.
fn kind(index: u8, work: u8) -> MarkKind {
    match (index, work) {
        (b'?', _) => MarkKind::Untracked,
        (b'U', _) | (_, b'U') | (b'A', b'A') | (b'D', b'D') => MarkKind::Conflict,
        (_, b'D') | (b'D', b' ') => MarkKind::Deleted,
        (b'R', _) | (_, b'R') => MarkKind::Renamed,
        (b'A' | b'C', _) | (_, b'A' | b'C') => MarkKind::Added,
        _ => MarkKind::Modified,
    }
}

/// The file at `path` as the last commit has it.
pub(super) fn committed(
    place: &Place,
    path: &str,
    secret: bool,
    asks: bool,
) -> Result<(FileFacts, String), No> {
    let at = place.find(path, Last::Follow)?.at;
    let named = named_secret(path, &at);
    if named && !secret {
        return Err(holds_secret(&at));
    }
    let gone = || {
        No::new(
            FilesWhy::Missing,
            format!("{} isn't in the last commit.", at.text()),
        )
    };
    if !place.is_checkout() || at.parts().is_empty() {
        return Err(if at.parts().is_empty() {
            missing(&at)
        } else {
            gone()
        });
    }
    let git = Git::new(place.path(), None, Instant::now() + READ_WITHIN);
    if asks && let Some(programs) = changes::programs_of(&git, false).map_err(no)? {
        let agreed = known()
            .as_ref()
            .and_then(|all| all.get(place.path()))
            .is_some_and(|known| known.agreed.contains(&programs.token));
        if !agreed {
            return Err(No::new(
                FilesWhy::Denied,
                "This repository's own git settings wait for your yes in Source Control.",
            ));
        }
    }
    let ran = git
        .committed(&at.text(), MAX_EDITED_FILE)
        .map_err(no)?
        .ok_or_else(gone)?;
    if ran.over {
        return Err(text::too_large());
    }
    let bytes = ran.stdout;
    let secret_in_it = named || secret_names::is_private_key(&bytes);
    if secret_in_it && !secret {
        return Err(holds_secret(&at));
    }
    let text = text::read(&bytes).ok_or_else(text::not_text)?;
    Ok(edit::facts(&at, &bytes, 0, true, text, secret_in_it))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gits_letters_come_to_one_mark() {
        let listed = b" M a\0?? new/\0R  to\0from\0UU both\0A  added\0 D gone\0AM b c\0D  out\0";
        let (marks, truncated) = read(listed);
        let marks: Vec<(&str, MarkKind)> = (marks.iter())
            .map(|one| (one.path.as_str(), one.mark))
            .collect();
        assert_eq!(
            marks,
            [
                ("a", MarkKind::Modified),
                ("new/", MarkKind::Untracked),
                ("to", MarkKind::Renamed),
                ("both", MarkKind::Conflict),
                ("added", MarkKind::Added),
                ("gone", MarkKind::Deleted),
                ("b c", MarkKind::Added),
                ("out", MarkKind::Deleted),
            ]
        );
        assert!(!truncated);
    }
}
