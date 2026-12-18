// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Taking a save: it reads the files that changed since the checkout's last
//! one, puts what's new in the store, and then keeps what it found for the
//! next one. A save cut short leaves only contents nobody names, which go
//! when the store is next tidied.

use std::cell::LazyCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use maxhq_protocol::time::Timestamp;
use tracing::warn;

use super::known::{encode_left_out, Known, KnownFile};
use super::object::{build_folders, encode_folder, Id, Named, Node, ObjectKind, Pack, Saved};
use super::store::Store;
use super::{lock, store_name, trust_key, Alone, Limits, NotSaved, Save, Saves, LONGEST};
use crate::checkout::{
    self, Checkout, Entry, Files, LeftOut, Listing, NoListing, NotOpen, RelPath, Why,
};

/// The names of the two things in a save.
pub(super) const FILES: &[u8] = b"files";
pub(super) const LEFT_OUT: &[u8] = b"left-out";

/// The largest file that's saved.
pub(super) const MAX_FILE: u64 = 32 * 1024 * 1024;

/// How many bytes of new contents go to git at a time, so a first save
/// doesn't hold a whole project in memory.
const BATCH: usize = 48 * 1024 * 1024;

impl Saves {
    /// The checkout around `cwd`, to look at until `until`. This blocks, as
    /// everything that looks at it does.
    pub(crate) fn open(&self, cwd: &Path, until: Instant) -> Result<Checkout, NotSaved> {
        let agreed = |token: &str| trust_key(cwd).is_some_and(|key| self.agreed(&key, token));
        Checkout::open(cwd, agreed, until).map_err(|why| match why {
            NotOpen::NoCheckout => NotSaved::NoCheckout,
            NotOpen::NeedsYes(_) => NotSaved::NeedsYes,
            NotOpen::Failed(reason) => NotSaved::Failed { reason },
        })
    }

    /// Saves the files of the checkout around `cwd`. This blocks.
    pub(super) fn take(&self, cwd: &Path, limits: Limits) -> Result<Save, NotSaved> {
        let until = Instant::now() + LONGEST;
        let era = self.era();
        let checkout = self.open(cwd, until)?;
        let alone = self.alone(checkout.root());
        self.take_in(&checkout, &alone, limits, until, era)
    }

    /// Saves the files of a checkout the caller has to itself. `era` is from
    /// when it was asked for. This blocks.
    pub(super) fn take_in(
        &self,
        checkout: &Checkout,
        _alone: &Alone,
        limits: Limits,
        until: Instant,
        era: u64,
    ) -> Result<Save, NotSaved> {
        let name = store_name(checkout.repository());
        // The checkout's turn comes before this lock everywhere. Waiting for
        // it with this one held could hold up whoever has it.
        let store_lock = self.store_lock(&name);
        let _in_store = store_lock.read().unwrap_or_else(|err| err.into_inner());
        // Deleting everything takes the store's lock after it counts up.
        if self.era() != era {
            return Err(NotSaved::Stopped);
        }
        super::keep::make_private_dir(&self.0.dir).map_err(NotSaved::failed)?;

        let from = SystemTime::now();
        let head = checkout
            .head()
            .map_err(|reason| NotSaved::Failed { reason })?;
        let mut files = checkout.files().map_err(NotSaved::failed)?;
        let listing = checkout
            .list(
                &mut files,
                &checkout::Limits {
                    files: limits.files,
                    file_bytes: MAX_FILE,
                },
            )
            .map_err(|why| match why {
                NoListing::TooMany(files) => NotSaved::TooMany { files },
                NoListing::Failed(reason) => NotSaved::Failed { reason },
            })?;
        let store = Store::open(&self.store_dir(&name)).map_err(NotSaved::failed)?;
        let place = store.known(checkout.root());
        let known = Known::load(&place).filter(|known| store.holds(known.save, until));
        if self.0.over.load(Ordering::Acquire) || !self.has_room(0) {
            return Err(NotSaved::DiskFull);
        }
        let mut adding = Adding {
            saves: self,
            store: &store,
            known: known.as_ref(),
            have: HashSet::new(),
            pack: Pack::default(),
            added: 0,
            most: limits.bytes,
            era,
            until,
        };
        let next = adding.save(&mut files, listing, nanos(from));
        if next.is_err() && adding.added > 0 {
            lock(&self.0.leftovers).insert(name.clone());
        }
        let next = next?;
        let id = next.save;
        if known.as_ref() != Some(&next)
            && let Err(err) = next.store(&place)
        {
            // The last one still stands, so the next save reads more.
            warn!(%err, "couldn't keep what the save found");
        }
        let hold = Arc::new(());
        {
            let mut handed = lock(&self.0.handed);
            handed.retain(|(_, _, hold)| hold.strong_count() > 0);
            handed.push((name.clone(), id, Arc::downgrade(&hold)));
        }
        Ok(Save {
            store: name,
            id,
            root: checkout.root().to_string_lossy().into_owned(),
            head,
            from: Timestamp::from(from),
            to: Timestamp::now(),
            hold,
        })
    }
}

