// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a save holds: how it differs from another one or from the files now,
//! and any one file of it. Every byte that comes back was checked against
//! the save's ID, from its top folder down, so a store that someone wrote
//! to gives what was saved or says that it can't.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::{Duration, Instant};

use super::known::decode_left_out;
use super::object::{decode_folder, joined, Id, Named, Node, ObjectKind};
use super::store::Store;
use super::take::{FILES, LEFT_OUT, MAX_FILE};
use super::{Limits, NotSaved, Save, Saves};
use crate::checkout::{Kind, LeftOut, RelPath};

/// How long one look at a save may take.
const LOOK_WITHIN: Duration = Duration::from_secs(60);

/// The most bytes of folders read at once. A checkout of a million files
/// stays under it.
const MAX_FOLDERS: usize = 256 * 1024 * 1024;

/// How deep a save's folders go, past what [`RelPath`] allows.
const MAX_DEPTH: usize = 128;

/// One place in a checkout that isn't the same in two saves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Differs {
    /// Where it is, from the checkout's top folder.
    pub(crate) path: RelPath,
    /// What the first save has there.
    pub(crate) before: Side,
    /// What the second one has there.
    pub(crate) after: Side,
}

/// What a save has at a path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Side {
    /// Nothing was there.
    Nothing,
    /// A file or a link, by what it holds. Two with one ID hold the same.
    File(Kind, Id),
    /// A file was there that isn't in the save.
    LeftOut(LeftOut),
}

/// A file as a save holds it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SavedFile {
    /// What it is.
    pub(crate) kind: Kind,
    /// Its bytes, or where a link points.
    pub(crate) bytes: Vec<u8>,
}

/// Why a save can't say.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Unreadable {
    /// The save went: it was old, or you deleted it.
    Gone,
    /// The save has no such file.
    NoFile,
    /// Part of it is missing, or isn't what was saved.
    Damaged,
    /// The two saves are of different repositories.
    Apart,
    /// The files now couldn't be saved to compare with.
    Now(NotSaved),
    /// Git or the disk said no.
    Failed(String),
}

#[allow(dead_code)] // Putting files back calls these.
impl Saves {
    /// What differs between two saves of a repository, sorted by path. A
    /// file left out of both shows when it changed between them. This
    /// blocks.
    pub(crate) fn between(&self, before: &Save, after: &Save) -> Result<Vec<Differs>, Unreadable> {
        if before.store != after.store {
            return Err(Unreadable::Apart);
        }
        self.look(before, |look| {
            let one = look.top(before.id)?;
            let two = look.top(after.id)?;
            let mut differs = look.folders(one.files, two.files)?;
            let left = |id| -> Result<HashMap<RelPath, LeftOut>, Unreadable> {
                let left = look.left_out(id)?.into_iter();
                Ok(left.map(|left| (left.path.clone(), left)).collect())
            };
            let (one, two) = (left(one.left_out)?, left(two.left_out)?);
            for path in one.keys().chain(two.keys()) {
                let (before, after) = (one.get(path), two.get(path));
                if before == after {
                    continue;
                }
                let sides = differs
                    .entry(path.clone())
                    .or_insert((Side::Nothing, Side::Nothing));
                if let Some(before) = before {
                    sides.0 = Side::LeftOut(before.clone());
                }
                if let Some(after) = after {
                    sides.1 = Side::LeftOut(after.clone());
                }
            }
            // A file that's in one save and the same in both, but also on a
            // list of those left out, can't be: `take` puts each in one.
            Ok(differs
                .into_iter()
                .map(|(path, (before, after))| Differs {
                    path,
                    before,
                    after,
                })
                .collect())
        })
    }

    /// The files that were there and aren't in a save, sorted by path, each
    /// with why. This blocks.
    pub(crate) fn left_out(&self, save: &Save) -> Result<Vec<LeftOut>, Unreadable> {
        self.look(save, |look| look.left_out(look.top(save.id)?.left_out))
    }

    /// What differs between a save and the files of the checkout around
    /// `cwd` now. It saves them first, and gives that save too.
    pub(crate) async fn since(
        &self,
        before: Save,
        cwd: &Path,
        limits: Limits,
    ) -> Result<(Save, Vec<Differs>), Unreadable> {
        let now = self.save(cwd, limits).await.map_err(Unreadable::Now)?;
        let saves = self.clone();
        tokio::task::spawn_blocking(move || {
            let differs = saves.between(&before, &now)?;
            Ok((now, differs))
        })
        .await
        .unwrap_or_else(|err| Err(Unreadable::Failed(err.to_string())))
    }

    /// The file a save has at `path`. This blocks.
    pub(crate) fn file(&self, save: &Save, path: &RelPath) -> Result<SavedFile, Unreadable> {
        self.look(save, |look| {
            let mut at = look.top(save.id)?.files;
            let (folders, name) = path.split();
            let find = |names: Vec<Named>, name: &[u8]| {
                names
                    .into_iter()
                    .find(|one| one.name == name)
                    .map(|one| one.node)
                    .ok_or(Unreadable::NoFile)
            };
            for folder in folders {
                at = match find(look.folder(at)?, folder)? {
                    Node::Folder(id) => id,
                    Node::File(..) => return Err(Unreadable::NoFile),
                };
            }
            match find(look.folder(at)?, name)? {
                Node::File(kind, id) => {
                    let most = usize::try_from(MAX_FILE).unwrap_or(usize::MAX) + 1024;
                    let (_, bytes) = look.one(id, ObjectKind::Blob, most)?;
                    Ok(SavedFile { kind, bytes })
                }
                Node::Folder(_) => Err(Unreadable::NoFile),
            }
        })
    }

