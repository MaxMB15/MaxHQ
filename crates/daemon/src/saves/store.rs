// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! One repository's store: a bare git repository of its own, which the
//! repository's worktrees share.
//!
//! It has no branches and no commits. `maxd`'s database says which saves
//! there are, and [`Store::gather`] keeps what those hold and drops the
//! rest. An agent's shell can write here, since it runs as you, so nothing
//! in it is believed: [`Store::objects`] checks every object against its ID,
//! and git runs with options and variables that keep it from running or
//! reaching anything the store's own config might name.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Instant;

use maxhq_core::bounded::{self, Ran};
use maxhq_os::fsmode;
use maxhq_transfer::beneath::{Dir, FileType};

use super::known::Known;
use super::lock;
use super::object::{Id, ObjectKind, Pack};
use crate::changes::{self, git::words};
use crate::guest::worktree;

/// The store's whole config. SHA-256 names objects, so an agent can't make
/// another object that passes for one.
const CONFIG: &str = "[core]\n\trepositoryformatversion = 1\n\tbare = true\n\
                      [extensions]\n\tobjectformat = sha256\n";

/// What git wants in `HEAD`. No branch is ever made.
const HEAD: &str = "ref: refs/heads/none\n";

/// The most bytes of an answer that holds no objects.
const SMALL: usize = 64 * 1024;

/// The folder of what each checkout's last save found.
const CHECKOUTS: &str = "checkouts";

/// Variables that would point git at another repository or give it config.
const FOREIGN: &[&str] = &[
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_CONFIG",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
    "GIT_INDEX_FILE",
    "GIT_NAMESPACE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_WORK_TREE",
];

/// A repository's store on disk.
pub(super) struct Store {
    dir: PathBuf,
}

/// What [`Store::gather`] does about an object that isn't there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Missing {
    /// It stops, and the store stays as it is.
    Stop,
    /// It keeps the rest.
    Skip,
}

/// Objects read from a store, each the one its ID names.
pub(super) type Objects = HashMap<Id, (ObjectKind, Vec<u8>)>;

impl Store {
    /// The store at `dir`, made when it isn't there. Anything in it that git
    /// would go by and `maxd` didn't write is put back as it was.
    pub(super) fn open(dir: &Path) -> io::Result<Self> {
        // Two saves that make it together would take each other's half for
        // something planted.
        static ALONE: Mutex<()> = Mutex::new(());
        let _alone = lock(&ALONE);
        let store = Self {
            dir: dir.to_owned(),
        };
        // A link in its place would have maxd write somewhere else.
        match dir.symlink_metadata() {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => maxhq_transfer::remove_tree(dir)?,
            Err(err) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => return Err(err),
        }
        fsmode::private_dir_all(dir)?;
        for folder in ["objects/pack", "refs", CHECKOUTS] {
            std::fs::create_dir_all(dir.join(folder))?;
        }
        for (name, text) in [("HEAD", HEAD), ("config", CONFIG)] {
            let path = dir.join(name);
            if std::fs::read(&path).is_ok_and(|now| now == text.as_bytes()) {
                continue;
            }
            let next = format!("{name}.next");
            let here = Dir::open(dir)?;
            here.remove_tree(&next)?;
            std::fs::write(dir.join(&next), text)?;
            if path.is_dir() {
                here.remove_tree(name)?;
            }
            here.rename(&next, name)?;
        }
        // Objects from somewhere else would pass for saved ones.
        Dir::open(&dir.join("objects"))?.remove_tree("info")?;
        Ok(store)
    }

