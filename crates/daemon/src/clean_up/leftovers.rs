// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files in a worktree that git doesn't have: which of them a package
//! manager or a build makes again, which the main checkout has as well, and
//! which would be lost with it.
//!
//! Git is asked for every file it doesn't track, by no ignore rule at all.
//! So a rule in the repository, in `.git/info/exclude` or in someone's own
//! config can't hide one. A folder counts as made again only where its tool
//! makes it, by its exact name and with the tool's own mark: `node_modules`
//! beside a `package.json`, cargo's parts of a `target` beside a
//! `Cargo.toml`, the caches in [`CACHES`], and what the tools of a virtual
//! environment wrote. A name such as `build` or `dist` says nothing, since
//! people keep signing keys and reports there, and so does a mark in a folder
//! of another name, since people tag their own folders to keep them out of
//! backups. A repository or another disk anywhere in such a folder may hold
//! work, so then none of it counts. Any other file is compared with the main
//! checkout's, byte by byte, and one that differs counts as work.
//!
//! None of these files is git's, so only their own times say that a build, a
//! test or a program used the worktree. The newest of them is kept too.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use maxhq_core::skills::disk::DiskFs;
use maxhq_core::skills::{lock, tree, LOCK_MIRROR, SKILLS_DIR};
use maxhq_os::fsmode;
use maxhq_protocol::clean_up::{CleanUpReason, MAX_CLEAN_UP_NAMES};
use maxhq_protocol::skills::SkillLock;
use maxhq_transfer::folder_bytes;

use super::{hold, venv};
use crate::changes::git::Git;
use crate::worktrees::there;

/// The most files looked at in one worktree, besides what's made again.
const MAX_FILES: usize = 50_000;

/// How far down a folder is looked through.
const MAX_DEPTH: usize = 32;

/// The most bytes read to compare files. The rest count as different.
const MAX_READ: u64 = 4 * 1024 * 1024 * 1024;

/// What a `CACHEDIR.TAG` starts with, by which a tool says that everything
/// beside it is a cache.
pub(super) const CACHE_TAG: &[u8] = b"Signature: 8a477f597d28d172789f06886806bc55";

/// The folders a tool fills again, each with the file it marks them with. The
/// first three have a cache's tag, `Pods` is CocoaPods' and `.build` the
/// Swift package manager's.
const CACHES: [(&str, &str); 5] = [
    (".pytest_cache", CACHE_MARK),
    (".mypy_cache", CACHE_MARK),
    (".ruff_cache", CACHE_MARK),
    ("Pods", "Manifest.lock"),
    (".build", "workspace-state.json"),
];

pub(super) const CACHE_MARK: &str = "CACHEDIR.TAG";

/// The folder where `pnpm patch` has you change a package, in `node_modules`.
const PATCHES: &str = ".pnpm_patches";

/// What Finder's `.DS_Store` starts with. It holds where icons are.
const FINDER: &[u8] = b"\0\0\0\x01Bud1";

/// What cargo keeps at the top of a target folder, besides its profiles.
const CARGO_TOP: [&str; 5] = [
    "CACHEDIR.TAG",
    ".rustc_info.json",
    ".rustdoc_fingerprint.json",
    ".future-incompat-report.json",
    ".cargo-lock",
];

/// The folders and files cargo keeps in a profile's folder, such as `debug`.
/// What it built is beside them.
const CARGO_PROFILE: [&str; 8] = [
    ".fingerprint",
    "build",
    "deps",
    "examples",
    "incremental",
    ".cargo-lock",
    ".cargo-artifact-lock",
    ".cargo-build-lock",
];

/// What the files cargo and the compiler write there end in.
const COMPILED: [&str; 12] = [
    "d", "rlib", "rmeta", "a", "so", "dylib", "dll", "lib", "exe", "pdb", "wasm", "dwp",
];

/// A file that git doesn't have and nothing makes again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Loose {
    /// Where it is, from the worktree's top.
    pub(super) path: String,
    pub(super) bytes: u64,
    /// When it last changed, so a later look can tell that it did.
    pub(super) changed: Option<SystemTime>,
    /// Whether the main checkout has the same.
    pub(super) twin: bool,
}

