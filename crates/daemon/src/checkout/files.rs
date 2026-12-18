// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Looking at a checkout's files and reading them, each from the checkout's
//! top folder down with no link followed on the way.

use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

use maxhq_core::secret_names;
use maxhq_transfer::beneath::{stat_file, Dir, FileType, Stamp, Stat};

use super::path::os;
use super::{Kind, RelPath, Why};

/// How often a file that changes while it's read is read again.
const TRIES: usize = 3;

/// A checkout's files. It keeps the folders on the way to the last file
/// open, so going through files in order opens each folder once.
pub(crate) struct Files {
    root: Dir,
    open: Vec<(Vec<u8>, Dir)>,
}

/// A file as it was read, whole and from one moment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Contents {
    /// What it was then.
    pub(crate) kind: Kind,
    /// Its stamp then.
    pub(crate) stamp: Stamp,
    /// Its bytes, or where a link points.
    pub(crate) bytes: Vec<u8>,
}

impl Files {
    /// The files of the checkout whose top folder is `root`.
    pub(crate) fn open(root: &Path) -> io::Result<Self> {
        Ok(Self {
            root: Dir::open(root)?,
            open: Vec::new(),
        })
    }

    /// What's at `path`, without following a link. None when nothing is, or
    /// when a link or a file stands where one of its folders was.
    pub(crate) fn stat(&mut self, path: &RelPath) -> io::Result<Option<Stat>> {
        let (folders, name) = path.split();
        match self.folder(folders)? {
            Some(dir) => dir.found(os(name)),
            None => Ok(None),
        }
    }

    /// Whether the folder at `path` is a repository's own, as a submodule's
    /// is.
    pub(super) fn is_repository(&mut self, path: &RelPath) -> bool {
        let (folders, name) = path.split();
        let Ok(Some(dir)) = self.folder(folders) else {
            return false;
        };
        dir.subdir(&os(name))
            .and_then(|dir| dir.found(".git"))
            .is_ok_and(|found| found.is_some())
    }

    /// The file at `path` whole, or none when it isn't there any more. One
    /// that looks like a secret, is larger than `most` bytes, can't be read
    /// or keeps changing says which.
    pub(crate) fn read(&mut self, path: &RelPath, most: u64) -> Result<Option<Contents>, Why> {
        let (folders, name) = path.split();
        let contents = match self.folder(folders) {
            Ok(Some(dir)) => read_at(dir, &os(name), most)?,
            Ok(None) => None,
            Err(_) => return Err(Why::Unreadable),
        };
        match contents {
            Some(contents) if secret_names::is_private_key(&contents.bytes) => Err(Why::Secret),
            contents => Ok(contents),
        }
    }

    /// The folder that `folders` leads to, opened a part at a time. None when
    /// one of them isn't there, or isn't a folder.
    fn folder<'a>(&mut self, folders: impl Iterator<Item = &'a [u8]>) -> io::Result<Option<&Dir>> {
        let mut depth = 0;
        for part in folders {
            if self.open.get(depth).is_some_and(|(name, _)| name == part) {
                depth += 1;
                continue;
            }
            self.open.truncate(depth);
            let parent = self.open.last().map_or(&self.root, |(_, dir)| dir);
            let name = os(part);
            match parent.subdir(&name) {
                Ok(dir) => self.open.push((part.to_vec(), dir)),
                Err(err) => {
                    let folder = parent
                        .found(&name)?
                        .is_some_and(|stat| stat.kind() == FileType::Directory);
                    return if folder { Err(err) } else { Ok(None) };
                }
            }
            depth += 1;
        }
        self.open.truncate(depth);
        Ok(Some(self.open.last().map_or(&self.root, |(_, dir)| dir)))
    }
}

/// The file or link `name` in `dir` whole, or none when there's no such one.
/// One that's larger than `most` bytes, can't be read or keeps changing says
/// which.
pub(crate) fn read_at(dir: &Dir, name: &OsStr, most: u64) -> Result<Option<Contents>, Why> {
    for _ in 0..TRIES {
        match read_once(dir, name, most) {
            Ok(Read1::Whole(contents)) => return Ok(Some(contents)),
            Ok(Read1::Gone) => return Ok(None),
            Ok(Read1::TooLarge) => return Err(Why::TooLarge),
            Ok(Read1::Changed) => {}
            Err(_) => return Err(Why::Unreadable),
        }
    }
    Err(Why::Changing)
}

fn read_once(dir: &Dir, name: &OsStr, most: u64) -> io::Result<Read1> {
    let Some(found) = dir.found(name)? else {
        return Ok(Read1::Gone);
    };
    match found.kind() {
        FileType::Symlink => {
            let target = dir.read_link(name)?.into_encoded_bytes();
            let after = dir.found(name)?;
            Ok(if after.map(|after| after.stamp()) == Some(found.stamp()) {
                Read1::Whole(Contents {
                    kind: Kind::Link,
                    stamp: found.stamp(),
                    bytes: target,
                })
            } else {
                Read1::Changed
            })
        }
        FileType::RegularFile => match dir.read_regular(name) {
            Ok(file) => read_file(&file, most),
            // Something else took its place since the look above.
            Err(_) if dir.found(name)?.map(|now| now.stamp()) != Some(found.stamp()) => {
                Ok(Read1::Changed)
            }
            Err(err) => Err(err),
        },
        _ => Ok(Read1::Gone),
    }
}

/// How one read of a file went.
enum Read1 {
    Whole(Contents),
    Gone,
    TooLarge,
    Changed,
}

/// Reads an open file, and checks that it's as it was when the read began.
fn read_file(file: &File, most: u64) -> io::Result<Read1> {
    let before = stat_file(file)?;
    let stamp = before.stamp();
    if stamp.size > most {
        return Ok(Read1::TooLarge);
    }
    let mut bytes = Vec::with_capacity(usize::try_from(stamp.size).unwrap_or(0));
    file.take(most + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != stamp.size || stat_file(file)?.stamp() != stamp {
        return Ok(Read1::Changed);
    }
    Ok(Read1::Whole(Contents {
        kind: if before.executable() {
            Kind::Program
        } else {
            Kind::File
        },
        stamp,
        bytes,
    }))
}