    /// The store at `dir` when there is one.
    pub(super) fn find(dir: &Path) -> io::Result<Option<Self>> {
        match dir.symlink_metadata() {
            Ok(_) => Self::open(dir).map(Some),
            Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err),
        }
    }

    /// Where what the last save of the checkout at `root` found is kept.
    pub(super) fn known(&self, root: &Path) -> PathBuf {
        let name = Id::plain(root.as_os_str().as_encoded_bytes()).to_string();
        self.dir.join(CHECKOUTS).join(&name[..32])
    }

    /// Git in the store, which goes by nobody's config and reaches nothing
    /// outside.
    fn git<S: AsRef<OsStr>>(&self, args: impl IntoIterator<Item = S>) -> Command {
        let mut command = worktree::git(None);
        changes::keep_safe(&mut command);
        for name in FOREIGN {
            command.env_remove(name);
        }
        command
            .args(args)
            .current_dir(&self.dir)
            .env("GIT_DIR", &self.dir)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_ATTR_NOSYSTEM", "1")
            // A missing object is missing. No remote is asked for it, even
            // by a git too old to know `GIT_NO_LAZY_FETCH`.
            .env("GIT_ALLOW_PROTOCOL", "none");
        command
    }

    fn ran(
        command: Command,
        input: Option<Vec<u8>>,
        limit: usize,
        until: Instant,
    ) -> Result<Ran, String> {
        bounded::run(command, input, limit, until)
            .map_err(|err| format!("git couldn't work on the saved files: {err}"))
    }

    /// Takes in a pack, whole or not at all.
    pub(super) fn add(&self, pack: Pack, until: Instant) -> Result<(), String> {
        if pack.is_empty() {
            return Ok(());
        }
        let command = self.git(["index-pack", "--stdin", "--threads=1"]);
        let ran = Self::ran(command, Some(pack.finish()), SMALL, until)?;
        if ran.ok {
            Ok(())
        } else {
            Err(words(&ran.stderr))
        }
    }

    /// The objects `ids` name, as far as the store has them and they hold
    /// what their IDs say. More than `limit` bytes of them is an error.
    pub(super) fn objects(
        &self,
        ids: &[Id],
        limit: usize,
        until: Instant,
    ) -> Result<Objects, String> {
        if ids.is_empty() {
            return Ok(Objects::new());
        }
        let asked: String = ids.iter().map(|id| format!("{id}\n")).collect();
        let command = self.git(["cat-file", "--batch"]);
        // Git stops at an object it can't read, and the ones before it count.
        let ran = Self::ran(command, Some(asked.into_bytes()), limit, until)?;
        if ran.over {
            return Err("the saved files are larger than they can be".to_owned());
        }
        Ok(read_batch(&ran.stdout))
    }

    /// How many bytes the store says each of `ids` holds, as far as it has
    /// them. It's only good for reading a few at a time.
    pub(super) fn sizes(&self, ids: &[Id], until: Instant) -> Result<HashMap<Id, usize>, String> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let asked: String = ids.iter().map(|id| format!("{id}\n")).collect();
        let command = self.git(["cat-file", "--batch-check=%(objectname) %(objectsize)"]);
        // An ID, a size and what's around them.
        let limit = ids.len() * 128 + SMALL;
        let ran = Self::ran(command, Some(asked.into_bytes()), limit, until)?;
        let line = |line: &str| {
            let (id, size) = line.split_once(' ')?;
            Some((Id::parse(id)?, size.parse().ok()?))
        };
        let printed = String::from_utf8_lossy(&ran.stdout).into_owned();
        Ok(printed.lines().filter_map(line).collect())
    }

    /// Whether the store has the object `id` as it should be.
    pub(super) fn holds(&self, id: Id, until: Instant) -> bool {
        self.objects(&[id], SMALL, until)
            .is_ok_and(|found| found.contains_key(&id))
    }

    /// Whether every object the saves `roots` are made of is there.
    pub(super) fn whole(&self, roots: &[Id], until: Instant) -> Result<bool, String> {
        let asked: String = roots.iter().map(|id| format!("{id}\n")).collect();
        let command = self.git(["rev-list", "--objects", "--quiet", "--stdin"]);
        Ok(Self::ran(command, Some(asked.into_bytes()), SMALL, until)?.ok)
    }

    /// Puts what the saves `roots` hold in one pack and drops everything
    /// else. Nobody may add to the store meanwhile. When git can't, the store
    /// stays as it is.
    pub(super) fn gather(
        &self,
        roots: &[Id],
        missing: Missing,
        until: Instant,
    ) -> Result<(), String> {
        let failed = |err: io::Error| format!("couldn't tidy the saved files: {err}");
        let folder = Dir::open(&self.dir.join("objects").join("pack")).map_err(failed)?;
        // Git leaves what it was writing when it stops halfway, as on a full
        // disk. Nobody writes now, so what's here is that.
        let drop_halves = || -> io::Result<()> {
            let names = folder.names()?.into_iter();
            let mut halves = names.filter(|name| name.starts_with("tmp_"));
            halves.try_for_each(|name| folder.remove_file(&name))
        };
        drop_halves().map_err(failed)?;
        let before = folder.names().map_err(failed)?;
        let asked: String = roots.iter().map(|id| format!("{id}\n")).collect();
        let mut command = self.git([
            "pack-objects",
            "--revs",
            "--delta-base-offset",
            "--threads=2",
            "-q",
        ]);
        if missing == Missing::Skip {
            command.arg("--missing=allow-any");
        }
        command.arg("objects/pack/pack");
        let ran = Self::ran(command, Some(asked.into_bytes()), SMALL, until).and_then(|ran| {
            if ran.ok {
                Ok(ran)
            } else {
                Err(words(&ran.stderr))
            }
        });
        let ran = match ran {
            Ok(ran) => ran,
            Err(err) => {
                drop_halves().map_err(failed)?;
                return Err(err);
            }
        };
        // The same objects make a pack of the same name, which then stays.
        let made = String::from_utf8_lossy(&ran.stdout);
        let made: Vec<&str> = made.lines().collect();
        if made.is_empty() {
            return Err("git made no pack of the saved files".to_owned());
        }
        for name in before {
            if !made.iter().any(|made| name.contains(made)) {
                folder.remove_file(&name).map_err(failed)?;
            }
        }
        Ok(())
    }

    /// How many packs it's in. Each save that finds something new adds one,
    /// until the store is put in order.
    #[cfg(test)]
    pub(super) fn packs(&self) -> usize {
        std::fs::read_dir(self.dir.join("objects").join("pack")).map_or(0, |names| {
            names
                .flatten()
                .filter(|name| name.path().extension().is_some_and(|end| end == "pack"))
                .count()
        })
    }

    /// Forgets what the last saves of its checkouts found, but for those
    /// whose save `keep` says stays, so the next save of each reads every
    /// file again.
    pub(super) fn forget_checkouts(&self, keep: impl Fn(Id) -> bool) -> io::Result<()> {
        for name in std::fs::read_dir(self.dir.join(CHECKOUTS))? {
            let path = name?.path();
            if !Known::load(&path).is_some_and(|known| keep(known.save)) {
                std::fs::remove_file(&path)?;
            }
        }
        Ok(())
    }
}