/// What git doesn't have in a worktree.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Leftovers {
    /// The parts made again that are large enough to clear on their own.
    pub(super) builds: Vec<PathBuf>,
    /// The folders those are in, from the worktree's top.
    pub(super) folders: Vec<String>,
    /// The files nothing makes again, by path.
    pub(super) loose: Vec<Loose>,
    /// The folders that hold a repository of their own, which may have
    /// commits nobody else has.
    holds: Vec<String>,
    /// When any of these files last changed, also ones that are made again.
    pub(super) newest: Option<SystemTime>,
}

/// Something to look at: where it is, where the main checkout has its own,
/// and its name from the worktree's top.
struct Item {
    path: PathBuf,
    main: PathBuf,
    name: String,
    depth: usize,
}

impl Leftovers {
    /// Reads them in the worktree at `tree`, whose main checkout is `repo`.
    /// What can't be read or is too much to look through is an error. This
    /// blocks.
    pub(super) fn read(git: &Git<'_>, tree: &Path, repo: &Path) -> Result<Self, String> {
        let listed = git.surely([
            "ls-files",
            "--others",
            "--directory",
            "--no-empty-directory",
            "-z",
        ])?;
        let mut left = Vec::new();
        for name in listed.split(|&byte| byte == 0) {
            let name = std::str::from_utf8(name)
                .map_err(|_| "the name of a file in it can't be read".to_owned())?
                .trim_end_matches('/');
            if !name.is_empty() {
                left.push(Item {
                    path: tree.join(name),
                    main: repo.join(name),
                    name: name.to_owned(),
                    depth: 0,
                });
            }
        }
        let mut found = Self::default();
        let mut seen = 0;
        let mut budget = MAX_READ;
        while let Some(item) = left.pop() {
            seen += 1;
            if seen > MAX_FILES || item.depth > MAX_DEPTH {
                return Err("it has too many files git doesn't know to look at them all".to_owned());
            }
            found
                .take(&item, &mut left, &mut budget)
                .map_err(|err| format!("{} couldn't be read: {err}", item.name))?;
        }
        found.loose.sort_by(|a, b| a.path.cmp(&b.path));
        found.holds.sort_unstable();
        found.folders.sort_unstable();
        Ok(found)
    }

    /// Takes in one file or folder, and puts what's in a folder that isn't
    /// made again on `left`.
    fn take(&mut self, item: &Item, left: &mut Vec<Item>, budget: &mut u64) -> io::Result<()> {
        let meta = match item.path.symlink_metadata() {
            Ok(meta) => meta,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err),
        };
        let last = item.path.file_name().and_then(|name| name.to_str());
        if meta.is_file() {
            self.newest = later(self.newest, meta.modified()?);
        }
        if meta.is_symlink() {
            let points = fs::read_link(&item.path)?;
            // An install often shares the main checkout's packages this way,
            // and MaxHQ puts its skills where each CLI looks.
            let shares = last == Some("node_modules") && beside(&item.path, "package.json")?;
            let to = points.to_string_lossy().replace('\\', "/");
            let skill = to.contains(&format!("{SKILLS_DIR}/"));
            if !shares && !skill {
                let twin = fs::read_link(&item.main).is_ok_and(|main| main == points);
                self.loose.push(item.loose(&meta, twin));
            }
            return Ok(());
        }
        if !meta.is_dir() {
            let mirror = item.name == LOCK_MIRROR && lock_at(&item.path).is_some();
            if !mirror && !made_file(&item.path, &meta)? {
                let twin = meta.is_file() && same(&item.path, &item.main, &meta, budget)?;
                self.loose.push(item.loose(&meta, twin));
            }
            return Ok(());
        }
        // Another repository in here may hold work of its own.
        if there(&item.path.join(".git"))? {
            self.holds.push(format!("{}/", item.name));
            return Ok(());
        }
        let (made, inside) = made_again(&item.path, &item.name)?;
        let before = self.builds.len();
        for part in made {
            // Taken whole, so nobody else looks through it.
            let (more, newest) = hold::holds_more(&part)?;
            self.newest = newest.map_or(self.newest, |newest| later(self.newest, newest));
            if let Some(more) = more {
                let more = more.strip_prefix(&item.path).unwrap_or(&more);
                let more = with_slashes(&more.to_string_lossy());
                self.holds.push(format!("{}/{more}/", item.name));
            } else if matches!(last, Some("node_modules" | "target")) {
                self.builds.push(part);
            }
        }
        if self.builds.len() > before {
            self.folders.push(item.name.clone());
        }
        for name in inside {
            let shown = name
                .to_str()
                .ok_or_else(|| io::Error::other("a name in it can't be read"))?;
            left.push(Item {
                path: item.path.join(&name),
                main: item.main.join(&name),
                name: format!("{}/{}", item.name, with_slashes(shown)),
                depth: item.depth + 1,
            });
        }
        Ok(())
    }

    /// The reasons these files give to look before the worktree goes.
    pub(super) fn reasons(&self) -> Vec<CleanUpReason> {
        let lost: Vec<&Loose> = self.loose.iter().filter(|one| !one.twin).collect();
        let holds = (!self.holds.is_empty()).then(|| CleanUpReason::Holds {
            names: (self.holds.iter())
                .take(MAX_CLEAN_UP_NAMES)
                .cloned()
                .collect(),
        });
        let named = (!lost.is_empty()).then(|| CleanUpReason::IgnoredFiles {
            names: (lost.iter())
                .take(MAX_CLEAN_UP_NAMES)
                .map(|one| one.path.clone())
                .collect(),
            more: u32::try_from(lost.len().saturating_sub(MAX_CLEAN_UP_NAMES)).unwrap_or(u32::MAX),
        });
        holds.into_iter().chain(named).collect()
    }
}

