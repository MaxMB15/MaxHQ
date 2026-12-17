// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The objects a store holds, as git lays them out: file contents, the
//! folders that name them, and the packs that carry both in. `maxd` writes
//! and reads these bytes itself and leaves git to keep them, so what a save
//! holds never passes through a rule or a program of the repository's.
//!
//! An object's ID is the SHA-256 of what's in it. A folder names what's in
//! it by ID, so the ID of a save's top folder stands for every byte in the
//! save.

use std::collections::HashSet;
use std::fmt;
use std::io::{self, Write};

use flate2::write::ZlibEncoder;
use flate2::Compression;
use ring::digest::{Context, Digest, SHA256};

use crate::checkout::{Entry, Kind, RelPath};

/// How hard contents are compressed. Each file goes in once and is kept for
/// weeks, so the size counts more than the moment it takes.
const LEVEL: u32 = 4;

/// An object's ID.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct Id([u8; 32]);

impl Id {
    /// The ID of an object of `kind` that holds `bytes`.
    pub(super) fn of(kind: ObjectKind, bytes: &[u8]) -> Self {
        let mut hash = Context::new(&SHA256);
        hash.update(format!("{} {}\0", kind.name(), bytes.len()).as_bytes());
        hash.update(bytes);
        Self::from_digest(&hash.finish())
    }

    /// The SHA-256 of `bytes` by themselves.
    pub(super) fn plain(bytes: &[u8]) -> Self {
        Self::from_digest(&ring::digest::digest(&SHA256, bytes))
    }

    fn from_digest(digest: &Digest) -> Self {
        let mut id = [0; 32];
        id.copy_from_slice(digest.as_ref());
        Self(id)
    }

    /// The ID these raw bytes are.
    pub(super) fn from_bytes(bytes: &[u8]) -> Option<Self> {
        bytes.try_into().ok().map(Self)
    }

    /// Its raw bytes.
    pub(super) fn bytes(&self) -> &[u8; 32] {
        &self.0
    }

    /// The ID `text` writes in hex.
    pub(crate) fn parse(text: &str) -> Option<Self> {
        if text.len() != 64 || !text.is_ascii() {
            return None;
        }
        let mut id = [0; 32];
        for (at, byte) in id.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&text[at * 2..at * 2 + 2], 16).ok()?;
        }
        Some(Self(id))
    }
}

impl fmt::Display for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

impl fmt::Debug for Id {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self}")
    }
}

/// What an object is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ObjectKind {
    /// A file's contents.
    Blob,
    /// A folder.
    Tree,
}

impl ObjectKind {
    /// Its name in git.
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Blob => "blob",
            Self::Tree => "tree",
        }
    }
}

/// What a name in a folder is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Node {
    /// A folder.
    Folder(Id),
    /// A file or a link, by its contents.
    File(Kind, Id),
}

/// One name in a folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Named {
    pub(super) name: Vec<u8>,
    pub(super) node: Node,
}

/// A folder's bytes. The names have to be in git's order, which sorts a
/// folder as if its name ended in a slash.
pub(super) fn encode_folder(names: &[Named]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(names.len() * 64);
    for one in names {
        let (mode, id) = match &one.node {
            Node::Folder(id) => (&b"40000"[..], id),
            Node::File(Kind::File, id) => (&b"100644"[..], id),
            Node::File(Kind::Program, id) => (&b"100755"[..], id),
            Node::File(Kind::Link, id) => (&b"120000"[..], id),
        };
        bytes.extend_from_slice(mode);
        bytes.push(b' ');
        bytes.extend_from_slice(&one.name);
        bytes.push(0);
        bytes.extend_from_slice(id.bytes());
    }
    bytes
}

/// The names a folder's bytes hold, or none when they aren't a folder
/// [`encode_folder`] could have made.
pub(super) fn decode_folder(mut bytes: &[u8]) -> Option<Vec<Named>> {
    let mut names = Vec::new();
    while !bytes.is_empty() {
        let space = bytes.iter().position(|&byte| byte == b' ')?;
        let (mode, rest) = (&bytes[..space], &bytes[space + 1..]);
        let end = rest.iter().position(|&byte| byte == 0)?;
        let (name, rest) = (&rest[..end], &rest[end + 1..]);
        let (id, rest) = rest.split_at_checked(32)?;
        let id = Id::from_bytes(id)?;
        let node = match mode {
            b"40000" => Node::Folder(id),
            b"100644" => Node::File(Kind::File, id),
            b"100755" => Node::File(Kind::Program, id),
            b"120000" => Node::File(Kind::Link, id),
            _ => return None,
        };
        if name.is_empty() || name.contains(&b'/') {
            return None;
        }
        names.push(Named {
            name: name.to_vec(),
            node,
        });
        bytes = rest;
    }
    Some(names)
}

