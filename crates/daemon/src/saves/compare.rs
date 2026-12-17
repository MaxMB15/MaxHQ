// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a save holds: how it differs from another one or from the files now,
//! and any one file of it. Every byte that comes back was checked against
//! the save's ID, from its top folder down, so a store that someone wrote
//! to gives what was saved or says that it can't.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant};

use super::known::decode_left_out;
use super::object::{decode_folder, joined, Id, Named, Node, ObjectKind};
use super::store::Store;
use super::take::{FILES, LEFT_OUT, MAX_FILE};
use super::{Limits, NotSaved, Save, Saves};
use crate::checkout::{Files, Kind, LeftOut, RelPath, Why};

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
        let mut found = self.differences(&[(before, after)])?;
        Ok(found.pop().unwrap_or_default())
    }

    /// [`Saves::between`] for each of `pairs`, all of one repository. It
    /// reads what they share once.
    pub(super) fn differences(
        &self,
        pairs: &[(&Save, &Save)],
    ) -> Result<Vec<Vec<Differs>>, Unreadable> {
        let saves = || pairs.iter().flat_map(|(before, after)| [*before, *after]);
        let Some(first) = saves().next() else {
            return Ok(Vec::new());
        };
        if saves().any(|save| save.store != first.store) {
            return Err(Unreadable::Apart);
        }
        self.look(first, |look| {
            let tops = look.tops(saves().map(|save| save.id))?;
            let files: Vec<(Id, Id)> = (pairs.iter())
                .map(|(before, after)| (tops[&before.id].files, tops[&after.id].files))
                .collect();
            let sides = look.folders(&files)?;
            let lists = look.lists(pairs.iter().flat_map(|(before, after)| {
                let (one, two) = (tops[&before.id].left_out, tops[&after.id].left_out);
                // The same list of both has nothing to say.
                [one, two].into_iter().filter(move |_| one != two)
            }))?;
            let none = HashMap::new();
            let list = |save: &Save| lists.get(&tops[&save.id].left_out).unwrap_or(&none);
            Ok((pairs.iter().zip(sides))
                .map(|((before, after), sides)| listed(sides, list(before), list(after)))
                .collect())
        })
    }

    /// Which of `paths`, files an agent edited, neither save has, each with
    /// why. A path comes with whether the agent made the file, which tells
    /// one that git ignores from one that came and went. This blocks.
    pub(crate) fn unsaved(
        &self,
        before: &Save,
        now: &Save,
        paths: &[(RelPath, bool)],
    ) -> Result<Vec<(RelPath, Why)>, Unreadable> {
        let failed = |err: std::io::Error| Unreadable::Failed(err.to_string());
        let mut files = Files::open(Path::new(&now.root)).map_err(failed)?;
        self.look(now, |look| {
            let tops = look.tops([before.id, now.id])?;
            let wanted: Vec<&RelPath> = paths.iter().map(|(path, _)| path).collect();
            let mut saved = HashSet::new();
            let mut left_out = HashMap::new();
            for save in [before, now] {
                let top = &tops[&save.id];
                saved.extend(look.having(top.files, &wanted)?);
                let left = look.left_out(top.left_out)?.into_iter();
                left_out.extend(left.map(|left| (left.path, left.why)));
            }
            let mut unsaved = Vec::new();
            for (path, made) in paths {
                let above =
                    || (path.above()).any(|folder| left_out.get(&folder) == Some(&Why::Repository));
                let why = if let Some(why) = left_out.get(path) {
                    Some(*why)
                } else if above() {
                    Some(Why::Repository)
                } else if !saved.contains(path)
                    && (!made || files.stat(path).map_err(failed)?.is_some())
                {
                    Some(Why::Ignored)
                } else {
                    None
                };
                unsaved.extend(why.map(|why| (path.clone(), why)));
            }
            Ok(unsaved)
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
        self.look_for(LOOK_WITHIN, save, with)
    }

    /// [`Saves::look`], for as long as `within`.
    pub(super) fn look_for<T>(
        &self,
        within: Duration,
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
            until: Instant::now() + within,
        })
    }
}

/// The two parts of a save.
struct Top {
    files: Id,
    left_out: Id,
}