impl Item {
    fn loose(&self, meta: &fs::Metadata, twin: bool) -> Loose {
        Loose {
            path: self.name.clone(),
            bytes: if meta.is_file() { meta.len() } else { 0 },
            changed: meta.modified().ok(),
            twin,
        }
    }
}

/// How far ahead of the clock a file's time still counts, for one that's
/// written during a look.
const AHEAD: Duration = Duration::from_secs(60 * 60);

/// The later of two times, without one that's still to come, as files from some
/// archives have. It would keep a worktree in use until then.
pub(super) fn later(was: Option<SystemTime>, at: SystemTime) -> Option<SystemTime> {
    if at > SystemTime::now() + AHEAD {
        return was;
    }
    was.max(Some(at))
}

/// `path` as it's shown on every system. Windows takes a slash too.
pub(super) fn with_slashes(path: &str) -> String {
    if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.to_owned()
    }
}

/// The parts of the folder at `dir`, called `name` from the worktree's top,
/// that are made again, and the names of the rest.
fn made_again(dir: &Path, name: &str) -> io::Result<(Vec<PathBuf>, Vec<OsString>)> {
    let all = names_in(dir)?;
    let last = dir.file_name().and_then(|name| name.to_str()).unwrap_or("");
    // By the names as the disk has them: a Mac's takes `manifest.lock` for
    // `Manifest.lock`.
    let has = |wanted: &str| {
        all.iter().any(|name| name == wanted)
            && (dir.join(wanted).symlink_metadata()).is_ok_and(|meta| meta.is_file())
    };
    let tagged = || -> io::Result<bool> {
        Ok(has(CACHE_MARK) && starts_with(&dir.join(CACHE_MARK), CACHE_TAG)?)
    };
    let whole = |dir: &Path| (vec![dir.to_path_buf()], Vec::new());
    if last == "node_modules" && beside(dir, "package.json")? {
        if !all.iter().any(|name| name == PATCHES) {
            return Ok(whole(dir));
        }
        let (work, made): (Vec<_>, Vec<_>) = all.into_iter().partition(|name| name == PATCHES);
        return Ok((made.into_iter().map(|name| dir.join(name)).collect(), work));
    }
    if name == SKILLS_DIR {
        return Ok(skill_copies(dir, all));
    }
    if last == "target" && beside(dir, "Cargo.toml")? && tagged()? {
        return cargo_parts(dir);
    }
    if has("pyvenv.cfg") {
        return venv::parts(dir, all);
    }
    if let Some((_, mark)) = CACHES.iter().find(|(cache, _)| *cache == last) {
        let marked = if *mark == CACHE_MARK {
            tagged()?
        } else {
            has(mark)
        };
        if marked {
            return Ok(whole(dir));
        }
    }
    Ok((Vec::new(), all))
}