    /// Has `with` look into the store of `save`, which stays as it is
    /// meanwhile.
    fn look<T>(
        &self,
        save: &Save,
        with: impl FnOnce(&Look<'_>) -> Result<T, Unreadable>,
    ) -> Result<T, Unreadable> {
        let lock = self.store_lock(&save.store);
        let _in_store = lock.read().unwrap_or_else(|err| err.into_inner());
        let store = Store::find(&self.store_dir(&save.store))
            .map_err(|err| Unreadable::Failed(err.to_string()))?
            .ok_or(Unreadable::Gone)?;
        with(&Look {
            store: &store,
            until: Instant::now() + LOOK_WITHIN,
        })
    }
}

/// The two parts of a save.
struct Top {
    files: Id,
    left_out: Id,
}

/// A look into a store.
struct Look<'a> {
    store: &'a Store,
    until: Instant,
}

/// What each save has, by path.
type Sides = BTreeMap<RelPath, (Side, Side)>;

impl Look<'_> {
    /// One object, or that it isn't there as it was saved.
    fn one(
        &self,
        id: Id,
        kind: ObjectKind,
        limit: usize,
    ) -> Result<(ObjectKind, Vec<u8>), Unreadable> {
        let mut found =
            (self.store.objects(&[id], limit, self.until)).map_err(Unreadable::Failed)?;
        found
            .remove(&id)
            .filter(|(found, _)| *found == kind)
            .ok_or(Unreadable::Damaged)
    }

    fn left_out(&self, id: Id) -> Result<Vec<LeftOut>, Unreadable> {
        let (_, bytes) = self.one(id, ObjectKind::Blob, MAX_FOLDERS)?;
        decode_left_out(&bytes).ok_or(Unreadable::Damaged)
    }

    fn folder(&self, id: Id) -> Result<Vec<Named>, Unreadable> {
        let (_, bytes) = self.one(id, ObjectKind::Tree, MAX_FOLDERS)?;
        decode_folder(&bytes).ok_or(Unreadable::Damaged)
    }

    fn top(&self, save: Id) -> Result<Top, Unreadable> {
        let names = self.folder(save)?;
        let find = |name: &[u8]| {
            names
                .iter()
                .find(|one| one.name == name)
                .map(|one| one.node)
        };
        match (find(FILES), find(LEFT_OUT)) {
            (Some(Node::Folder(files)), Some(Node::File(Kind::File, left_out))) => {
                Ok(Top { files, left_out })
            }
            _ => Err(Unreadable::Damaged),
        }
    }

    /// The files that aren't the same in two folders. It reads only the
    /// folders that differ, one level of them at a time.
    fn folders(&self, before: Id, after: Id) -> Result<Sides, Unreadable> {
        let mut sides = Sides::new();
        let mut level = vec![(Vec::new(), Some(before), Some(after))];
        for _ in 0..MAX_DEPTH {
            level.retain(|(_, before, after)| before != after);
            if level.is_empty() {
                return Ok(sides);
            }
            let mut ids: Vec<Id> = level
                .iter()
                .flat_map(|(_, before, after)| before.iter().chain(after))
                .copied()
                .collect();
            ids.sort_unstable();
            ids.dedup();
            let found = self
                .store
                .objects(&ids, MAX_FOLDERS, self.until)
                .map_err(Unreadable::Failed)?;
            let names = |id: Option<Id>| -> Result<HashMap<Vec<u8>, Node>, Unreadable> {
                let Some(id) = id else {
                    return Ok(HashMap::new());
                };
                match found.get(&id) {
                    Some((ObjectKind::Tree, bytes)) => Ok(decode_folder(bytes)
                        .ok_or(Unreadable::Damaged)?
                        .into_iter()
                        .map(|one| (one.name, one.node))
                        .collect()),
                    _ => Err(Unreadable::Damaged),
                }
            };
            let mut next = Vec::new();
            for (folder, before, after) in level {
                let (before, mut after) = (names(before)?, names(after)?);
                for (name, one) in before {
                    let two = after.remove(&name);
                    sort_out(&folder, &name, Some(one), two, &mut sides, &mut next)?;
                }
                for (name, two) in after {
                    sort_out(&folder, &name, None, Some(two), &mut sides, &mut next)?;
                }
            }
            level = next;
        }
        Err(Unreadable::Damaged)
    }
}

/// A folder to compare: its path, and its ID in each save that has it.
type Pair = (Vec<u8>, Option<Id>, Option<Id>);

/// Puts what two saves have under one name with the files that differ, the
/// folders to compare next, or both, when a file became a folder.
fn sort_out(
    folder: &[u8],
    name: &[u8],
    one: Option<Node>,
    two: Option<Node>,
    sides: &mut Sides,
    next: &mut Vec<Pair>,
) -> Result<(), Unreadable> {
    if one == two {
        return Ok(());
    }
    // A name that leads out of the checkout was never saved.
    let path = joined(folder, name).ok_or(Unreadable::Damaged)?;
    let inner = |node: Option<Node>| match node {
        Some(Node::Folder(id)) => Some(id),
        _ => None,
    };
    let side = |node: Option<Node>| match node {
        Some(Node::File(kind, id)) => Side::File(kind, id),
        _ => Side::Nothing,
    };
    let (before, after) = (inner(one), inner(two));
    if before.is_some() || after.is_some() {
        next.push((path.bytes().to_vec(), before, after));
    }
    let (before, after) = (side(one), side(two));
    if before != Side::Nothing || after != Side::Nothing {
        sides.insert(path, (before, after));
    }
    Ok(())
}
