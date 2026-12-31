// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a folder holds, for the Explorer: its names in the order you'd look
//! for them, with what git ignores and what looks like it holds a secret.
//! It reads the folder and the `.gitignore` files above it, and no file.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::io::Read;

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::Match;
use maxhq_core::{git, secret_names};
use maxhq_protocol::files::{
    FileEntry, FileEntryKind, FilesWhy, FolderFiles, MAX_FOLDER_ENTRIES, MAX_LISTED_ENTRIES,
    MAX_LISTED_FOLDERS,
};
use maxhq_transfer::beneath::{Dir, FileType};

use super::place::{failed, At, Last, Place};
use super::{hash, No};
use crate::checkout::RelPath;

/// The most of one file with ignore patterns that's read.
const MAX_IGNORES: u64 = 256 * 1024;

/// The name of the files with patterns.
pub(super) const IGNORES: &str = ".gitignore";

/// What the folders hold, as many as fit in one answer and at least one.
pub(super) fn list(place: &Place, folders: &[String]) -> Result<Vec<FolderFiles>, No> {
    if folders.is_empty() || folders.len() > MAX_LISTED_FOLDERS {
        return Err(No::new(
            FilesWhy::Invalid,
            format!("Ask for 1 to {MAX_LISTED_FOLDERS} folders at once."),
        ));
    }
    let mut ignores = Ignores::new(place);
    let mut listed = Vec::new();
    let mut entries = 0;
    for path in folders {
        let one = folder(place, &mut ignores, path);
        entries += one.entries.len();
        if entries > MAX_LISTED_ENTRIES && !listed.is_empty() {
            break;
        }
        listed.push(one);
    }
    Ok(listed)
}

/// What the folder at `path` holds, or why it can't be read.
pub(super) fn folder(place: &Place, ignores: &mut Ignores<'_>, path: &str) -> FolderFiles {
    let mut read = || {
        let found = place.find(path, Last::Follow)?;
        if found.stat.is_none() && !found.at.parts().is_empty() {
            return Err(super::place::missing(&found.at));
        }
        let dir = place.folder(found.at.parts()).map_err(|err| failed(&err))?;
        entries(place, ignores, path, &found.at, &dir)
    };
    let (mut entries, refused) = match read() {
        Ok(entries) => (entries, None),
        Err(no) => (Vec::new(), Some(no.why)),
    };
    entries.sort_by(|one, other| {
        let folder = |entry: &FileEntry| entry.kind == FileEntryKind::Folder;
        (folder(other).cmp(&folder(one))).then_with(|| natural(&one.name, &other.name))
    });
    // The stamp is for all of it, so a change past the cut counts too.
    let stamp = hash(&serde_json::to_vec(&(&entries, refused)).unwrap_or_default());
    let truncated = entries.len() > MAX_FOLDER_ENTRIES;
    entries.truncate(MAX_FOLDER_ENTRIES);
    FolderFiles {
        path: path.to_owned(),
        entries,
        truncated,
        stamp,
        refused,
    }
}

fn entries(
    place: &Place,
    ignores: &mut Ignores<'_>,
    path: &str,
    at: &At,
    dir: &Dir,
) -> Result<Vec<FileEntry>, No> {
    let all = dir.entries().map_err(|err| failed(&err))?;
    let mut entries = Vec::with_capacity(all.len());
    for (name, kind) in all {
        let Some(kind) = kind.or_else(|| dir.found(&name).ok()?.map(|stat| stat.kind())) else {
            // It went since.
            continue;
        };
        let text = name.to_str();
        // A folder's own list has each name once, as the disk writes it.
        if text.is_some_and(is_gits) {
            continue;
        }
        let here = text.map(|name| at.with(name));
        // Nothing can ask for a name that isn't text or that goes too deep.
        let asks = here.as_ref().is_some_and(|here| here.rel().is_some());
        let link = kind.is_symlink();
        let kind = match (kind, &here) {
            (_, Some(here)) if !asks || link => {
                let leads = asks
                    .then(|| place.find(&here.text(), Last::Follow).ok()?.stat)
                    .flatten();
                leads.map_or(FileEntryKind::Other, |stat| shown(stat.kind()))
            }
            (_, None) => FileEntryKind::Other,
            (kind, _) => shown(kind),
        };
        let name = name.to_string_lossy().into_owned();
        // By the path you see, not only by where its folder really is.
        let secret = [Some(joined(path, &name)), here.map(|here| here.text())]
            .iter()
            .flatten()
            .any(|path| secret_names::looks_secret(path));
        entries.push(FileEntry {
            ignored: ignores.ignored(at, &name, kind == FileEntryKind::Folder && !link),
            secret: secret && kind != FileEntryKind::Folder,
            name,
            kind,
            link,
        });
    }
    Ok(entries)
}

/// Whether a folder's entry is git's own, which is all that keeps the name of
/// one from being a path here.
fn is_gits(name: &str) -> bool {
    RelPath::new(name.as_bytes()).is_none()
}

fn joined(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.to_owned()
    } else {
        format!("{folder}/{name}")
    }
}

fn shown(kind: FileType) -> FileEntryKind {
    match kind {
        FileType::RegularFile => FileEntryKind::File,
        FileType::Directory => FileEntryKind::Folder,
        _ => FileEntryKind::Other,
    }
}