/// Tells the skills in the folder at `dir` that are as MaxHQ put them there
/// from the names of the ones that were changed, by the lock beside it.
fn skill_copies(dir: &Path, all: Vec<OsString>) -> (Vec<PathBuf>, Vec<OsString>) {
    let beside = Path::new(LOCK_MIRROR).file_name().unwrap_or_default();
    let lock = lock_at(&dir.with_file_name(beside));
    let same = |name: &OsString| {
        let skills = lock.iter().flat_map(|lock| &lock.skills);
        let locked = skills.into_iter().find(|skill| *name == *skill.name);
        locked.is_some_and(|one| tree::of(&DiskFs, &dir.join(name)).as_ref() == Ok(&one.tree))
    };
    let (made, rest): (Vec<_>, Vec<_>) = all.into_iter().partition(same);
    (made.into_iter().map(|name| dir.join(name)).collect(), rest)
}

/// The lock of the project's skills in the file at `path`, when that's exactly
/// what MaxHQ writes there.
fn lock_at(path: &Path) -> Option<SkillLock> {
    let text = fs::read_to_string(path).ok()?;
    let found: SkillLock = serde_json::from_str(&text).ok()?;
    (lock::mirror(&found) == text).then_some(found)
}

/// Whether a file called `name` is beside the one at `path`.
fn beside(path: &Path, name: &str) -> io::Result<bool> {
    let Some(dir) = path.parent() else {
        return Ok(false);
    };
    Ok(names_in(dir)?.iter().any(|one| one == name) && dir.join(name).is_file())
}

/// Whether the file at `path` is made again, by what it holds: Finder's
/// notes, and Python's compiled modules that have their source.
pub(super) fn made_file(path: &Path, meta: &fs::Metadata) -> io::Result<bool> {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return Ok(false);
    };
    if !meta.is_file() {
        return Ok(false);
    }
    if name == ".DS_Store" {
        return starts_with(path, FINDER);
    }
    // `__pycache__/app.cpython-312.pyc` stands for `app.py` beside it.
    let folder = path.parent().filter(|dir| dir.ends_with("__pycache__"));
    let module = name
        .strip_suffix(".pyc")
        .and_then(|stem| stem.split('.').next());
    Ok((folder.and_then(Path::parent))
        .zip(module)
        .is_some_and(|(dir, module)| dir.join(format!("{module}.py")).is_file()))
}

pub(super) fn starts_with(path: &Path, start: &[u8]) -> io::Result<bool> {
    let mut read = Vec::new();
    fs::File::open(path)?
        .take(start.len() as u64)
        .read_to_end(&mut read)?;
    Ok(read == start)
}

pub(super) fn names_in(dir: &Path) -> io::Result<Vec<OsString>> {
    fs::read_dir(dir)?
        .map(|entry| Ok(entry?.file_name()))
        .collect()
}

/// Whether the main checkout's file at `main` holds what the one at `path`
/// does. One it doesn't have, or that's past `budget` to read, doesn't.
fn same(path: &Path, main: &Path, meta: &fs::Metadata, budget: &mut u64) -> io::Result<bool> {
    let Ok(other) = main.symlink_metadata() else {
        return Ok(false);
    };
    if !other.is_file() || other.len() != meta.len() || meta.len() > *budget {
        return Ok(false);
    }
    *budget -= meta.len();
    let mut one = fs::File::open(path)?;
    let Ok(mut two) = fs::File::open(main) else {
        return Ok(false);
    };
    // The main checkout may only have a link that leads here.
    if fsmode::file_id(&one)? == fsmode::file_id(&two)? {
        return Ok(false);
    }
    let (mut a, mut b) = (vec![0; 64 * 1024], vec![0; 64 * 1024]);
    loop {
        let read = one.read(&mut a)?;
        if read == 0 {
            // The other may have grown since its length was read.
            return Ok(two.read(&mut b)? == 0);
        }
        if two.read_exact(&mut b[..read]).is_err() || a[..read] != b[..read] {
            return Ok(false);
        }
    }
}