/// A save on its way into a store.
struct Adding<'a> {
    saves: &'a Saves,
    store: &'a Store,
    /// What the checkout's last save found.
    known: Option<&'a Known>,
    /// What the store has already, or is about to.
    have: HashSet<Id>,
    /// What goes to git next.
    pack: Pack,
    /// How many bytes went before it.
    added: u64,
    /// The most bytes it may add.
    most: u64,
    era: u64,
    until: Instant,
}

impl Adding<'_> {
    /// Saves what `listing` names, which was listed after `now`.
    fn save(&mut self, files: &mut Files, listing: Listing, now: i64) -> Result<Known, NotSaved> {
        if let Some(known) = self.known {
            self.have
                .extend(known.files.iter().map(|file| file.saved.id));
        }
        let mut left_out: BTreeMap<RelPath, LeftOut> = (listing.left_out.into_iter())
            .map(|left| (left.path.clone(), left))
            .collect();
        self.note_ignored(files, &listing.files, &mut left_out);
        let mut found = Vec::with_capacity(listing.files.len());
        let mut last = self
            .known
            .map_or(&[][..], |known| &known.files)
            .iter()
            .peekable();
        for entry in listing.files {
            // Both are sorted by path.
            while last
                .next_if(|known| known.saved.entry.path < entry.path)
                .is_some()
            {}
            let same = last
                .next_if(|known| known.saved.entry.path == entry.path)
                .filter(|known| known.settled && known.saved.entry == entry);
            if let Some(known) = same {
                found.push(known.clone());
                continue;
            }
            // Deleting everything waits for this save, so it ends here.
            if self.saves.era() != self.era {
                return Err(NotSaved::Stopped);
            }
            let path = entry.path;
            match files.read(&path, MAX_FILE) {
                Ok(Some(contents)) => {
                    let id = self.add(ObjectKind::Blob, &contents.bytes)?;
                    let entry = Entry {
                        path,
                        kind: contents.kind,
                        stamp: contents.stamp,
                    };
                    found.push(KnownFile::new(Saved { entry, id }, now));
                }
                Ok(None) => {}
                Err(why) => {
                    let stamp = Some(entry.stamp);
                    left_out.insert(path.clone(), LeftOut { path, why, stamp });
                }
            }
        }
        let left_out: Vec<LeftOut> = left_out.into_values().collect();
        let save = self.finish(&found, &left_out)?;
        Ok(Known {
            save,
            files: found,
            left_out,
        })
    }

    /// Adds the files of the last save that are still there and that git no
    /// longer names, so nobody takes them for deleted.
    fn note_ignored(
        &self,
        files: &mut Files,
        listed: &[Entry],
        left_out: &mut BTreeMap<RelPath, LeftOut>,
    ) {
        let Some(known) = self.known else { return };
        let was_ignored = (known.left_out.iter())
            .filter(|left| left.why == Why::Ignored)
            .map(|left| &left.path);
        let before = known.files.iter().map(|file| &file.saved.entry.path);
        let by_file = LazyCell::new(|| -> HashMap<u64, &RelPath> {
            (listed.iter().map(|entry| (entry.stamp.file, &entry.path))).collect()
        });
        for path in before.chain(was_ignored) {
            let named = left_out.contains_key(path)
                || listed
                    .binary_search_by(|entry| entry.path.cmp(path))
                    .is_ok();
            if named {
                continue;
            }
            let Ok(Some(stat)) = files.stat(path) else {
                continue;
            };
            let stamp = stat.stamp();
            // A name that only changed its case leads to the same file on a
            // disk that ignores case.
            let renamed = by_file
                .get(&stamp.file)
                .is_some_and(|now| now.shown().to_lowercase() == path.shown().to_lowercase());
            if stat.kind().is_dir() || renamed {
                continue;
            }
            let left = LeftOut {
                path: path.clone(),
                why: Why::Ignored,
                stamp: Some(stamp),
            };
            left_out.insert(path.clone(), left);
        }
    }

    /// Adds the folders and the list of what's left out, and hands git the
    /// rest.
    fn finish(&mut self, found: &[KnownFile], left_out: &[LeftOut]) -> Result<Id, NotSaved> {
        if let Some(known) = self.known {
            let same = known.left_out == left_out
                && known.files.len() == found.len()
                && known.files.iter().zip(found).all(|(before, now)| {
                    let (before, now) = (&before.saved, &now.saved);
                    before.id == now.id
                        && before.entry.kind == now.entry.kind
                        && before.entry.path == now.entry.path
                });
            if same {
                return Ok(known.save);
            }
            self.have
                .insert(Id::of(ObjectKind::Blob, &encode_left_out(&known.left_out)));
            let before: Vec<Saved> = known.files.iter().map(|file| file.saved.clone()).collect();
            build_folders(&before, &mut |id, _| {
                self.have.insert(id);
            });
        }
        let found: Vec<Saved> = found.iter().map(|file| file.saved.clone()).collect();
        let mut folders = Vec::new();
        let files = build_folders(&found, &mut |_, bytes| folders.push(bytes));
        for bytes in folders {
            self.add(ObjectKind::Tree, &bytes)?;
        }
        let left_out = self.add(ObjectKind::Blob, &encode_left_out(left_out))?;
        let named = |name: &[u8], node| Named {
            name: name.to_vec(),
            node,
        };
        let top = encode_folder(&[
            named(FILES, Node::Folder(files)),
            named(LEFT_OUT, Node::File(checkout::Kind::File, left_out)),
        ]);
        let save = self.add(ObjectKind::Tree, &top)?;
        self.flush()?;
        Ok(save)
    }

    /// Adds an object unless the store has it, and gives its ID.
    fn add(&mut self, kind: ObjectKind, contents: &[u8]) -> Result<Id, NotSaved> {
        let id = Id::of(kind, contents);
        if self.have.insert(id) {
            self.pack.add(kind, contents).map_err(NotSaved::failed)?;
            if self.pack.len() >= BATCH {
                self.flush()?;
            }
        }
        Ok(id)
    }

    /// Hands git what's ready.
    fn flush(&mut self) -> Result<(), NotSaved> {
        if self.saves.era() != self.era {
            return Err(NotSaved::Stopped);
        }
        let pack = std::mem::take(&mut self.pack);
        if pack.is_empty() {
            return Ok(());
        }
        self.added += pack.len() as u64;
        if self.added > self.most {
            return Err(NotSaved::NoRoom);
        }
        if !self.saves.has_room(pack.len() as u64) {
            return Err(NotSaved::DiskFull);
        }
        self.store
            .add(pack, self.until)
            .map_err(|reason| NotSaved::Failed { reason })
    }
}

/// `at` in nanoseconds since 1970, as a file's stamp counts.
fn nanos(at: SystemTime) -> i64 {
    at.duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|since| i64::try_from(since.as_nanos()).ok())
        .unwrap_or(0)
}
