// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The holding place. A worktree that goes is never deleted at once, whoever
//! asked: its whole folder moves here in one rename, with every file in it,
//! and is deleted for good only days later. So a check that missed something
//! costs nothing but a click on Bring back.
//!
//! `git worktree move` does the move. To git a held worktree is still one of
//! the repository's, in another place, so its index, the log of its HEAD and
//! its own refs stay as they are, and bringing it back is the same move the
//! other way. It's detached meanwhile, so its branch is free, and locked, so
//! `git worktree prune` leaves it alone. Commits that nothing else would keep
//! get a ref under `refs/maxhq/kept/`, since git lets go of what only a log
//! names after a while.
//!
//! A folder that can't move in one step stays where it is: one on another
//! disk, one with a disk mounted in it, or one git won't move, as with
//! submodules. Nothing here deletes such a one another way.
//!
//! The final deletion touches only a folder in here that has a mark of its
//! own, goes by descriptor and follows no link.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use maxhq_os::{backup, fsmode};
use maxhq_protocol::clean_up::CleanedUp;
use maxhq_protocol::time::Timestamp;
use maxhq_transfer::folder_bytes;
use serde::{Deserialize, Serialize};
use tracing::{info, warn};

use super::rows::Rows;
use super::sentence;
use crate::changes::git::Git;
use crate::db::Db;
use crate::worktrees::{blocking, ours, remove_tree, there, within};

/// The folder in the data folder that holds them.
pub const DIR: &str = "held-worktrees";

/// The file beside a held folder that says it's one, and which.
const MARK: &str = "held.json";

/// What a held folder is called, beside its mark.
const TREE: &str = "tree";

/// Where the refs that keep commits go, each worktree's under its ID.
pub(crate) const KEPT_REFS: &str = "refs/maxhq/kept";

/// The most commits that get a ref. A worktree with more stays where it is,
/// since the rest would be lost.
const MAX_KEPT: usize = if cfg!(test) { 20 } else { 5_000 };

/// How long git may take to say what only a worktree names.
const WITHIN: Duration = Duration::from_secs(120);

/// Held while a worktree goes in or comes out, and while one's deletion
/// begins, so none is brought back and deleted at once.
static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const GONE: &str = "MaxHQ doesn't hold that any more.";

/// A removal as it's stored.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Removal {
    /// What a client sees of it.
    #[serde(flatten)]
    pub(super) shown: CleanedUp,
    /// Set once its deletion for good began, so nobody gets half of it back.
    #[serde(default)]
    pub(super) going: bool,
    /// Whether it went before all of it was made, so an agent gets a new one
    /// rather than this.
    #[serde(default)]
    pub(super) half_made: bool,
}

/// The mark of a held folder.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Mark {
    id: String,
    /// Where it was, for whoever finds the folder without MaxHQ.
    path: String,
    repo: String,
    half_made: bool,
}

/// A worktree to hold.
pub(crate) struct Ask<'a> {
    /// The repository's main folder.
    pub(crate) repo: &'a Path,
    pub(crate) path: &'a Path,
    /// Bytes it takes, when they were measured.
    pub(crate) bytes: Option<u64>,
    pub(crate) by_itself: bool,
    /// Whether it wasn't all made yet.
    pub(crate) half_made: bool,
}

/// The holding place of the device `db` is for.
fn place(db: &Db) -> Result<PathBuf, String> {
    db.holding()
        .ok_or_else(|| "MaxHQ has no place to hold it.".to_owned())
}

