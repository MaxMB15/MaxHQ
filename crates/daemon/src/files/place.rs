// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where the editor's files are, and the way from its top folder to one of
//! them. Every ask walks it again a folder at a time, from an open handle on
//! the top, and nothing is ever opened by its whole path. So a folder that
//! turns into a link between two steps is refused, wherever it leads.
//!
//! A link inside the files is read by hand and followed from the top, so it
//! can lead to any file here and to none outside. The path that comes out
//! goes through no link.

use std::io;
use std::path::{Component, Path, PathBuf};

use maxhq_core::{fs_ext, git};
use maxhq_protocol::files::{FilesRoot, FilesWhy};
use maxhq_transfer::beneath::{Dir, FileType, Stamp, Stat};

use super::No;
use crate::checkout::RelPath;
use crate::ignores::Ignores;

/// The most links on the way to one file, as systems allow.
const MOST_LINKS: usize = 40;

/// What a path out of the files says.
const OUTSIDE: &str = "That path isn't in this checkout.";

/// The files of one checkout, or of a folder in none.
pub(super) struct Place {
    /// The top folder, with no link in its path.
    path: PathBuf,
    /// The agent's own folder, from the top.
    folder: String,
    git: bool,
    dir: Dir,
}

/// A path in a [`Place`] that goes through no link.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub(super) struct At(Vec<String>);

impl At {
    /// The path with these parts, which come from another one.
    pub(super) fn of(parts: &[String]) -> Self {
        Self(parts.to_vec())
    }

    /// The path, with `/` between its parts.
    pub(super) fn text(&self) -> String {
        self.0.join("/")
    }

    /// Its parts, the outermost folder first. None for the top.
    pub(super) fn parts(&self) -> &[String] {
        &self.0
    }

    /// `name` in this folder.
    pub(super) fn with(&self, name: &str) -> Self {
        let mut parts = self.0.clone();
        parts.push(name.to_owned());
        Self(parts)
    }

    /// The folder it's in and its own name, or none for the top.
    pub(super) fn split(&self) -> Option<(&[String], &str)> {
        let (name, folders) = self.0.split_last()?;
        Some((folders, name))
    }

    /// It as a path that git keeps, or none for the top.
    pub(super) fn rel(&self) -> Option<RelPath> {
        RelPath::new(self.text().as_bytes())
    }
}

/// What a path leads to.
pub(super) struct Found {
    pub(super) at: At,
    /// What's there, or none when nothing is. It's never a link when the
    /// last one was to be followed.
    pub(super) stat: Option<Stat>,
}

/// What to do with a link that's the last part of a path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Last {
    /// Go where it leads, to read or write what's there.
    Follow,
    /// Take the link itself, to rename or delete it.
    Keep,
}

/// One step of a walk.
enum Next {
    Name(String),
    Up,
}

impl Place {
    /// The files around the folder `cwd`: the checkout it's in, or the
    /// folder itself. With `top`, only while that's still their top folder,
    /// so nothing meant for one checkout lands in another.
    pub(super) fn open(cwd: &Path, top: Option<&str>) -> Result<Self, No> {
        if !cwd.is_absolute() {
            return Err(No::new(FilesWhy::Invalid, "The folder has no full path."));
        }
        let own = fs_ext::canonicalize(cwd)
            .map_err(|_| No::new(FilesWhy::Missing, "The folder isn't there anymore."))?;
        let checkout = git::find_checkout(&own).map(|found| found.root);
        let git = checkout.is_some();
        let path = checkout.unwrap_or_else(|| own.clone());
        if top.is_some_and(|top| top != path.to_string_lossy()) {
            return Err(No::new(
                FilesWhy::Moved,
                "The files are in another folder now.",
            ));
        }
        let folder = (own.strip_prefix(&path).ok())
            .and_then(slashed)
            .unwrap_or_default();
        let dir = Dir::open(&path).map_err(|err| failed(&err))?;
        Ok(Self {
            path,
            folder,
            git,
            dir,
        })
    }

