// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What git ignores in a folder tree, for a walk and for a look in one
//! folder. A repository can hold anything under the name `.gitignore`, such
//! as a link to a file that never ends or a pipe that nobody writes. So the
//! patterns are read here and not by the walk: from plain files only, up to
//! a limit, and through folders opened one at a time. Git itself follows no
//! link there either.

use std::fs;
use std::io::Read;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::Match;
use maxhq_core::git;
use maxhq_core::secret_names::is_passing;
use maxhq_transfer::beneath::Dir;

/// The name of the files with patterns.
pub(crate) const IGNORES: &str = ".gitignore";

/// The most of one such file that's read.
const MOST: u64 = 256 * 1024;

/// What git ignores below one folder. It keeps the patterns on the way to
/// the folder it was last asked about, so asking folder by folder, as a walk
/// does, reads each folder's patterns once.
///
/// A file git tracks anyway counts as ignored when a pattern names it.
pub(crate) struct Ignores {
    /// The folder every path starts from, or none to ignore nothing.
    top: Option<PathBuf>,
    /// How much of a path leads to the folder someone picked. That one and
    /// the ones around it aren't ignored, whatever a pattern says.
    picked: usize,
    /// The patterns that hold everywhere: the repository's `info/exclude`,
    /// then your own.
    everywhere: Arc<OnceLock<[Gitignore; 2]>>,
    /// The folder last asked about, which most of a walk's names share with
    /// the one before.
    folder: String,
    /// The top, then each folder on the way to that one.
    way: Vec<Level>,
}

/// One folder on the way.
struct Level {
    name: String,
    /// Where the names in it start in a path.
    starts: usize,
    patterns: Option<Gitignore>,
    ignored: bool,
}

impl Ignores {
    /// What git ignores below `top`, or nothing without one.
    pub(crate) fn new(top: Option<PathBuf>) -> Self {
        Self {
            top,
            picked: 0,
            everywhere: Arc::default(),
            folder: String::new(),
            way: Vec::new(),
        }
    }

    /// The same for a walk that starts in `folder`, which someone picked.
    pub(crate) fn starting_in(self, folder: &str) -> Self {
        Self {
            picked: folder.len(),
            ..self
        }
    }

    /// Another one for the same tree, for a thread of its own.
    pub(crate) fn another(&self) -> Self {
        Self {
            top: self.top.clone(),
            picked: self.picked,
            everywhere: Arc::clone(&self.everywhere),
            folder: String::new(),
            way: Vec::new(),
        }
    }

    /// Whether git ignores what's at `path`, which goes from the top with `/`
    /// between its parts, or a folder around it.
    pub(crate) fn ignored(&mut self, path: &str, is_folder: bool) -> bool {
        // What a save leaves behind when it's stopped is no one's work.
        if path.rsplit('/').next().is_some_and(is_passing) {
            return true;
        }
        if self.top.is_none() {
            return false;
        }
        if self.way.is_empty() {
            self.way.push(Level {
                name: String::new(),
                starts: 0,
                patterns: self.patterns_in(""),
                ignored: false,
            });
        }
        let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
        if folder != self.folder {
            self.go(folder);
            folder.clone_into(&mut self.folder);
        }
        self.matches(path, is_folder)
    }

    /// Goes to `folder`, from where the way to it parts from the last one.
    fn go(&mut self, folder: &str) {
        let (mut depth, mut starts) = (1, 0);
        for name in folder.split('/').filter(|name| !name.is_empty()) {
            let path = &folder[..starts + name.len()];
            starts = path.len() + 1;
            if self.way.get(depth).is_none_or(|level| level.name != name) {
                self.way.truncate(depth);
                let ignored = path.len() > self.picked && self.matches(path, true);
                self.way.push(Level {
                    name: name.to_owned(),
                    starts,
                    patterns: (!ignored).then(|| self.patterns_in(path)).flatten(),
                    ignored,
                });
            }
            depth += 1;
        }
        self.way.truncate(depth);
    }