/// Moves a worktree into the holding place, and gives what was written down.
/// The caller made sure that nothing uses it. When it can't move in one step
/// it stays as it is, and the error says why, as a sentence.
pub(crate) async fn hold(db: &Db, ask: Ask<'_>) -> Result<CleanedUp, String> {
    let root = place(db)?;
    let _turn = TURN.lock().await;
    let (at, to) = (ask.path.to_owned(), root.clone());
    blocking(move || can_move(&at, &to)).await??;
    let git = ours(ask.path);
    // It says `HEAD` for one that's detached.
    let head = ["rev-parse", "--symbolic-full-name", "HEAD"];
    let head = within(git.run(head)).await.map_err(sentence)?;
    let branch = head.trim().strip_prefix("refs/heads/").map(str::to_owned);
    let commit = ["rev-parse", "--verify", "HEAD^{commit}"];
    let commit = within(git.run(commit)).await.map_err(sentence)?;
    let removal = Removal {
        shown: CleanedUp {
            id: uuid::Uuid::now_v7().to_string(),
            at: Timestamp::now(),
            repo: ask.repo.display().to_string(),
            path: Some(ask.path.display().to_string()),
            branch,
            commit: commit.trim().to_owned(),
            bytes: ask.bytes,
            by_itself: ask.by_itself,
            held: true,
            taken: false,
        },
        going: false,
        half_made: ask.half_made,
    };
    let folder = root.join(&removal.shown.id);
    let moved = move_in(db, ask.repo, ask.path, &removal, &folder).await;
    if let Err(reason) = moved {
        // Git may have moved it and stumbled after, so what's there decides.
        if matches!(there(&folder.join(TREE)), Ok(false)) {
            undo(db, ask.repo, &removal.shown.id, &folder).await;
            return Err(reason);
        }
        warn!(
            reason,
            id = removal.shown.id,
            "git moved a worktree and stumbled after"
        );
    }
    settle(db, &removal).await;
    info!(path = %ask.path.display(), id = removal.shown.id, "holds a worktree that goes");
    if removal.shown.bytes.is_none() {
        tokio::spawn(measure(db.clone(), removal.shown.id.clone()));
    }
    Ok(removal.shown)
}

/// Notes how much the held worktree `id` takes, which may take a while.
async fn measure(db: Db, id: String) {
    let Some(tree) = folder_of(&db, &id) else {
        return;
    };
    let Ok(Ok(bytes)) = blocking(move || folder_bytes(&tree)).await else {
        return;
    };
    let _turn = TURN.lock().await;
    let rows = Rows(db);
    // It may have gone or come back meanwhile.
    if let Some(mut removal) = rows.removal(&id).filter(|one| !one.going) {
        removal.shown.bytes = Some(bytes);
        if let Err(err) = rows.removing(&removal) {
            warn!(%err, "couldn't note how much a held worktree takes");
        }
    }
}

/// Whether the worktree at `path` can move into `root` in one step, with
/// nothing else losing its way. This blocks.
fn can_move(path: &Path, root: &Path) -> Result<(), String> {
    let failed = |err: io::Error| format!("MaxHQ couldn't look at its folder: {err}.");
    // A worktree has a file there. A main checkout has a folder, and with
    // nothing there git would take the checkout around it for this one.
    let link = path.join(".git").symlink_metadata();
    if !link.is_ok_and(|meta| meta.is_file()) {
        return Err("Something else is in its folder now.".to_owned());
    }
    fsmode::private_dir_all(root).map_err(failed)?;
    if let Err(err) = backup::exclude(root) {
        warn!(err, "held worktrees go into the system's backups");
    }
    if !fsmode::same_volume(path, root).map_err(failed)? {
        return Err(format!(
            "It's on another disk than MaxHQ's own folder, so MaxHQ can't hold it for you. \
             Remove it yourself with git worktree remove {}.",
            path.display()
        ));
    }
    match inside(path).map_err(failed)? {
        Some(Inside::Mount) => Err("Another disk is mounted in it.".to_owned()),
        Some(Inside::Worktree) => Err("Another worktree is in it.".to_owned()),
        None => Ok(()),
    }
}

/// What in a folder keeps it from moving or going.
enum Inside {
    /// Something on another disk.
    Mount,
    /// Another worktree, of any repository, which would lose its way.
    Worktree,
}

/// Looks through the whole folder `top`, without following a link.
fn inside(top: &Path) -> io::Result<Option<Inside>> {
    let mut left = vec![top.to_owned()];
    while let Some(dir) = left.pop() {
        if !fsmode::same_volume(&dir, top)? {
            return Ok(Some(Inside::Mount));
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                left.push(entry.path());
            } else if kind.is_file() && entry.file_name() == ".git" && dir != top {
                let link = fs::read_to_string(entry.path()).unwrap_or_default();
                if link.replace('\\', "/").contains("/worktrees/") {
                    return Ok(Some(Inside::Worktree));
                }
            }
        }
    }
    Ok(None)
}