/// A file with the ID of its contents.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Saved {
    pub(super) entry: Entry,
    pub(super) id: Id,
}

/// Builds the folders that hold `files`, which are sorted by the bytes of
/// their paths. Each goes to `folder` with its ID, the innermost first, and
/// the top one's ID comes back.
///
/// A file that stands where another's folder is, as when one turned into
/// the other while they were looked at, is left out.
pub(super) fn build_folders(files: &[Saved], folder: &mut impl FnMut(Id, Vec<u8>)) -> Id {
    build(files, 0, folder)
}

/// Builds the folder whose path takes the first `skip` bytes of every path
/// in `files`.
fn build(files: &[Saved], skip: usize, folder: &mut impl FnMut(Id, Vec<u8>)) -> Id {
    let name_of = |file: &Saved| -> (usize, bool) {
        let rest = &file.entry.path.bytes()[skip..];
        match rest.iter().position(|&byte| byte == b'/') {
            Some(end) => (end, true),
            None => (rest.len(), false),
        }
    };
    let mut names: Vec<Named> = Vec::new();
    let mut folders: HashSet<Vec<u8>> = HashSet::new();
    let mut at = 0;
    while at < files.len() {
        let (end, inner) = name_of(&files[at]);
        let name = files[at].entry.path.bytes()[skip..skip + end].to_vec();
        if !inner {
            names.push(Named {
                node: Node::File(files[at].entry.kind, files[at].id),
                name,
            });
            at += 1;
            continue;
        }
        // Everything in this folder starts with its name and a slash, and
        // the sort put it all in a row.
        let prefix = &files[at].entry.path.bytes()[..skip + end + 1];
        let more = files[at..]
            .iter()
            .take_while(|file| file.entry.path.bytes().starts_with(prefix))
            .count();
        let id = build(&files[at..at + more], skip + end + 1, folder);
        folders.insert(name.clone());
        names.push(Named {
            name,
            node: Node::Folder(id),
        });
        at += more;
    }
    if !folders.is_empty() {
        names.retain(|one| matches!(one.node, Node::Folder(_)) || !folders.contains(&one.name));
    }
    let bytes = encode_folder(&names);
    let id = Id::of(ObjectKind::Tree, &bytes);
    folder(id, bytes);
    id
}

/// Objects on their way into a store, as a pack git takes in whole or not
/// at all.
#[derive(Default)]
pub(super) struct Pack {
    /// Each object's header and compressed bytes, after the pack's own.
    bytes: Vec<u8>,
    count: u32,
}

impl Pack {
    /// How many bytes it takes so far.
    pub(super) fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Whether nothing is in it.
    pub(super) fn is_empty(&self) -> bool {
        self.count == 0
    }

    /// Adds an object.
    pub(super) fn add(&mut self, kind: ObjectKind, contents: &[u8]) -> io::Result<()> {
        // Three bits of kind and four of size, then seven of size a byte.
        let kind: u8 = match kind {
            ObjectKind::Tree => 2,
            ObjectKind::Blob => 3,
        };
        let mut size = contents.len();
        let mut byte = (kind << 4) | (size & 15) as u8;
        size >>= 4;
        while size > 0 {
            self.bytes.push(byte | 128);
            byte = (size & 127) as u8;
            size >>= 7;
        }
        self.bytes.push(byte);
        let mut zlib = ZlibEncoder::new(&mut self.bytes, Compression::new(LEVEL));
        zlib.write_all(contents)?;
        zlib.finish()?;
        self.count += 1;
        Ok(())
    }

    /// The pack's bytes, ended with their hash as git wants it.
    pub(super) fn finish(self) -> Vec<u8> {
        let mut all = Vec::with_capacity(self.bytes.len() + 44);
        all.extend_from_slice(b"PACK");
        all.extend_from_slice(&2u32.to_be_bytes());
        all.extend_from_slice(&self.count.to_be_bytes());
        all.extend_from_slice(&self.bytes);
        let hash = Id::plain(&all);
        all.extend_from_slice(hash.bytes());
        all
    }
}

/// Joins a folder's path and a name in it.
pub(super) fn joined(folder: &[u8], name: &[u8]) -> Option<RelPath> {
    if folder.is_empty() {
        return RelPath::new(name);
    }
    let mut path = Vec::with_capacity(folder.len() + 1 + name.len());
    path.extend_from_slice(folder);
    path.push(b'/');
    path.extend_from_slice(name);
    RelPath::new(&path)
}