/// The order of two names: capitals don't count and `file2` comes before
/// `file10`. Names that are the same that way go by their characters.
fn natural(one: &str, other: &str) -> Ordering {
    let (mut a, mut b) = (one, other);
    loop {
        match (a.chars().next(), b.chars().next()) {
            (None, None) => return one.cmp(other),
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let (n, rest_a) = digits(a);
                let (m, rest_b) = digits(b);
                match n.len().cmp(&m.len()).then_with(|| n.cmp(m)) {
                    Ordering::Equal => (a, b) = (rest_a, rest_b),
                    order => return order,
                }
            }
            (Some(x), Some(y)) => match x.to_lowercase().cmp(y.to_lowercase()) {
                Ordering::Equal => (a, b) = (&a[x.len_utf8()..], &b[y.len_utf8()..]),
                order => return order,
            },
        }
    }
}

/// The number `text` starts with, without the zeros before it, and the rest.
fn digits(text: &str) -> (&str, &str) {
    let end = text
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(text.len());
    let (number, rest) = text.split_at(end);
    (number.trim_start_matches('0'), rest)
}

/// What git ignores in a checkout, from the patterns on the way to a folder.
/// A file git tracks anyway counts as ignored here when a pattern names it.
pub(super) struct Ignores<'a> {
    place: &'a Place,
    /// The patterns in each folder looked at.
    levels: HashMap<At, Option<Gitignore>>,
    /// Whether each folder looked at is ignored itself.
    folders: HashMap<At, bool>,
    /// The patterns of the checkout's `info/exclude`, then your own.
    base: Option<[Gitignore; 2]>,
}

impl<'a> Ignores<'a> {
    pub(super) fn new(place: &'a Place) -> Self {
        Self {
            place,
            levels: HashMap::new(),
            folders: HashMap::new(),
            base: None,
        }
    }

    /// Whether git ignores `name` in `folder`.
    pub(super) fn ignored(&mut self, folder: &At, name: &str, is_folder: bool) -> bool {
        self.place.is_checkout()
            && (self.folder_ignored(folder) || self.matches(folder, name, is_folder))
    }

    /// Whether `folder` or one around it is ignored.
    fn folder_ignored(&mut self, folder: &At) -> bool {
        let Some((above, name)) = folder.split() else {
            return false;
        };
        if let Some(&known) = self.folders.get(folder) {
            return known;
        }
        let above = At::of(above);
        let ignored = self.folder_ignored(&above) || self.matches(&above, name, true);
        self.folders.insert(folder.clone(), ignored);
        ignored
    }

    /// What the patterns say of `name` in `folder` by itself, the nearest
    /// first.
    fn matches(&mut self, folder: &At, name: &str, is_folder: bool) -> bool {
        let parts = folder.parts();
        for depth in (0..=parts.len()).rev() {
            let level = At::of(&parts[..depth]);
            let inside = joined(&parts[depth..].join("/"), name);
            let place = self.place;
            let patterns = (self.levels.entry(level))
                .or_insert_with_key(|level| patterns_in(place, level.parts(), IGNORES));
            match patterns.as_ref().map(|it| it.matched(&inside, is_folder)) {
                Some(Match::Ignore(_)) => return true,
                Some(Match::Whitelist(_)) => return false,
                _ => {}
            }
        }
        let path = joined(&folder.text(), name);
        let place = self.place;
        let base = self.base.get_or_insert_with(|| {
            let excluded = excludes(place).unwrap_or_else(Gitignore::empty);
            [excluded, Gitignore::global().0]
        });
        base.iter()
            .map(|patterns| patterns.matched(&path, is_folder))
            .find(|found| !found.is_none())
            .is_some_and(|found| found.is_ignore())
    }
}

/// The patterns in the file `name` in a folder of the checkout. A link isn't
/// read, as git doesn't either.
fn patterns_in(place: &Place, folder: &[String], name: &str) -> Option<Gitignore> {
    patterns(&place.folder(folder).ok()?, name)
}

/// The patterns the repository keeps out of its commits.
fn excludes(place: &Place) -> Option<Gitignore> {
    let shared = git::shared_dir(place.path())?;
    let info = Dir::open(&shared).ok()?.subdir("info".as_ref()).ok()?;
    patterns(&info, "exclude")
}

fn patterns(dir: &Dir, name: &str) -> Option<Gitignore> {
    let file = dir.read_regular(name).ok()?;
    let mut bytes = Vec::new();
    file.take(MAX_IGNORES).read_to_end(&mut bytes).ok()?;
    // Paths are given from the folder the patterns are in, so their root is
    // only a name.
    let mut builder = GitignoreBuilder::new("/");
    for line in String::from_utf8_lossy(&bytes).lines() {
        // A pattern that doesn't parse is one git passes over too.
        let _ = builder.add_line(None, line);
    }
    builder.build().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_sort_as_you_look_for_them() {
        let mut names = [
            "b", "file10", "File2", "a", "file2", "file02", "B", "file", "file1a", "10", "9", "é",
        ];
        names.sort_by(|one, other| natural(one, other));
        assert_eq!(
            names,
            [
                "9", "10", "a", "B", "b", "file", "file1a", "File2", "file02", "file2", "file10",
                "é"
            ]
        );
    }
}