/// Writes the removal down, keeps its commits, and has git move it.
async fn move_in(
    db: &Db,
    repo: &Path,
    path: &Path,
    removal: &Removal,
    folder: &Path,
) -> Result<(), String> {
    let shown = &removal.shown;
    let mark = Mark {
        id: shown.id.clone(),
        path: path.display().to_string(),
        repo: shown.repo.clone(),
        half_made: removal.half_made,
    };
    let marked = || -> io::Result<()> {
        fsmode::private_dir(folder)?;
        fs::write(folder.join(MARK), serde_json::to_vec_pretty(&mark)?)
    };
    marked().map_err(|err| format!("MaxHQ couldn't make a place to hold it: {err}."))?;
    // Before it moves, so nothing is ever in here that no row names.
    Rows(db.clone()).removing(removal).map_err(|err| {
        warn!(%err, "couldn't write a removal down");
        "MaxHQ couldn't write down that it goes.".to_owned()
    })?;
    let (at, id, branch) = (path.to_owned(), shown.id.clone(), shown.branch.clone());
    blocking(move || keep_commits(&at, &id, branch.as_deref()))
        .await?
        .map_err(sentence)?;
    let to = folder.join(TREE);
    let args = [
        "worktree".as_ref(),
        "move".as_ref(),
        path.as_os_str(),
        to.as_os_str(),
    ];
    within(ours(repo).run(args)).await.map_err(sentence)?;
    Ok(())
}

/// Frees the branch of a held worktree and locks it, which may be done again
/// at any time.
async fn settle(db: &Db, removal: &Removal) {
    let Ok(root) = place(db) else { return };
    let shown = &removal.shown;
    let (repo, tree) = (PathBuf::from(&shown.repo), root.join(&shown.id).join(TREE));
    // Git's note of where it is, when it was stopped before it wrote that.
    let repair = ["worktree".as_ref(), "repair".as_ref(), tree.as_os_str()];
    let _ = within(ours(&repo).run(repair)).await;
    if shown.branch.is_some() {
        let detach = ["update-ref", "--no-deref", "HEAD", &shown.commit];
        if let Err(reason) = within(ours(&tree).run(detach)).await {
            warn!(
                reason,
                id = shown.id,
                "a held worktree still has its branch"
            );
        }
    }
    let reason = "MaxHQ holds it. Bring it back in its settings.";
    let lock = [
        "worktree".as_ref(),
        "lock".as_ref(),
        "--reason".as_ref(),
        reason.as_ref(),
        tree.as_os_str(),
    ];
    // One that's locked already says no.
    let _ = within(ours(&repo).run(lock)).await;
}

/// Forgets a hold that didn't come to pass. The worktree is where it was.
async fn undo(db: &Db, repo: &Path, id: &str, folder: &Path) {
    drop_refs(repo, id).await;
    Rows(db.clone()).not_removed(id);
    let _ = fs::remove_file(folder.join(MARK));
    let _ = fs::remove_dir(folder);
}

