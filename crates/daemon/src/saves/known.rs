// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a checkout's last save found, kept beside its store so the next
//! save reads only the files that changed. It's what git keeps an index
//! for. Lost or damaged, the next save reads every file again.

use std::fs;
use std::io;
use std::path::Path;

use maxhq_transfer::beneath::Stamp;

use super::object::{Id, Saved};
use crate::checkout::{Entry, Kind, LeftOut, RelPath, Why};

/// How the file starts, which changes with what comes after it.
const MAGIC: &[u8; 8] = b"mhqknow1";

/// How long a file has to have been left alone before its stamp says that
/// it's still the same. One written again right after it was read could
/// keep its stamp on a disk whose clock ticks slowly.
const SETTLED: i64 = 2_000_000_000;

/// What a checkout's last save found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Known {
    /// The save.
    pub(super) save: Id,
    /// Its files, sorted by path.
    pub(super) files: Vec<KnownFile>,
    /// What it left out, sorted by path.
    pub(super) left_out: Vec<LeftOut>,
}

/// One file of a save.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct KnownFile {
    pub(super) saved: Saved,
    /// Whether the same stamp means the same contents.
    pub(super) settled: bool,
}

impl KnownFile {
    /// `saved`, whose stamp was read at `now`, in nanoseconds since 1970.
    pub(super) fn new(saved: Saved, now: i64) -> Self {
        let stamp = saved.entry.stamp;
        let last = stamp.modified.max(stamp.changed);
        Self {
            saved,
            settled: last.saturating_add(SETTLED) <= now,
        }
    }
}

impl Known {
    /// What's kept at `path`, or none when it isn't there or isn't whole.
    pub(super) fn load(path: &Path) -> Option<Self> {
        decode(&fs::read(path).ok()?)
    }

    /// Keeps this at `path` in place of what was there.
    pub(super) fn store(&self, path: &Path) -> io::Result<()> {
        let next = path.with_extension("next");
        fs::write(&next, self.encode())?;
        fs::rename(&next, path)
    }

    fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(128 * self.files.len());
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(self.save.bytes());
        put_len(&mut out, self.files.len());
        for file in &self.files {
            let Entry { path, kind, stamp } = &file.saved.entry;
            put_path(&mut out, path);
            out.push(match kind {
                Kind::File => 0,
                Kind::Program => 1,
                Kind::Link => 2,
            });
            out.push(file.settled.into());
            put_stamp(&mut out, stamp);
            out.extend_from_slice(file.saved.id.bytes());
        }
        out.extend_from_slice(&encode_left_out(&self.left_out));
        let sum = Id::plain(&out);
        out.extend_from_slice(sum.bytes());
        out
    }
}

fn decode(bytes: &[u8]) -> Option<Known> {
    let (body, sum) = bytes.split_last_chunk::<32>()?;
    if Id::plain(body).bytes() != sum {
        return None;
    }
    let mut read = Reading(body);
    if read.take(MAGIC.len())? != MAGIC {
        return None;
    }
    let save = Id::from_bytes(read.take(32)?)?;
    let count = read.len()?;
    let mut files = Vec::with_capacity(count.min(body.len() / 64));
    for _ in 0..count {
        let path = read.path()?;
        let kind = match read.byte()? {
            0 => Kind::File,
            1 => Kind::Program,
            2 => Kind::Link,
            _ => return None,
        };
        let settled = read.byte()? != 0;
        let stamp = read.stamp()?;
        let id = Id::from_bytes(read.take(32)?)?;
        files.push(KnownFile {
            saved: Saved {
                entry: Entry { path, kind, stamp },
                id,
            },
            settled,
        });
    }
    Some(Known {
        save,
        files,
        left_out: decode_left_out(read.0)?,
    })
}

/// What a save left out, as a store keeps it.
pub(super) fn encode_left_out(left_out: &[LeftOut]) -> Vec<u8> {
    let mut out = Vec::new();
    put_len(&mut out, left_out.len());
    for LeftOut { path, why, stamp } in left_out {
        put_path(&mut out, path);
        out.push(match why {
            Why::Secret => 0,
            Why::TooLarge => 1,
            Why::Repository => 2,
            Why::Ignored => 3,
            Why::Unreadable => 4,
            Why::Changing => 5,
        });
        out.push(stamp.is_some().into());
        if let Some(stamp) = stamp {
            put_stamp(&mut out, stamp);
        }
    }
    out
}

