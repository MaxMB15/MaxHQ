// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A file's path inside a checkout, in the bytes git keeps: `/` between the
//! parts on every system, and not always UTF-8 on Linux.

use std::borrow::Cow;
use std::ffi::OsStr;
use std::fmt;

use maxhq_transfer::name::{folded, MAX_PATH};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// The most folders a path goes down. Each one is held open while a file in
/// it is read, and real projects stay under 20.
const MAX_PARTS: usize = 64;

/// A path that stays inside a checkout and out of its `.git`.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct RelPath(Box<[u8]>);

impl RelPath {
    /// `bytes` as a path, unless it could name something outside the
    /// checkout, in `.git`, or nothing this system can name.
    pub(crate) fn new(bytes: &[u8]) -> Option<Self> {
        let fine = bytes.len() <= MAX_PATH
            && bytes.split(|&byte| byte == b'/').count() <= MAX_PARTS
            && bytes.split(|&byte| byte == b'/').all(plain);
        fine.then(|| Self(bytes.into()))
    }

    /// Its bytes.
    pub(crate) fn bytes(&self) -> &[u8] {
        &self.0
    }

    /// The folders it goes through, then its own name.
    pub(crate) fn split(&self) -> (impl Iterator<Item = &[u8]>, &[u8]) {
        let at = self.0.iter().rposition(|&byte| byte == b'/');
        let (folders, name) = match at {
            Some(at) => (&self.0[..at], &self.0[at + 1..]),
            None => (&self.0[..0], &self.0[..]),
        };
        let parts = folders
            .split(|&byte| byte == b'/')
            .filter(|part| !part.is_empty());
        (parts, name)
    }

    /// Its parts.
    pub(crate) fn parts(&self) -> Vec<&[u8]> {
        self.0.split(|&byte| byte == b'/').collect()
    }

    /// The folders it's in, the outermost first.
    pub(crate) fn above(&self) -> impl Iterator<Item = Self> {
        let ends = self.0.iter().enumerate();
        ends.filter(|(_, byte)| **byte == b'/')
            .map(|(end, _)| Self(self.0[..end].into()))
    }

    /// The path as text, with a stand-in for what isn't UTF-8.
    pub(crate) fn shown(&self) -> Cow<'_, str> {
        String::from_utf8_lossy(&self.0)
    }
}

impl fmt::Debug for RelPath {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}", self.shown())
    }
}

/// A path in the database: text, or its bytes when it isn't UTF-8.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Stored<'a> {
    Text(Cow<'a, str>),
    Bytes(Cow<'a, [u8]>),
}

impl Serialize for RelPath {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match std::str::from_utf8(&self.0) {
            Ok(text) => Stored::Text(text.into()),
            Err(_) => Stored::Bytes((&self.0[..]).into()),
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for RelPath {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let path = match Stored::deserialize(deserializer)? {
            Stored::Text(text) => Self::new(text.as_bytes()),
            Stored::Bytes(bytes) => Self::new(&bytes),
        };
        path.ok_or_else(|| serde::de::Error::custom("not a path inside a checkout"))
    }
}

/// Whether `part` names one file or folder that isn't git's own.
fn plain(part: &[u8]) -> bool {
    !part.is_empty()
        && part != b"."
        && part != b".."
        && !part.contains(&0)
        && nameable(part)
        && !is_git_dir(&String::from_utf8_lossy(part))
}

/// Whether this system takes `part` as one plain name. A Windows name is
/// Unicode, and these characters would lead to another folder, a drive or a
/// stream.
fn nameable(part: &[u8]) -> bool {
    cfg!(unix) || std::str::from_utf8(part).is_ok_and(|part| !part.contains(['\\', ':']))
}

/// Whether `part` opens `.git` on some disk: in any case, with characters a
/// Mac disk ignores, with the dots and spaces Windows drops from an end, or
/// by its short Windows name.
fn is_git_dir(part: &str) -> bool {
    let folded = folded(part);
    let name = folded.trim_end_matches(['.', ' ']);
    name == ".git" || name == "git~1"
}

/// One part of a path as this system names it.
#[cfg(unix)]
pub(crate) fn os(part: &[u8]) -> Cow<'_, OsStr> {
    use std::os::unix::ffi::OsStrExt;

    Cow::Borrowed(OsStr::from_bytes(part))
}

/// [`RelPath::new`] takes no other names on Windows.
#[cfg(not(unix))]
pub(crate) fn os(part: &[u8]) -> Cow<'_, OsStr> {
    match String::from_utf8_lossy(part) {
        Cow::Borrowed(part) => Cow::Borrowed(OsStr::new(part)),
        Cow::Owned(part) => Cow::Owned(part.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_stays_inside_the_checkout_and_out_of_git() {
        for fine in ["a", "a/b.txt", ".gitignore", ".github/x", "a b/.env", "git"] {
            assert!(RelPath::new(fine.as_bytes()).is_some(), "{fine}");
        }
        for bad in [
            "",
            "/a",
            "a/",
            "a//b",
            "../a",
            "a/../b",
            "./a",
            "a\0b",
            ".git",
            ".git/config",
            "sub/.GIT/hooks/pre-commit",
            ".g\u{200c}it/config",
            ".git./config",
            "GIT~1/config",
        ] {
            assert!(RelPath::new(bad.as_bytes()).is_none(), "{bad}");
        }
        assert!(RelPath::new("a/".repeat(80).as_bytes()).is_none());
        assert!(RelPath::new(&[b'a'; MAX_PATH + 1]).is_none());
        // Linux takes any bytes, and Windows only Unicode and one plain name.
        for named in [&b"caf\xe9"[..], b"a\\b", b"a:b"] {
            assert_eq!(RelPath::new(named).is_some(), cfg!(unix));
        }
    }

    #[test]
    fn a_path_comes_back_from_the_database_unless_it_leads_out() {
        let path = RelPath::new("src/caf\u{e9}.rs".as_bytes()).unwrap();
        let stored = serde_json::to_string(&path).unwrap();
        assert_eq!(stored, "\"src/caf\u{e9}.rs\"");
        assert_eq!(serde_json::from_str::<RelPath>(&stored).unwrap(), path);
        if let Some(path) = RelPath::new(b"caf\xe9") {
            let stored = serde_json::to_string(&path).unwrap();
            assert_eq!(stored, "[99,97,102,233]");
            assert_eq!(serde_json::from_str::<RelPath>(&stored).unwrap(), path);
        }
        for bad in ["\"../a\"", "\".git/config\"", "[46,46]", "7"] {
            assert!(serde_json::from_str::<RelPath>(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_path_splits_into_its_folders_and_its_name() {
        let split = |path: &str| {
            let path = RelPath::new(path.as_bytes()).unwrap();
            let (folders, name) = path.split();
            let folders: Vec<Vec<u8>> = folders.map(<[u8]>::to_vec).collect();
            (folders, name.to_vec())
        };
        assert_eq!(split("a"), (Vec::new(), b"a".to_vec()));
        let above = |path: &str| -> Vec<String> {
            let path = RelPath::new(path.as_bytes()).unwrap();
            path.above().map(|one| one.shown().into_owned()).collect()
        };
        assert_eq!(above("a/b/c"), ["a", "a/b"]);
        assert!(above("a").is_empty());
        assert_eq!(
            split("a/b/c"),
            (vec![b"a".to_vec(), b"b".to_vec()], b"c".to_vec())
        );
    }
}