/// Gives each commit that only the worktree at `path` names, or the log of
/// its branch, a ref that keeps it. This blocks.
fn keep_commits(path: &Path, id: &str, branch: Option<&str>) -> Result<(), String> {
    let git = Git::new(path, None, Instant::now() + WITHIN);
    let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
    let mut named: HashSet<String> = HashSet::new();
    let mut logs = vec!["HEAD".to_owned()];
    logs.extend(branch.map(|branch| format!("refs/heads/{branch}")));
    for log in logs {
        let show = ["reflog", "show", "--format=%H", &log, "--"];
        named.extend(
            text(git.must(git.command(show), None)?)
                .lines()
                .map(str::to_owned),
        );
    }
    // Such as ORIG_HEAD, and refs that only this worktree has. An older git
    // doesn't list the first kind.
    let format = "--format=%(objectname) %(refname)";
    let all = ["for-each-ref", "--include-root-refs", format];
    let fewer = [
        "for-each-ref",
        format,
        "refs/bisect",
        "refs/worktree",
        "refs/rewritten",
    ];
    let refs = git.must(git.command(all), None);
    let refs = refs.or_else(|_| git.must(git.command(fewer), None))?;
    let shared = ["refs/heads/", "refs/remotes/", "refs/tags/", KEPT_REFS];
    for line in text(refs).lines() {
        if let Some((commit, name)) = line.split_once(' ')
            && !shared.iter().any(|start| name.starts_with(start))
        {
            named.insert(commit.to_owned());
        }
    }
    if named.is_empty() {
        return Ok(());
    }
    // Remote branches don't count: a fetch drops one that went there.
    let asked: String = named.iter().map(|commit| format!("{commit}\n")).collect();
    let list = [
        "rev-list",
        "--ignore-missing",
        "--stdin",
        "--not",
        "--branches",
        "--tags",
    ];
    let loose = text(git.must(git.command(list), Some(asked.into_bytes()))?);
    let loose: Vec<&str> = (loose.lines())
        .filter(|commit| named.contains(*commit))
        .collect();
    if loose.len() > MAX_KEPT {
        return Err(format!(
            "{} commits in it are on no branch, which is more than MaxHQ can keep",
            loose.len()
        ));
    }
    let made: String = (loose.iter().enumerate())
        .map(|(at, commit)| format!("create {KEPT_REFS}/{id}/{at} {commit}\n"))
        .collect();
    if !made.is_empty() {
        git.must(
            git.command(["update-ref", "--stdin"]),
            Some(made.into_bytes()),
        )?;
    }
    Ok(())
}

/// Lets go of the commits kept for `id`.
async fn drop_refs(repo: &Path, id: &str) {
    let (repo, under) = (repo.to_owned(), format!("{KEPT_REFS}/{id}/"));
    let dropped = blocking(move || {
        let git = Git::new(&repo, None, Instant::now() + WITHIN);
        let list = ["for-each-ref", "--format=delete %(refname)", &under];
        let gone = git.must(git.command(list), None)?;
        if gone.is_empty() {
            return Ok(());
        }
        git.must(git.command(["update-ref", "--stdin"]), Some(gone))?;
        Ok::<_, String>(())
    });
    if let Err(reason) = dropped.await.and_then(|dropped| dropped) {
        warn!(
            reason,
            id, "couldn't let go of the commits kept of a worktree"
        );
    }
}

/// The newest whole worktree held that was at `path`, by its ID. None when
/// its folder isn't here any more.
pub(crate) fn held_from(db: &Db, path: &Path) -> Option<String> {
    let rows = Rows(db.clone()).removals().unwrap_or_default();
    (rows.into_iter())
        .find(|one| {
            let was = one.shown.path.as_deref().map(Path::new);
            was == Some(path)
                && one.shown.held
                && !one.going
                && !one.half_made
                && folder_of(db, &one.shown.id).is_some()
        })
        .map(|one| one.shown.id)
}

/// Moves the held worktree `id` back, to `to`, on its branch. When the
/// branch moved on or went elsewhere meanwhile, it stays detached at its
/// commit, and the answer says so, as a sentence.
pub(crate) async fn put_back(db: &Db, id: &str, to: &Path) -> Result<Option<String>, String> {
    let _turn = TURN.lock().await;
    let removal = (Rows(db.clone()).removal(id))
        .filter(|one| one.shown.held && !one.going)
        .ok_or(GONE)?;
    let folder = marked(&place(db)?, id)?;
    let shown = &removal.shown;
    let (repo, tree) = (PathBuf::from(&shown.repo), folder.join(TREE));
    // Before a folder is made for it, which may be inside the repository's.
    if !repo.is_dir() {
        return Err(format!(
            "Its repository isn't at {} any more. Its files are in {}.",
            repo.display(),
            tree.display()
        ));
    }
    if !matches!(there(to), Ok(false)) {
        return Err(format!("Something else is at {} now.", to.display()));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("{} couldn't be made: {err}.", parent.display()))?;
    }
    let unlock = ["worktree".as_ref(), "unlock".as_ref(), tree.as_os_str()];
    let _ = within(ours(&repo).run(unlock)).await;
    let args = [
        "worktree".as_ref(),
        "move".as_ref(),
        tree.as_os_str(),
        to.as_os_str(),
    ];
    if let Err(reason) = within(ours(&repo).run(args)).await {
        settle(db, &removal).await;
        return Err(sentence(reason));
    }
    let said = match &shown.branch {
        Some(branch) => reattach(&repo, to, branch, &shown.commit).await,
        None => None,
    };
    undo(db, &repo, id, &folder).await;
    info!(path = %to.display(), id, "brought a held worktree back");
    Ok(said)
}

