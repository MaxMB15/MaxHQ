// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a checkout holds at one moment, read without changing anything in
//! it: no commit, branch, stash or index of the repository's moves, and
//! every object git makes on the way stays in a folder of our own.
//!
//! [`Reader::list`] names the files that differ from the last commit, with
//! what each one is. [`Reader::take`] makes a [`Snapshot`] of all of them,
//! staged and not, as the trees git would commit, and [`Snapshot::differs`]
//! says whether a checkout holds what another one did. What to do with
//! either, what to leave out and what to tell you about it are the
//! caller's.
//!
//! The trees hold files as git stores them, so two checkouts that write
//! line endings their own way, or keep big files with Git LFS, still
//! compare as the same. Git's own filters run for that, as they do for a
//! commit. A program the repository's config names only runs when the
//! caller's [`Git`] lets it, as `crate::changes` says.
//!
//! Someone may be writing in the checkout meanwhile. A file that changes
//! while it's read is read again, and one that keeps changing fails the
//! read rather than land half old and half new.

use std::collections::{BTreeMap, HashSet};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use maxhq_transfer::beneath::{self, stat_file, Dir};

use super::git::{Git, Scratch, Tree};

/// How often a checkout that changes while it's read is read again.
const TRIES: usize = 5;

/// Why a read gives up on a checkout that's being written in.
const BUSY: &str = "files in the folder keep changing while they're read";

/// A path from a checkout's top folder as git gives it, with `/` between
/// parts. On Unix that's any bytes.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct Name(pub(crate) Vec<u8>);

impl Name {
    /// Where it is under `root`.
    pub(crate) fn under(&self, root: &Path) -> PathBuf {
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            root.join(std::ffi::OsStr::from_bytes(&self.0))
        }
        #[cfg(not(unix))]
        root.join(self.text())
    }

    /// It as a person reads it.
    pub(crate) fn text(&self) -> String {
        String::from_utf8_lossy(&self.0).into_owned()
    }
}

/// The names in a list that ends each one with a zero byte.
pub(crate) fn split(listed: &[u8]) -> Vec<Name> {
    listed
        .split(|&byte| byte == 0)
        .filter(|name| !name.is_empty())
        .map(|name| Name(name.to_vec()))
        .collect()
}

/// What's at a name in the folder now. A link is never followed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    File {
        bytes: u64,
        /// Whether it can be run, which Windows doesn't say.
        runs: bool,
    },
    Link {
        /// Where it points, as it's written.
        target: PathBuf,
    },
    /// A folder, such as a submodule's.
    Folder,
    /// Nothing, so the file was deleted.
    Gone,
}

/// What differs from a checkout's last commit.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Listing {
    /// The files that were changed, staged, added or deleted, and the new
    /// ones git neither tracks nor ignores.
    pub(crate) files: BTreeMap<Name, Kind>,
    /// The repositories of their own in it, such as submodules, whose
    /// files aren't this one's.
    pub(crate) repos: Vec<Name>,
    /// The changed files git was told to overlook, with
    /// `update-index --assume-unchanged` or `--skip-worktree`. No list of
    /// changes has them, and neither does a snapshot.
    pub(crate) overlooked: Vec<Name>,
    /// Set when git was told not to look for new files, so `files` has
    /// none, and neither does a snapshot.
    pub(crate) no_new: bool,
}

/// What a checkout holds, as the trees git would commit. Two with the same
/// state are on the same commit, with the same staged and the same files
/// beside them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct State {
    /// The commit it's on.
    pub(crate) head: String,
    /// The tree of what's staged.
    pub(crate) staged: String,
    /// The tree of every file that's there and not ignored, with its mode,
    /// and where a link points.
    pub(crate) files: String,
}

/// A checkout's [`State`], with the objects that only it needed so far.
pub(crate) struct Snapshot {
    pub(crate) state: State,
    scratch: Scratch,
}

/// What differs between two states.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Difference {
    /// They're on different commits.
    Commit,
    /// A file is staged in another form: this one, when the other state's
    /// objects are still known.
    Staged(Option<Name>),
    /// The same of a file that's there.
    File(Option<Name>),
}

/// Reads one checkout with `git`, which runs at its top folder.
#[derive(Clone, Copy)]
pub(crate) struct Reader<'a> {
    pub(crate) git: &'a Git<'a>,
    pub(crate) tree: &'a Tree,
}