/// The objects in what `git cat-file --batch` printed that are what their
/// IDs say.
fn read_batch(mut printed: &[u8]) -> Objects {
    let mut found = Objects::new();
    while let Some(end) = printed.iter().position(|&byte| byte == b'\n') {
        let header = String::from_utf8_lossy(&printed[..end]).into_owned();
        printed = &printed[end + 1..];
        let mut words = header.split(' ');
        let (Some(id), Some(kind), Some(size), None) =
            (words.next(), words.next(), words.next(), words.next())
        else {
            // "<id> missing".
            continue;
        };
        let Some((contents, rest)) = size
            .parse()
            .ok()
            .and_then(|size| printed.split_at_checked(size))
        else {
            break;
        };
        // A newline follows the contents.
        printed = rest.get(1..).unwrap_or_default();
        let kind = match kind {
            "blob" => ObjectKind::Blob,
            "tree" => ObjectKind::Tree,
            _ => continue,
        };
        if let Some(id) = Id::parse(id)
            && Id::of(kind, contents) == id
        {
            found.insert(id, (kind, contents.to_vec()));
        }
    }
    found
}

/// How many bytes the files in `dir` hold, with no link followed. What
/// can't be read counts as nothing.
pub(super) fn size_of(dir: &Path) -> u64 {
    let Ok(dir) = Dir::open(dir) else { return 0 };
    fn sum(dir: &Dir, depth: usize) -> u64 {
        let Ok(names) = dir.raw_names() else { return 0 };
        names
            .iter()
            .filter_map(|name| Some((name, dir.found(name).ok()??)))
            .map(|(name, stat)| match stat.kind() {
                FileType::RegularFile => stat.size().unwrap_or(0),
                FileType::Directory if depth < 8 => {
                    dir.subdir(name).map_or(0, |inner| sum(&inner, depth + 1))
                }
                _ => 0,
            })
            .sum()
    }
    sum(&dir, 0)
}