/// Tells cargo's own parts of the folder at `target` from the names of the
/// rest.
fn cargo_parts(target: &Path) -> io::Result<(Vec<PathBuf>, Vec<OsString>)> {
    let (mut made, mut rest) = (Vec::new(), Vec::new());
    let mut profile = |dir: &Path, named: &Path, rest: &mut Vec<OsString>| -> io::Result<()> {
        let (parts, others) = profile_parts(dir)?;
        made.extend(parts);
        rest.extend(others.into_iter().map(|other| named.join(other).into()));
        Ok(())
    };
    for name in names_in(target)? {
        let path = target.join(&name);
        if !path.symlink_metadata()?.is_dir() {
            if !CARGO_TOP.iter().any(|top| name == **top) {
                rest.push(name);
            }
            continue;
        }
        if is_profile(&path) {
            profile(&path, Path::new(&name), &mut rest)?;
            continue;
        }
        // A platform's folder, such as `aarch64-apple-darwin`, holds profiles
        // of its own.
        let inside = names_in(&path)?;
        if !inside.iter().any(|one| is_profile(&path.join(one))) {
            rest.push(name);
            continue;
        }
        for one in inside {
            let named = Path::new(&name).join(&one);
            if is_profile(&path.join(&one)) {
                profile(&path.join(&one), &named, &mut rest)?;
            } else if !CARGO_TOP.iter().any(|top| one == **top) {
                rest.push(named.into());
            }
        }
    }
    Ok((made, rest))
}

/// Whether `dir` is a profile's folder, such as `debug`, by what cargo keeps
/// in one.
fn is_profile(dir: &Path) -> bool {
    dir.join(".cargo-lock").is_file() && dir.join(".fingerprint").is_dir()
}

/// The parts of a profile's folder that cargo made, and the names of the
/// others.
fn profile_parts(dir: &Path) -> io::Result<(Vec<PathBuf>, Vec<OsString>)> {
    let (mut made, mut rest) = (Vec::new(), Vec::new());
    for name in names_in(dir)? {
        let path = dir.join(&name);
        let known = CARGO_PROFILE.iter().any(|one| name == **one);
        let ends = path.extension().and_then(|end| end.to_str());
        // A program `app` has its `app.d` beside it.
        let built = !path.symlink_metadata()?.is_dir()
            && (ends.is_some_and(|end| COMPILED.contains(&end))
                || (ends.is_none() && path.with_extension("d").is_file()));
        if known || built {
            made.push(path);
        } else {
            rest.push(name);
        }
    }
    Ok((made, rest))
}