impl Reader<'_> {
    /// Lists what differs from the last commit. With a [`Git`] whose
    /// filters are off a file that only looks changed may be in it.
    pub(crate) fn list(&self) -> Result<Listing, String> {
        let scratch = self.scratch()?;
        self.refresh(&scratch)?;
        let staged = [
            "diff-index",
            "--cached",
            "--name-only",
            "-z",
            "--no-renames",
            "HEAD",
            "--",
        ];
        let mut names = self.names(&scratch, &staged)?;
        names.extend(self.changed(&scratch)?);
        let no_new = self.told_not_to_look()?;
        let mut repos = Vec::new();
        if !no_new {
            for name in self.names(&scratch, NEW)? {
                // A name that ends in a slash is another repository.
                if name.0.ends_with(b"/") {
                    repos.push(name);
                } else {
                    names.push(name);
                }
            }
        }
        for (mode, name) in self.tracked()? {
            if mode == SUBMODULE && name.under(&self.tree.root).join(".git").exists() {
                repos.push(name);
            }
        }
        let files = names.into_iter().map(|name| {
            let kind = kind_of(&name.under(&self.tree.root));
            (name, kind)
        });
        Ok(Listing {
            files: files.collect(),
            repos,
            overlooked: self.overlooked(&scratch)?,
            no_new,
        })
    }

    /// Every file git tracks, with its mode as git writes one.
    pub(crate) fn tracked(&self) -> Result<Vec<(String, Name)>, String> {
        let listed = self.git.command(["ls-files", "-s", "-z"]);
        let listed = split(&self.git.must(listed, None)?);
        // `<mode> <object> <stage>`, a tab and the path.
        let entry = |Name(line): Name| {
            let tab = line.iter().position(|&byte| byte == b'\t')?;
            let mode = line.split(|&byte| byte == b' ').next()?;
            let mode = String::from_utf8_lossy(mode).into_owned();
            Some((mode, Name(line[tab + 1..].to_vec())))
        };
        Ok(listed.into_iter().filter_map(entry).collect())
    }

    /// What git ignores, with a folder it ignores as one name that ends in
    /// a slash. None when git was told not to look for new files.
    pub(crate) fn ignored(&self) -> Result<Vec<Name>, String> {
        if self.told_not_to_look()? {
            return Ok(Vec::new());
        }
        let args = [
            "status",
            "--porcelain",
            "-z",
            "--no-renames",
            "--ignore-submodules=all",
            "--untracked-files=all",
            "--ignored=matching",
        ];
        let scratch = self.scratch()?;
        let listed = self.names(&scratch, &args)?;
        let name = |entry: Name| Some(Name(entry.0.strip_prefix(b"!! ")?.to_vec()));
        Ok(listed.into_iter().filter_map(name).collect())
    }

    /// Takes a snapshot of the checkout as it is now.
    pub(crate) fn take(&self) -> Result<Snapshot, String> {
        let new = if self.told_not_to_look()? {
            None
        } else {
            Some(NEW)
        };
        for _ in 0..TRIES {
            let head = self.head()?;
            let scratch = self.scratch()?;
            let staged = self.write_tree(&scratch)?;
            self.refresh(&scratch)?;
            let files = self.settle(&scratch, new, &HashSet::new())?;
            // A commit, or a change to what's staged, may have come between.
            if self.head()? == head && self.write_tree(&self.scratch()?)? == staged {
                let state = State {
                    head,
                    staged,
                    files,
                };
                return Ok(Snapshot { state, scratch });
            }
        }
        Err(BUSY.to_owned())
    }

    /// Takes a snapshot of a checkout that should hold the files of the
    /// tree `like`. It reads every file, and takes nothing the index says
    /// of them, so it tells what's on the disk. Each file that isn't in
    /// `like` counts, ignored or not, but for those in `beside`.
    pub(crate) fn take_whole(
        &self,
        like: &str,
        beside: &HashSet<Name>,
    ) -> Result<Snapshot, String> {
        let head = self.head()?;
        let staged = self.write_tree(&self.scratch()?)?;
        let scratch = self.scratch()?;
        // From an empty index, since git keeps what one says of a file it
        // has already.
        for args in [["read-tree", "--empty"], ["read-tree", like]] {
            let mut command = self.git.command(args);
            scratch.hand_to(&mut command);
            self.git.must(command, None)?;
        }
        self.refresh(&scratch)?;
        let files = self.settle(&scratch, Some(ANY), beside)?;
        let state = State {
            head,
            staged,
            files,
        };
        Ok(Snapshot { state, scratch })
    }

    /// The commit it's on.
    fn head(&self) -> Result<String, String> {
        let head = self.git.commit("HEAD")?;
        head.ok_or_else(|| "the repository has no commit yet".to_owned())
    }

    /// A folder of our own, with a copy of the checkout's index.
    fn scratch(&self) -> Result<Scratch, String> {
        Scratch::new(self.tree, None, self.git)
    }

    /// The names a command prints that reads the index in `scratch`.
    fn names(&self, scratch: &Scratch, args: &[&str]) -> Result<Vec<Name>, String> {
        let mut command = self.git.command(args);
        scratch.hand_to(&mut command);
        Ok(split(&self.git.must(command, None)?))
    }

    /// The files that aren't as the index in `scratch` has them. A
    /// repository in this one counts as it is.
    fn changed(&self, scratch: &Scratch) -> Result<Vec<Name>, String> {
        let args = ["diff-files", "--name-only", "-z", "--ignore-submodules=all"];
        self.names(scratch, &args)
    }

    /// Has the index in `scratch` know which files only look changed.
    fn refresh(&self, scratch: &Scratch) -> Result<(), String> {
        let args = ["update-index", "-q", "--ignore-submodules", "--refresh"];
        let mut command = self.git.command(args);
        scratch.hand_to(&mut command);
        // It says no when a file did change, which the next call finds.
        self.git.says_yes(command).map(drop)
    }

    /// The tree of what the index in `scratch` holds.
    fn write_tree(&self, scratch: &Scratch) -> Result<String, String> {
        // A partial clone lacks contents it never needed.
        let mut command = self.git.command(["write-tree", "--missing-ok"]);
        scratch.hand_to(&mut command);
        let printed = self.git.must(command, None)?;
        Ok(String::from_utf8_lossy(&printed).trim().to_owned())
    }

    /// Reads the files that aren't as the index in `scratch` has them into
    /// it, with the ones the `new` command lists but for those in `beside`,
    /// until nothing more changed. Gives the tree of all of them.
    fn settle(
        &self,
        scratch: &Scratch,
        new: Option<&[&str]>,
        beside: &HashSet<Name>,
    ) -> Result<String, String> {
        let mut last = None;
        for _ in 0..TRIES {
            // Git notes when each file it read had changed last, before it
            // read it. So one that's written to after that shows up here the
            // next time round.
            let mut loose = self.changed(scratch)?;
            if let Some(args) = new {
                loose.extend(self.names(scratch, args)?);
            }
            loose.retain(|name| !name.0.ends_with(b"/") && !beside.contains(name));
            if !loose.is_empty() {
                self.read_in(scratch, &loose)?;
            }
            let files = self.write_tree(scratch)?;
            // One that was touched and holds the same is fine.
            if loose.is_empty() || last.as_ref() == Some(&files) {
                return Ok(files);
            }
            last = Some(files);
        }
        Err(BUSY.to_owned())
    }

    /// Reads the files by `names` into the index in `scratch`, and takes
    /// the ones that are gone out of it.
    fn read_in(&self, scratch: &Scratch, names: &[Name]) -> Result<(), String> {
        let args = [
            // A file whose line endings git would change for good is still
            // taken as a commit would take it.
            "-c",
            "core.safecrlf=false",
            "update-index",
            "--add",
            "--remove",
            "--replace",
            "-z",
            "--stdin",
        ];
        self.hand_over(scratch, &args, names)
    }

    fn hand_over(&self, scratch: &Scratch, args: &[&str], names: &[Name]) -> Result<(), String> {
        let mut list = Vec::new();
        for name in names {
            list.extend_from_slice(&name.0);
            list.push(0);
        }
        let mut command = self.git.command(args);
        scratch.hand_to(&mut command);
        self.git.must(command, Some(list)).map(drop)
    }

    /// The changed files git was told to overlook. It clears those marks in
    /// `scratch`.
    fn overlooked(&self, scratch: &Scratch) -> Result<Vec<Name>, String> {
        let mut marked = Vec::new();
        for Name(line) in self.names(scratch, &["ls-files", "-v", "-z"])? {
            // A letter, a space and the path: `S` for one to skip, and any
            // in lower case for one to take as unchanged. A sparse checkout
            // marks files that aren't in the folder the first way.
            let (Some(&mark), Some(path)) = (line.first(), line.get(2..)) else {
                continue;
            };
            let name = Name(path.to_vec());
            let there = || kind_of(&name.under(&self.tree.root)) != Kind::Gone;
            if mark.is_ascii_lowercase() || (mark == b'S' && there()) {
                marked.push(name);
            }
        }
        if marked.is_empty() {
            return Ok(Vec::new());
        }
        for clear in ["--no-assume-unchanged", "--no-skip-worktree"] {
            let args = ["update-index", clear, "-z", "--stdin"];
            self.hand_over(scratch, &args, &marked)?;
        }
        self.refresh(scratch)?;
        let changed: HashSet<Name> = self.changed(scratch)?.into_iter().collect();
        marked.retain(|name| changed.contains(name));
        Ok(marked)
    }

    /// Whether git was told not to look for new files, as in a repository
    /// over a folder full of other things.
    fn told_not_to_look(&self) -> Result<bool, String> {
        let args = ["config", "--get", "status.showUntrackedFiles"];
        let look = self.git.maybe(args)?;
        Ok(matches!(look.as_deref(), Some("no" | "false")))
    }
}