/// A look into a store.
pub(super) struct Look<'a> {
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

    /// Several objects, or that one isn't there as it was saved.
    fn many(
        &self,
        ids: impl IntoIterator<Item = Id>,
        kind: ObjectKind,
    ) -> Result<HashMap<Id, Vec<u8>>, Unreadable> {
        let mut ids: Vec<Id> = ids.into_iter().collect();
        ids.sort_unstable();
        ids.dedup();
        let found =
            (self.store.objects(&ids, MAX_FOLDERS, self.until)).map_err(Unreadable::Failed)?;
        let found: HashMap<Id, Vec<u8>> = (found.into_iter())
            .filter(|(_, (found, _))| *found == kind)
            .map(|(id, (_, bytes))| (id, bytes))
            .collect();
        if found.len() == ids.len() {
            Ok(found)
        } else {
            Err(Unreadable::Damaged)
        }
    }

    /// Whether the store still has `save`.
    pub(super) fn has(&self, save: &Save) -> Result<(), Unreadable> {
        self.top(save.id).map(drop)
    }

    /// How large the contents `ids` name are.
    pub(super) fn sizes(&self, ids: &[Id]) -> Result<HashMap<Id, usize>, Unreadable> {
        (self.store.sizes(ids, self.until)).map_err(Unreadable::Failed)
    }

    /// The contents `ids` name, as far as they're there as they were saved.
    /// `size` is what they take together.
    pub(super) fn contents(
        &self,
        ids: &[Id],
        size: usize,
    ) -> Result<HashMap<Id, Vec<u8>>, Unreadable> {
        // What git prints around each.
        let limit = size + ids.len() * 128;
        let found = (self.store.objects(ids, limit, self.until)).map_err(Unreadable::Failed)?;
        Ok((found.into_iter())
            .filter(|(_, (kind, _))| *kind == ObjectKind::Blob)
            .map(|(id, (_, bytes))| (id, bytes))
            .collect())
    }

    fn left_out(&self, id: Id) -> Result<Vec<LeftOut>, Unreadable> {
        let (_, bytes) = self.one(id, ObjectKind::Blob, MAX_FOLDERS)?;
        decode_left_out(&bytes).ok_or(Unreadable::Damaged)
    }

    /// What several saves left out, by path.
    fn lists(
        &self,
        ids: impl IntoIterator<Item = Id>,
    ) -> Result<HashMap<Id, HashMap<RelPath, LeftOut>>, Unreadable> {
        (self.many(ids, ObjectKind::Blob)?.into_iter())
            .map(|(id, bytes)| {
                let left = decode_left_out(&bytes).ok_or(Unreadable::Damaged)?;
                let by_path = left.into_iter().map(|left| (left.path.clone(), left));
                Ok((id, by_path.collect()))
            })
            .collect()
    }

    fn folder(&self, id: Id) -> Result<Vec<Named>, Unreadable> {
        let (_, bytes) = self.one(id, ObjectKind::Tree, MAX_FOLDERS)?;
        decode_folder(&bytes).ok_or(Unreadable::Damaged)
    }

    fn top(&self, save: Id) -> Result<Top, Unreadable> {
        let mut tops = self.tops([save])?;
        tops.remove(&save).ok_or(Unreadable::Damaged)
    }

    fn tops(&self, saves: impl IntoIterator<Item = Id>) -> Result<HashMap<Id, Top>, Unreadable> {
        (self.many(saves, ObjectKind::Tree)?.into_iter())
            .map(|(id, bytes)| {
                let names = decode_folder(&bytes).ok_or(Unreadable::Damaged)?;
                let find = |name: &[u8]| {
                    names
                        .iter()
                        .find(|one| one.name == name)
                        .map(|one| one.node)
                };
                match (find(FILES), find(LEFT_OUT)) {
                    (Some(Node::Folder(files)), Some(Node::File(Kind::File, left_out))) => {
                        Ok((id, Top { files, left_out }))
                    }
                    _ => Err(Unreadable::Damaged),
                }
            })
            .collect()
    }

    /// Which of `paths` a save whose files are `top` has, as a file or a
    /// link. It reads one level of folders at a time.
    fn having(&self, top: Id, paths: &[&RelPath]) -> Result<HashSet<RelPath>, Unreadable> {
        let mut having = HashSet::new();
        // Each path with the folder it's looked for in next, and how many of
        // its parts led there.
        let mut level: Vec<(&RelPath, Id, usize)> =
            paths.iter().map(|path| (*path, top, 0)).collect();
        while !level.is_empty() {
            let folders = self.many(level.iter().map(|(_, at, _)| *at), ObjectKind::Tree)?;
            let folders: HashMap<Id, HashMap<Vec<u8>, Node>> = (folders.into_iter())
                .map(|(id, bytes)| {
                    let names = decode_folder(&bytes).ok_or(Unreadable::Damaged)?;
                    let names = names.into_iter().map(|one| (one.name, one.node));
                    Ok((id, names.collect()))
                })
                .collect::<Result<_, Unreadable>>()?;
            let mut next = Vec::new();
            for (path, at, depth) in level {
                let mut parts = path.bytes().split(|&byte| byte == b'/').skip(depth);
                let Some(name) = parts.next() else { continue };
                match (folders[&at].get(name), parts.next()) {
                    (Some(Node::File(..)), None) => {
                        having.insert(path.clone());
                    }
                    (Some(Node::Folder(id)), Some(_)) => next.push((path, *id, depth + 1)),
                    _ => {}
                }
            }
            level = next;
        }
        Ok(having)
    }

    /// The files that aren't the same in two folders, for each of `pairs`.
    /// It reads only the folders that differ, one level of them at a time.
    fn folders(&self, pairs: &[(Id, Id)]) -> Result<Vec<Sides>, Unreadable> {
        let mut sides = vec![Sides::new(); pairs.len()];
        let mut level: Vec<(usize, Pair)> = (pairs.iter().enumerate())
            .map(|(of, (before, after))| (of, (Vec::new(), Some(*before), Some(*after))))
            .collect();
        for _ in 0..MAX_DEPTH {
            level.retain(|(_, (_, before, after))| before != after);
            if level.is_empty() {
                return Ok(sides);
            }
            let ids = (level.iter())
                .flat_map(|(_, (_, before, after))| before.iter().chain(after))
                .copied();
            let found = self.many(ids, ObjectKind::Tree)?;
            let names = |id: Option<Id>| -> Result<HashMap<Vec<u8>, Node>, Unreadable> {
                let Some(id) = id else {
                    return Ok(HashMap::new());
                };
                Ok(decode_folder(&found[&id])
                    .ok_or(Unreadable::Damaged)?
                    .into_iter()
                    .map(|one| (one.name, one.node))
                    .collect())
            };
            let mut next = Vec::new();
            for (of, (folder, before, after)) in level {
                let (before, mut after) = (names(before)?, names(after)?);
                let mut inner = Vec::new();
                for (name, one) in before {
                    let two = after.remove(&name);
                    sort_out(&folder, &name, Some(one), two, &mut sides[of], &mut inner)?;
                }
                for (name, two) in after {
                    sort_out(&folder, &name, None, Some(two), &mut sides[of], &mut inner)?;
                }
                next.extend(inner.into_iter().map(|pair| (of, pair)));
            }
            level = next;
        }
        Err(Unreadable::Damaged)
    }
}

/// What differs in two saves: the files in them that do, and those on
/// either's list of what it left out.
fn listed(
    mut sides: Sides,
    before: &HashMap<RelPath, LeftOut>,
    after: &HashMap<RelPath, LeftOut>,
) -> Vec<Differs> {
    for path in before.keys().chain(after.keys()) {
        let (one, two) = (before.get(path), after.get(path));
        if one == two {
            continue;
        }
        let side = (sides.entry(path.clone())).or_insert((Side::Nothing, Side::Nothing));
        if let Some(one) = one {
            side.0 = Side::LeftOut(one.clone());
        }
        if let Some(two) = two {
            side.1 = Side::LeftOut(two.clone());
        }
    }
    // A file that's in one save and the same in both, but also on a list of
    // those left out, can't be: `take` puts each in one.
    (sides.into_iter())
        .map(|(path, (before, after))| Differs {
            path,
            before,
            after,
        })
        .collect()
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