    /// What the app hears of it.
    pub(super) fn root(&self) -> FilesRoot {
        FilesRoot {
            path: self.path.to_string_lossy().into_owned(),
            folder: self.folder.clone(),
            git: self.git,
            ignores_case: self.ignores_case(),
        }
    }

    /// The top folder's path.
    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    /// What git ignores in it, which is nothing outside a checkout.
    pub(super) fn ignores(&self) -> Ignores {
        Ignores::new(self.git.then(|| self.path.clone()))
    }

    /// Whether it's a git checkout.
    pub(super) fn is_checkout(&self) -> bool {
        self.git
    }

    /// Whether the disk takes two names that differ only in capitals as one.
    /// A checkout always has a `.git` to try it on.
    fn ignores_case(&self) -> bool {
        if self.git {
            return self.dir.same_entry(".git", ".GIT").unwrap_or(false);
        }
        cfg!(any(target_os = "macos", windows))
    }

    /// What the top folder looks like. Only its time says anything.
    pub(super) fn top(&self) -> Option<Stamp> {
        let changed = std::fs::metadata(&self.path).ok()?.modified().ok()?;
        let since = changed.duration_since(std::time::UNIX_EPOCH).ok()?;
        let modified = i64::try_from(since.as_nanos()).ok()?;
        Some(Stamp {
            size: 0,
            modified,
            changed: modified,
            file: 0,
        })
    }

    /// Opens a folder that goes through no link.
    pub(super) fn folder(&self, parts: &[String]) -> io::Result<Dir> {
        self.dir.dir(parts)
    }

    /// Where `path` leads. An empty one is the top. One whose folders aren't
    /// there is an answer too, with nothing at its end, so a new file can go
    /// in new folders.
    pub(super) fn find(&self, path: &str, last: Last) -> Result<Found, No> {
        let mut todo: Vec<Next> = Vec::new();
        if !path.is_empty() {
            todo.extend(
                path.split('/')
                    .rev()
                    .map(|part| Next::Name(part.to_owned())),
            );
        }
        let mut at = At::default();
        let mut dir = self.folder(&[]).map_err(|err| failed(&err))?;
        let mut links = 0;
        while let Some(next) = todo.pop() {
            let Next::Name(name) = next else {
                // Above the top is outside.
                at.0.pop().ok_or_else(outside)?;
                dir = self.folder(at.parts()).map_err(|err| failed(&err))?;
                continue;
            };
            let here = at.with(&name);
            // No `..`, no empty part, nothing that leads to a drive or into
            // a `.git` by any of its names.
            if RelPath::new(name.as_bytes()).is_none()
                || name.contains('/')
                || here.rel().is_none()
                || (other_name(&name)
                    && dir.same_entry(&name, ".git").map_err(|err| failed(&err))?)
            {
                return Err(outside());
            }
            let Some(stat) = dir.found(&name).map_err(|err| failed(&err))? else {
                return self.nothing(here, todo);
            };
            match stat.kind() {
                FileType::Symlink if last == Last::Follow || !todo.is_empty() => {
                    links += 1;
                    if links > MOST_LINKS {
                        return Err(outside());
                    }
                    let target = dir.read_link(&name).map_err(|err| failed(&err))?;
                    let (from_top, steps) = self.steps(Path::new(&target)).ok_or_else(outside)?;
                    if from_top {
                        at = At::default();
                        dir = self.folder(&[]).map_err(|err| failed(&err))?;
                    }
                    todo.extend(steps.into_iter().rev());
                }
                FileType::Directory => {
                    dir = dir.subdir(name.as_ref()).map_err(|err| failed(&err))?;
                    at = here;
                    if todo.is_empty() {
                        let stat = Some(stat);
                        return Ok(Found { at, stat });
                    }
                }
                _ if todo.is_empty() => {
                    return Ok(Found {
                        at: here,
                        stat: Some(stat),
                    });
                }
                // A file where the path has a folder.
                _ => return Err(missing(&here)),
            }
        }
        // The top, or a link or `..` that ended at a folder.
        let stat = match at.split() {
            Some((folders, name)) => self
                .folder(folders)
                .and_then(|dir| dir.found(name))
                .map_err(|err| failed(&err))?,
            None => None,
        };
        Ok(Found { at, stat })
    }