/// Lists the files git neither tracks nor ignores, and every one it
/// doesn't track.
const NEW: &[&str] = &["ls-files", "--others", "--exclude-standard", "-z"];
const ANY: &[&str] = &["ls-files", "--others", "-z"];

/// The mode git gives a submodule.
const SUBMODULE: &str = "160000";

impl Snapshot {
    /// Has a command see the objects only this snapshot needs, beside the
    /// repository's own. What it writes goes with them.
    pub(crate) fn hand_to(&self, command: &mut std::process::Command) {
        self.scratch.hand_to(command);
    }

    /// What differs from `other`, or none when the two hold the same.
    /// `git` runs in this snapshot's checkout.
    pub(crate) fn differs(
        &self,
        git: &Git<'_>,
        other: &State,
    ) -> Result<Option<Difference>, String> {
        let State {
            head,
            staged,
            files,
        } = &self.state;
        if *head != other.head {
            return Ok(Some(Difference::Commit));
        }
        for (one, two, found) in [
            (staged, &other.staged, Difference::Staged as fn(_) -> _),
            (files, &other.files, Difference::File),
        ] {
            if one != two {
                let args = ["diff-tree", "-r", "-z", "--name-only", one, two];
                let mut command = git.command(args);
                self.hand_to(&mut command);
                let names = git.must(command, None).unwrap_or_default();
                return Ok(Some(found(split(&names).into_iter().next())));
            }
        }
        Ok(None)
    }
}