    /// The patterns that `folder` has of its own.
    fn patterns_in(&self, folder: &str) -> Option<Gitignore> {
        let top = self.top.as_ref()?;
        // Most folders have none, which a look by the path tells at once. What
        // is there opens a folder at a time.
        let there = fs::symlink_metadata(top.join(folder).join(IGNORES));
        if !there.is_ok_and(|found| found.is_file()) {
            return None;
        }
        let names = folder.split('/').filter(|name| !name.is_empty());
        let names: Vec<String> = names.map(str::to_owned).collect();
        patterns(&Dir::open(top).ok()?.dir(&names).ok()?, IGNORES)
    }

    /// What the patterns on the way say of `path`, the nearest first.
    fn matches(&self, path: &str, is_folder: bool) -> bool {
        if self.way.last().is_some_and(|level| level.ignored) {
            return true;
        }
        for level in self.way.iter().rev() {
            let found = (level.patterns.as_ref()).map_or(Match::None, |it| {
                it.matched(&path[level.starts..], is_folder)
            });
            if !found.is_none() {
                return found.is_ignore();
            }
        }
        let everywhere = self.everywhere.get_or_init(|| {
            let shared = self.top.as_deref().and_then(git::shared_dir);
            let info =
                shared.and_then(|shared| Dir::open(&shared).ok()?.subdir("info".as_ref()).ok());
            let excluded = info.and_then(|info| patterns(&info, "exclude"));
            [
                excluded.unwrap_or_else(Gitignore::empty),
                Gitignore::global().0,
            ]
        });
        everywhere
            .iter()
            .map(|patterns| patterns.matched(path, is_folder))
            .find(|found| !found.is_none())
            .is_some_and(|found| found.is_ignore())
    }
}

/// The patterns in the file `name` in `dir`.
fn patterns(dir: &Dir, name: &str) -> Option<Gitignore> {
    let file = dir.read_regular(name).ok()?;
    let mut bytes = Vec::new();
    file.take(MOST).read_to_end(&mut bytes).ok()?;
    // Paths are given from the folder the patterns are in, so their root is
    // only a name.
    let mut builder = GitignoreBuilder::new("/");
    for line in String::from_utf8_lossy(&bytes).lines() {
        // A pattern that doesn't parse is one git passes over too.
        let _ = builder.add_line(None, line);
    }
    builder.build().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    #[test]
    fn the_nearest_patterns_win_and_an_ignored_folder_takes_all_in_it_along() {
        let temp = TempDir::new();
        let root = temp.path();
        fs::create_dir_all(root.join("a/b/c")).unwrap();
        fs::create_dir_all(root.join("out/deep")).unwrap();
        fs::write(root.join(".gitignore"), "/out\n*.log\n!keep.log\n").unwrap();
        fs::write(root.join("a/.gitignore"), "keep.log\n/b/c/\n").unwrap();
        fs::write(root.join("out/.gitignore"), "!*\n").unwrap();
        let mut ignores = Ignores::new(Some(root.to_owned()));
        // In no order, so the way is left and taken again.
        for _ in 0..2 {
            for (path, is_folder, ignored) in [
                ("x.log", false, true),
                ("a/b/x.log", false, true),
                ("keep.log", false, false),
                ("a/b/keep.log", false, true),
                ("a/b/c", true, true),
                ("a/b/c", false, false),
                ("a/b/c/d", false, true),
                ("a/b/d", false, false),
                ("out", true, true),
                ("out/deep/x", false, true),
                ("b/keep.log", false, false),
            ] {
                assert_eq!(ignores.ignored(path, is_folder), ignored, "{path}");
            }
        }
        let mut picked = ignores.another().starting_in("out");
        assert!(!picked.ignored("out/deep", true));
        let mut nothing = Ignores::new(None);
        assert!(!nothing.ignored("x.log", false));
        assert!(nothing.ignored("a/.maxhq-1a2b3c4d-0123456789ab.new", false));
    }
}