    /// A path whose rest isn't there. The rest has to be plain names.
    fn nothing(&self, mut at: At, todo: Vec<Next>) -> Result<Found, No> {
        for next in todo.into_iter().rev() {
            match next {
                Next::Name(name) if RelPath::new(name.as_bytes()).is_some() => at.0.push(name),
                _ => return Err(outside()),
            }
        }
        if at.rel().is_none() {
            return Err(outside());
        }
        Ok(Found { at, stat: None })
    }

    /// The steps a link's target takes, and whether they start at the top.
    /// None for one that starts elsewhere.
    fn steps(&self, target: &Path) -> Option<(bool, Vec<Next>)> {
        let from_top = target.is_absolute();
        let rest = if from_top {
            target.strip_prefix(&self.path).ok()?
        } else {
            target
        };
        let steps = rest.components().filter_map(|part| match part {
            Component::Normal(name) => Some(name.to_str().map(|name| Next::Name(name.to_owned()))),
            Component::ParentDir => Some(Some(Next::Up)),
            Component::CurDir => None,
            Component::Prefix(_) | Component::RootDir => Some(None),
        });
        Some((from_top, steps.collect::<Option<_>>()?))
    }
}

/// Whether a disk may take `name` for another one than it writes: some fold
/// or leave out characters past ASCII, and Windows makes up short names with
/// a `~`. The plain ways to write `.git` are no path to begin with.
fn other_name(name: &str) -> bool {
    !name.is_ascii() || name.contains('~')
}

/// `path` with `/` between its parts, when it's text.
pub(super) fn slashed(path: &Path) -> Option<String> {
    let parts: Option<Vec<&str>> = path.iter().map(|part| part.to_str()).collect();
    Some(parts?.join("/"))
}

/// What a path out of the files says.
pub(super) fn outside() -> No {
    No::new(FilesWhy::Outside, OUTSIDE)
}

/// What a path with nothing at it says.
pub(super) fn missing(at: &At) -> No {
    No::new(FilesWhy::Missing, format!("{} isn't there.", at.text()))
}

/// Why the disk said no.
pub(super) fn failed(err: &io::Error) -> No {
    use io::ErrorKind as Kind;
    let why = match err.kind() {
        Kind::NotFound | Kind::NotADirectory => FilesWhy::Missing,
        Kind::PermissionDenied | Kind::ReadOnlyFilesystem => FilesWhy::Denied,
        Kind::StorageFull | Kind::QuotaExceeded => FilesWhy::NoSpace,
        Kind::AlreadyExists => FilesWhy::Exists,
        _ if is_link(err) => FilesWhy::Changed,
        _ => FilesWhy::Failed,
    };
    let said = match why {
        FilesWhy::Missing => "It isn't there anymore.".to_owned(),
        FilesWhy::Denied => "This device's file rights don't allow it.".to_owned(),
        FilesWhy::NoSpace => "The disk is full.".to_owned(),
        FilesWhy::Exists => "There's something there already.".to_owned(),
        FilesWhy::Changed => "It changed just now. Try again.".to_owned(),
        _ => format!("The disk said no: {err}"),
    };
    No::new(why, said)
}

/// Whether an open found a link where a folder or a file was a moment ago.
#[cfg(unix)]
fn is_link(err: &io::Error) -> bool {
    err.raw_os_error() == Some(libc::ELOOP)
}

#[cfg(not(unix))]
fn is_link(_err: &io::Error) -> bool {
    false
}