/// Checks the branch out again in the worktree at `tree`, which has its files
/// already, if it's still at `commit` and free.
async fn reattach(repo: &Path, tree: &Path, branch: &str, commit: &str) -> Option<String> {
    let git = ours(repo);
    let name = format!("refs/heads/{branch}");
    let look = [
        "for-each-ref",
        "--format=%(objectname) %(worktreepath)",
        &name,
    ];
    let at = within(git.run(look)).await.unwrap_or_default();
    let free = match at.trim_end_matches('\n').split_once(' ') {
        // It was deleted meanwhile.
        None => {
            let none = "0".repeat(commit.len());
            let make = ["update-ref", "--no-deref", &name, commit, &none];
            within(git.run(make)).await.is_ok()
        }
        Some((now, elsewhere)) => now == commit && elsewhere.is_empty(),
    };
    let attached = free
        && within(ours(tree).run(["symbolic-ref", "HEAD", &name]))
            .await
            .is_ok();
    (!attached).then(|| {
        let short = commit.get(..10).unwrap_or(commit);
        format!(
            "It's back with everything in it. Its branch {branch} moved on or is checked out \
             elsewhere, so it's at the commit {short} without a branch."
        )
    })
}

/// The folder of the held worktree `id` in `root`, if it's one: a real folder
/// with a real one in it and a mark that names it.
fn marked(root: &Path, id: &str) -> Result<PathBuf, String> {
    let one = uuid::Uuid::parse_str(id).map_err(|_| GONE)?;
    let folder = root.join(one.to_string());
    let real = |path: &Path| path.symlink_metadata().is_ok_and(|meta| meta.is_dir());
    let mark = fs::read(folder.join(MARK)).ok();
    let mark: Option<Mark> = mark.and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let whole = real(root) && real(&folder) && real(&folder.join(TREE));
    match mark {
        Some(mark) if whole && mark.id == id => Ok(folder),
        _ => Err(GONE.to_owned()),
    }
}

/// How long one is held where no setting says it, in days.
pub(crate) const DAYS: u16 = 14;

/// The worktrees held for `days` or longer, by their IDs. One whose
/// repository may be on a disk that's away waits.
pub(crate) fn due(db: &Db, days: u16) -> Vec<String> {
    let before = u64::from(days) * 24 * 60 * 60 * 1_000;
    let before = Timestamp::now().0.saturating_sub(before);
    let rows = Rows(db.clone()).removals().unwrap_or_default();
    (rows.into_iter())
        .filter(|one| one.shown.held && one.shown.at.0 <= before)
        .filter(|one| {
            let repo = Path::new(&one.shown.repo);
            // Its own folder may be gone for good.
            repo.is_dir() || repo.parent().is_some_and(Path::is_dir)
        })
        .map(|one| one.shown.id)
        .collect()
}