/// What's at `path` now.
pub(crate) fn kind_of(path: &Path) -> Kind {
    let Ok(meta) = path.symlink_metadata() else {
        return Kind::Gone;
    };
    if meta.is_symlink() {
        return Kind::Link {
            target: std::fs::read_link(path).unwrap_or_default(),
        };
    }
    if meta.is_dir() {
        return Kind::Folder;
    }
    Kind::File {
        bytes: meta.len(),
        runs: beneath::executable(&meta),
    }
}

/// Reads the file at `path` under `root` as it is on the disk, for one git
/// has no say in. No part of `path` may be a link. One over `limit` bytes
/// fails, and so does one that keeps changing while it's read.
pub(crate) fn read_still(root: &Path, path: &str, limit: u64) -> io::Result<Vec<u8>> {
    let mut folders: Vec<String> = path.split('/').map(str::to_owned).collect();
    let name = folders.pop().ok_or(io::ErrorKind::InvalidInput)?;
    let folder = Dir::open(root)?.dir_by_parts(&folders)?;
    for _ in 0..TRIES {
        let mut file = folder.read_regular(&name)?;
        let before = stat_file(&file)?.stamp();
        let mut bytes = Vec::new();
        Read::by_ref(&mut file)
            .take(limit.saturating_add(1))
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            return Err(io::Error::other("it's too big"));
        }
        // It's the same file by that name still, and nobody wrote to it.
        let after = stat_file(&file)?.stamp();
        let there = stat_file(&folder.read_regular(&name)?)?.stamp();
        if before == after && after == there {
            return Ok(bytes);
        }
    }
    Err(io::Error::other(BUSY))
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use super::*;
    use crate::changes::tests::Repo;

    /// Reads `repo` with every filter it names allowed to run.
    fn with<T>(repo: &Repo, read: impl FnOnce(Reader<'_>) -> T) -> T {
        let git = Git::new(&repo.root, None, Instant::now() + Duration::from_secs(60));
        let tree = git.tree().unwrap().unwrap();
        let reader = Reader {
            git: &git,
            tree: &tree,
        };
        read(reader)
    }

    fn name(text: &str) -> Name {
        Name(text.as_bytes().to_vec())
    }

    fn state(repo: &Repo) -> State {
        with(repo, |reader| reader.take().unwrap().state)
    }

    #[test]
    fn a_listing_has_what_each_file_is_now_and_names_what_git_overlooks() {
        let repo = Repo::new();
        repo.write("kept.txt", "mine\n");
        repo.write("same.txt", "same\n");
        repo.commit("more");
        repo.write("a.txt", "changed\n");
        repo.git(&["mv", "move me.txt", "moved.txt"]);
        fs::remove_file(repo.root.join("gone.txt")).unwrap();
        repo.write("new.txt", "new\n");
        repo.git(&["init", "-q", "loose"]);
        repo.write("kept.txt", "not for anyone\n");
        repo.git(&["update-index", "--skip-worktree", "kept.txt"]);
        repo.git(&["update-index", "--assume-unchanged", "same.txt"]);
        let before = repo.insides();

        let listing = with(&repo, |reader| reader.list().unwrap());
        let file = |bytes| Kind::File { bytes, runs: false };
        assert_eq!(
            listing.files,
            BTreeMap::from([
                (name("a.txt"), file(8)),
                (name("gone.txt"), Kind::Gone),
                (name("move me.txt"), Kind::Gone),
                (name("moved.txt"), file(24)),
                (name("new.txt"), file(4)),
            ])
        );
        assert_eq!(listing.repos, [name("loose/")]);
        assert_eq!(
            listing.overlooked,
            [name("kept.txt")],
            "the other is the same"
        );
        assert!(!listing.no_new);
        assert_eq!(repo.insides(), before, "a listing writes nothing");

        repo.git(&["config", "status.showUntrackedFiles", "no"]);
        let listing = with(&repo, |reader| reader.list().unwrap());
        assert!(listing.no_new);
        assert!(!listing.files.contains_key(&name("new.txt")));
    }

    #[test]
    fn two_states_are_the_same_only_when_all_of_them_is() {
        let repo = Repo::new();
        repo.write("a.txt", "staged\n");
        repo.git(&["add", "a.txt"]);
        repo.write("a.txt", "changed\n");
        repo.write("new.txt", "new\n");
        let before = repo.insides();
        let first = state(&repo);
        assert_eq!(state(&repo), first);
        assert_eq!(repo.insides(), before, "a snapshot writes nothing");

        let differs = |repo: &Repo| {
            with(repo, |reader| {
                let taken = reader.take().unwrap();
                taken.differs(reader.git, &first).unwrap()
            })
        };
        assert_eq!(differs(&repo), None);
        repo.write("new.txt", "newer\n");
        assert_eq!(differs(&repo), Some(Difference::File(None)));
        // Once the objects of the first are known, so is which file.
        repo.git(&["add", "new.txt"]);
        repo.git(&["write-tree"]);
        repo.write("new.txt", "new\n");
        repo.git(&["reset", "-q", "new.txt"]);
        repo.git(&["add", "a.txt"]);
        assert!(matches!(differs(&repo), Some(Difference::Staged(_))));
        repo.git(&["commit", "-q", "-m", "more"]);
        assert_eq!(differs(&repo), Some(Difference::Commit));
    }

    #[test]
    fn a_change_in_the_second_git_wrote_its_index_still_counts() {
        let repo = Repo::new();
        // Git as Linux and macOS builds it keeps whole seconds of a file's
        // time, and this setting has every build do so.
        repo.git(&["config", "core.checkStat", "minimal"]);
        let path = repo.root.join("a.txt");
        let text = fs::read_to_string(&path).unwrap();
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        let second = UNIX_EPOCH + Duration::from_secs(now.as_secs() - 1_000);
        let in_that_second = |path: &Path| {
            let file = fs::File::options().write(true).open(path).unwrap();
            file.set_modified(second).unwrap();
        };
        in_that_second(&path);
        repo.git(&["update-index", "--refresh"]);
        // The index was written in the second the file was, and the file
        // changed again in it, to as many bytes. Only the index's own time
        // tells git to read the file again.
        in_that_second(&repo.root.join(".git/index"));
        fs::write(&path, text.to_uppercase()).unwrap();
        in_that_second(&path);
        let files = state(&repo).files;
        repo.git(&["add", "-A"]);
        assert_eq!(files, repo.git(&["write-tree"]), "the change was missed");
    }

    #[test]
    fn a_whole_snapshot_reads_the_disk_and_not_what_the_index_says() {
        let repo = Repo::new();
        let files = state(&repo).files;
        let path = repo.root.join("a.txt");
        let text = fs::read_to_string(&path).unwrap();
        repo.git(&["config", "core.trustctime", "false"]);
        repo.git(&["config", "core.checkStat", "minimal"]);
        // The same length and time, so only its bytes tell. The time is long
        // ago, since git doesn't believe an index that's as old as a file.
        let long_ago = std::time::SystemTime::now() - Duration::from_secs(1_000);
        let write = |text: &str| {
            fs::write(&path, text).unwrap();
            let file = fs::File::options().write(true).open(&path).unwrap();
            file.set_modified(long_ago).unwrap();
        };
        write(&text);
        repo.git(&["update-index", "--refresh"]);
        write(&text.to_uppercase());
        assert_eq!(state(&repo).files, files, "the index passes it by");
        let whole = |beside: &[&str]| {
            with(&repo, |reader| {
                let beside = beside.iter().map(|one| name(one)).collect();
                let taken = reader.take_whole(&files, &beside).unwrap();
                let sent = State {
                    files: files.clone(),
                    ..taken.state.clone()
                };
                taken.differs(reader.git, &sent).unwrap()
            })
        };
        assert_eq!(whole(&[]), Some(Difference::File(Some(name("a.txt")))));
        write(&text);
        assert_eq!(whole(&[]), None);
        // A file that doesn't belong counts, even one git ignores.
        repo.write(".git/info/exclude", "*.log\n");
        repo.write("x.log", "x\n");
        assert_eq!(whole(&[]), Some(Difference::File(Some(name("x.log")))));
        assert_eq!(whole(&["x.log"]), None);
    }

    #[test]
    fn a_file_is_read_whole_through_no_link_and_up_to_its_limit() {
        let repo = Repo::new();
        repo.write("deep/.env", "KEY=1\n");
        let read = |path: &str, limit| read_still(&repo.root, path, limit);
        assert_eq!(read("deep/.env", 6).unwrap(), b"KEY=1\n");
        assert!(read("deep/.env", 5).is_err());
        assert!(read("deep", 100).is_err());
        assert!(read("../repo/a.txt", 100).is_err());
        // A write of the same length still tells.
        let at = repo.root.join("deep/.env");
        let stamp = || stat_file(&fs::File::open(&at).unwrap()).unwrap().stamp();
        let (before, then) = (stamp(), fs::metadata(&at).unwrap().modified().unwrap());
        fs::write(&at, "KEY=2\n").unwrap();
        let file = fs::File::options().write(true).open(&at).unwrap();
        file.set_modified(then + Duration::from_secs(1)).unwrap();
        assert_ne!(stamp(), before);
        let way = repo.root.join("way");
        if maxhq_core::fs_ext::symlink(repo.root.join("deep"), &way).is_ok() {
            assert!(read("way/.env", 100).is_err());
        }
    }

    /// The filters are shell scripts, so this runs on Unix.
    #[cfg(unix)]
    #[test]
    fn a_file_thats_written_while_its_read_is_read_again() {
        use crate::testing::fake_program;

        let writes = |times: u32| {
            let repo = Repo::new();
            let root = repo.root.display();
            let count = repo.temp.path().join("count");
            // It writes to the file once git opened it, the first times.
            let script = format!(
                "#!/bin/sh\ncat\necho x >> '{count}'\n\
                 [ \"$(wc -l < '{count}')\" -gt {times} ] || echo more >> '{root}/a.txt'\n",
                count = count.display()
            );
            let program = fake_program(repo.temp.path(), "writes", &script);
            repo.write(".gitattributes", "a.txt filter=slow\n");
            repo.write("a.txt", "first\n");
            repo.git(&["config", "filter.slow.clean", program.to_str().unwrap()]);
            let taken = with(&repo, |reader| reader.take().map(|taken| taken.state));
            (repo, taken)
        };
        let (repo, taken) = writes(1);
        repo.git(&["config", "filter.slow.clean", "cat"]);
        assert_eq!(taken.unwrap(), state(&repo), "it has what came last");
        let (_, taken) = writes(1_000);
        assert_eq!(taken.unwrap_err(), BUSY);
    }
}