/// What [`encode_left_out`] wrote, or none for any other bytes.
pub(super) fn decode_left_out(bytes: &[u8]) -> Option<Vec<LeftOut>> {
    let mut read = Reading(bytes);
    let count = read.len()?;
    let mut left_out = Vec::with_capacity(count.min(bytes.len() / 5));
    for _ in 0..count {
        let path = read.path()?;
        let why = match read.byte()? {
            0 => Why::Secret,
            1 => Why::TooLarge,
            2 => Why::Repository,
            3 => Why::Ignored,
            4 => Why::Unreadable,
            5 => Why::Changing,
            _ => return None,
        };
        let stamp = if read.byte()? == 0 {
            None
        } else {
            Some(read.stamp()?)
        };
        left_out.push(LeftOut { path, why, stamp });
    }
    read.0.is_empty().then_some(left_out)
}

fn put_len(out: &mut Vec<u8>, len: usize) {
    out.extend_from_slice(&u32::try_from(len).unwrap_or(u32::MAX).to_le_bytes());
}

fn put_path(out: &mut Vec<u8>, path: &RelPath) {
    put_len(out, path.bytes().len());
    out.extend_from_slice(path.bytes());
}

fn put_stamp(out: &mut Vec<u8>, stamp: &Stamp) {
    out.extend_from_slice(&stamp.size.to_le_bytes());
    out.extend_from_slice(&stamp.modified.to_le_bytes());
    out.extend_from_slice(&stamp.changed.to_le_bytes());
    out.extend_from_slice(&stamp.file.to_le_bytes());
}

/// Bytes still to read.
struct Reading<'a>(&'a [u8]);

impl<'a> Reading<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(taken)
    }

    fn array<const N: usize>(&mut self) -> Option<[u8; N]> {
        self.take(N)?.try_into().ok()
    }

    fn byte(&mut self) -> Option<u8> {
        self.array::<1>().map(|[byte]| byte)
    }

    fn len(&mut self) -> Option<usize> {
        usize::try_from(u32::from_le_bytes(self.array()?)).ok()
    }

    fn path(&mut self) -> Option<RelPath> {
        let len = self.len()?;
        RelPath::new(self.take(len)?)
    }

    fn stamp(&mut self) -> Option<Stamp> {
        Some(Stamp {
            size: u64::from_le_bytes(self.array()?),
            modified: i64::from_le_bytes(self.array()?),
            changed: i64::from_le_bytes(self.array()?),
            file: u64::from_le_bytes(self.array()?),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::saves::object::ObjectKind;
    use crate::testing::TempDir;

    fn known() -> Known {
        let stamp = |size| Stamp {
            size,
            modified: 5,
            changed: -7,
            file: u64::MAX,
        };
        let file = |path: &str, kind, size| {
            let saved = Saved {
                entry: Entry {
                    path: RelPath::new(path.as_bytes()).unwrap(),
                    kind,
                    stamp: stamp(size),
                },
                id: Id::of(ObjectKind::Blob, path.as_bytes()),
            };
            KnownFile::new(saved, 10)
        };
        Known {
            save: Id::plain(b"save"),
            files: vec![
                file("a", Kind::File, 1),
                file("b/c", Kind::Program, 2),
                file("d", Kind::Link, 3),
            ],
            left_out: vec![
                LeftOut {
                    path: RelPath::new(b".env").unwrap(),
                    why: Why::Secret,
                    stamp: Some(stamp(9)),
                },
                LeftOut {
                    path: RelPath::new(b"sub").unwrap(),
                    why: Why::Repository,
                    stamp: None,
                },
            ],
        }
    }

    #[test]
    fn it_reads_back_as_it_was_and_not_at_all_once_a_byte_changed() {
        let temp = TempDir::new();
        let path = temp.path().join("known");
        assert_eq!(Known::load(&path), None);
        let known = known();
        known.store(&path).unwrap();
        assert_eq!(Known::load(&path), Some(known.clone()));
        known.store(&path).unwrap();

        let whole = fs::read(&path).unwrap();
        for at in [0, 20, whole.len() / 2, whole.len() - 1] {
            let mut bad = whole.clone();
            bad[at] ^= 1;
            fs::write(&path, &bad).unwrap();
            assert_eq!(Known::load(&path), None, "byte {at}");
        }
        for len in [0, 31, 40, whole.len() - 1] {
            fs::write(&path, &whole[..len]).unwrap();
            assert_eq!(Known::load(&path), None, "{len} bytes");
        }
    }

    #[test]
    fn a_file_written_a_moment_ago_isnt_settled() {
        let mut saved = known().files.remove(0).saved;
        saved.entry.stamp.modified = 10 * SETTLED;
        let settled = |saved: &Saved, now| KnownFile::new(saved.clone(), now).settled;
        assert!(!settled(&saved, 10 * SETTLED + 1));
        assert!(!settled(&saved, 11 * SETTLED - 1));
        assert!(settled(&saved, 11 * SETTLED));
        // Setting the time it was written back doesn't hide a change.
        saved.entry.stamp.modified = 0;
        saved.entry.stamp.changed = 10 * SETTLED;
        assert!(!settled(&saved, 11 * SETTLED - 1));
    }
}