/// Deletes the held worktree `id` for good. The caller made sure that nothing
/// uses it. Its branch stays.
pub(crate) async fn let_go(db: &Db, id: &str) -> Result<(), String> {
    let root = place(db)?;
    let folder = root.join(id);
    let tree = folder.join(TREE);
    let failed = |err: io::Error| format!("MaxHQ couldn't look at its folder: {err}.");
    let turn = TURN.lock().await;
    let rows = Rows(db.clone());
    let mut removal = (rows.removal(id))
        .filter(|one| one.shown.held)
        .ok_or(GONE)?;
    // Someone deleted it by hand, or this did before it was stopped. While
    // the whole place isn't there, nothing is known to be gone.
    let gone = root.is_dir() && !there(&tree).map_err(failed)?;
    if !gone {
        marked(&root, id)?;
        let looked = tree.clone();
        let found = blocking(move || inside(&looked)).await?;
        if matches!(found.map_err(failed)?, Some(Inside::Mount)) {
            return Err("Another disk is mounted in it.".to_owned());
        }
    }
    removal.going = true;
    rows.removing(&removal).map_err(|err| {
        warn!(%err, "couldn't write down that a held worktree goes");
        "MaxHQ couldn't write down that it goes.".to_owned()
    })?;
    // Nobody gets it back from here on, and deleting it may take a while.
    drop(turn);
    if !gone {
        let tree = tree.clone();
        let removed = blocking(move || remove_tree(&tree)).await?;
        removed.map_err(|err| format!("Some of it couldn't be deleted: {err}."))?;
    }
    let repo = PathBuf::from(&removal.shown.repo);
    // Its folder is gone, so git only lets go of its own notes of it.
    for step in ["unlock", "remove"] {
        let args = ["worktree".as_ref(), step.as_ref(), tree.as_os_str()];
        if let Err(reason) = within(ours(&repo).run(args)).await {
            info!(
                reason,
                id, step, "git keeps a note of a worktree that's gone"
            );
        }
    }
    undo(db, &repo, id, &folder).await;
    info!(
        id,
        path = removal.shown.path,
        "deleted a held worktree for good"
    );
    Ok(())
}

/// Whether every worktree of the repository with the git folder `git` is held
/// and was never all made, so no agent ever worked in one.
pub(crate) fn only_half_made(git: &Path) -> bool {
    let trees = match fs::read_dir(git.join("worktrees")) {
        Ok(trees) => trees,
        Err(err) => return err.kind() == io::ErrorKind::NotFound,
    };
    trees.into_iter().all(|tree| {
        let half_made = || {
            let link = fs::read_to_string(tree.ok()?.path().join("gitdir")).ok()?;
            let folder = Path::new(link.trim()).parent()?.parent()?;
            let mark = fs::read(folder.join(MARK)).ok()?;
            Some(serde_json::from_slice::<Mark>(&mark).ok()?.half_made)
        };
        half_made() == Some(true)
    })
}

/// The folder a held worktree is in now, for measuring it or looking who uses
/// it.
pub(super) fn folder_of(db: &Db, id: &str) -> Option<PathBuf> {
    Some(marked(&place(db).ok()?, id).ok()?.join(TREE))
}

/// Goes on with what a `maxd` that stopped left halfway: a move that git
/// made or didn't, and a deletion that began.
pub(crate) async fn go_on(db: &Db) {
    let removals = Rows(db.clone()).removals().unwrap_or_else(|err| {
        warn!(%err, "couldn't read the held worktrees");
        Vec::new()
    });
    let Ok(root) = place(db) else { return };
    for removal in removals.into_iter().filter(|one| one.shown.held) {
        let id = &removal.shown.id;
        if removal.going {
            if let Err(reason) = let_go(db, id).await {
                warn!(reason, id, "a held worktree is still being deleted");
            }
            continue;
        }
        let _turn = TURN.lock().await;
        // An agent may have got it back since these were read.
        if Rows(db.clone()).removal(id).is_none() {
            continue;
        }
        if marked(&root, id).is_ok() {
            settle(db, &removal).await;
            if removal.shown.bytes.is_none() {
                tokio::spawn(measure(db.clone(), id.clone()));
            }
        } else if (removal.shown.path.as_deref())
            .is_some_and(|path| matches!(there(&Path::new(path).join(".git")), Ok(true)))
            && matches!(there(&root.join(id).join(TREE)), Ok(false))
        {
            // It never moved.
            let repo = PathBuf::from(&removal.shown.repo);
            undo(db, &repo, id, &root.join(id)).await;
        }
    }
}