/// Clears `builds`, the parts made again in the worktree at `tree`, and
/// gives the bytes they took. The worktree keeps the time it last changed,
/// since clearing it isn't work in it.
pub(super) fn clear(tree: &Path, builds: &[PathBuf]) -> Result<u64, String> {
    let changed = tree.metadata().and_then(|meta| meta.modified());
    let mut bytes = 0;
    let mut failed = None;
    for part in builds {
        let size = folder_bytes(part).unwrap_or(0);
        let gone = match part.symlink_metadata() {
            Ok(meta) if meta.is_dir() => maxhq_transfer::remove_tree(part),
            Ok(_) => fs::remove_file(part),
            Err(err) => Err(err),
        };
        match gone {
            Ok(()) => bytes += size,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => failed = Some(format!("{} couldn't be cleared: {err}.", part.display())),
        }
    }
    if let Ok(changed) = changed {
        let _ = maxhq_os::fsmode::set_modified(tree, changed);
    }
    failed.map_or(Ok(bytes), Err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    fn profile(dir: &Path) {
        fs::create_dir_all(dir.join(".fingerprint/app-1")).unwrap();
        fs::create_dir_all(dir.join("deps")).unwrap();
        for (name, text) in [
            (".cargo-lock", ""),
            ("app", "a program"),
            ("app.d", "app: a.rs"),
        ] {
            fs::write(dir.join(name), text).unwrap();
        }
    }

    fn sorted<T: AsRef<Path>>(paths: Vec<T>, from: &Path) -> Vec<String> {
        let mut names: Vec<String> = (paths.iter())
            .map(|path| {
                let path = path.as_ref();
                let path = path.strip_prefix(from).unwrap_or(path);
                path.to_string_lossy().replace('\\', "/")
            })
            .collect();
        names.sort();
        names
    }

    #[test]
    fn only_what_carries_cargos_marks_is_cargos() {
        let temp = TempDir::new();
        let target = temp.path().join("target");
        profile(&target.join("debug"));
        profile(&target.join("wasm32-unknown-unknown/release"));
        fs::write(target.join("CACHEDIR.TAG"), CACHE_TAG).unwrap();
        // What people and agents put there, also right beside a program.
        fs::create_dir_all(target.join("notes")).unwrap();
        fs::write(target.join("lint.log"), "keep me").unwrap();
        fs::write(target.join("debug/report.md"), "keep me").unwrap();
        fs::create_dir_all(target.join("wasm32-unknown-unknown/shots")).unwrap();
        // One that only looks like a profile by its name.
        fs::create_dir_all(target.join("release")).unwrap();

        let (made, rest) = cargo_parts(&target).unwrap();
        let of = |dir: &str| {
            [".cargo-lock", ".fingerprint", "app", "app.d", "deps"]
                .map(|name| format!("{dir}/{name}"))
        };
        assert_eq!(
            sorted(made, &target),
            [of("debug"), of("wasm32-unknown-unknown/release")].concat()
        );
        assert_eq!(
            sorted(rest, &target),
            [
                "debug/report.md",
                "lint.log",
                "notes",
                "release",
                "wasm32-unknown-unknown/shots"
            ]
        );
    }

    /// What's made again in a folder called `name`, beside the file `beside`,
    /// with the file `mark` in it and one that's somebody's.
    fn made(name: &str, beside: &str, mark: &str, text: &[u8]) -> Vec<String> {
        let temp = TempDir::new();
        let dir = temp.path().join(name);
        fs::create_dir_all(&dir).unwrap();
        for (at, text) in [(beside, &b""[..]), (&format!("{name}/{mark}"), text)] {
            if !at.is_empty() && !at.ends_with('/') {
                fs::write(temp.path().join(at), text).unwrap();
            }
        }
        fs::write(dir.join("mine.md"), "mine").unwrap();
        let (made, _) = made_again(&dir, name).unwrap();
        sorted(made, temp.path())
    }

    #[test]
    fn a_folder_is_made_again_only_by_its_name_its_place_and_its_mark() {
        assert_eq!(
            made("node_modules", "package.json", "", b""),
            ["node_modules"]
        );
        assert_eq!(
            made(".mypy_cache", "", "CACHEDIR.TAG", CACHE_TAG),
            [".mypy_cache"]
        );
        assert_eq!(made("Pods", "", "Manifest.lock", b""), ["Pods"]);
        let none = Vec::<String>::new();
        for (name, beside, mark, text) in [
            // Out of its place, and with none of its marks.
            ("node_modules", "", "", &b""[..]),
            ("target", "", "CACHEDIR.TAG", CACHE_TAG),
            ("target", "Cargo.toml", "CACHEDIR.TAG", b"mine"),
            ("Pods", "", "", b""),
            // A tag people put in their own to keep it out of backups, and a
            // file that only a Mac takes for the other.
            ("data", "", "CACHEDIR.TAG", CACHE_TAG),
            ("plans", "", "Manifest.lock", b""),
            ("Pods", "", "manifest.lock", b""),
            ("build", "", "", b""),
            (".venv", "", "", b""),
        ] {
            assert_eq!(
                made(name, beside, mark, text),
                none,
                "{name} {beside} {mark}"
            );
        }
    }

    #[test]
    fn a_time_thats_still_to_come_doesnt_count() {
        let now = SystemTime::now();
        let (hour, day) = (Duration::from_secs(3_600), Duration::from_secs(86_400));
        let old = Some(now - day);
        assert_eq!(later(old, now + day), old);
        assert_eq!(later(None, now + day), None);
        assert_eq!(later(old, now + hour / 2), Some(now + hour / 2));
        assert_eq!(later(Some(now), now - day), Some(now));
        assert_eq!(
            later(None, SystemTime::UNIX_EPOCH - day),
            Some(SystemTime::UNIX_EPOCH - day)
        );
    }

    #[test]
    fn files_are_the_same_only_byte_by_byte() {
        let temp = TempDir::new();
        let file = |name: &str, bytes: &[u8]| {
            let path = temp.path().join(name);
            fs::write(&path, bytes).unwrap();
            path
        };
        let long = vec![7u8; 200_000];
        let mut other = long.clone();
        other[199_999] = 8;
        let one = file("one", &long);
        let is_same = |two: &Path, mut budget: u64| {
            same(&one, two, &one.metadata().unwrap(), &mut budget).unwrap()
        };
        assert!(is_same(&file("two", &long), MAX_READ));
        assert!(!is_same(&file("three", &other), MAX_READ));
        assert!(!is_same(&file("four", &long[1..]), MAX_READ));
        assert!(!is_same(&temp.path().join("gone"), MAX_READ));
        assert!(!is_same(&file("five", &long), 10), "past what's read");
    }
}
