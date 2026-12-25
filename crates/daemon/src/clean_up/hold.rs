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
//! names after a while. When git no longer knows it, such as after its
//! repository was cloned anew, a plain rename puts the files back.
//!
//! A folder that can't move in one step stays where it is: one on another
//! disk, one with a disk mounted in it, or one git won't move, as with
//! submodules. Nothing here deletes such a one another way.
//!
//! The row in the database says what's held, and says before each move where
//! it goes, so a `maxd` that stopped halfway goes on with it. The file beside
//! a held folder says the same, for a database that's new.
//!
//! The final deletion touches only a folder in here that a row names, goes by
//! descriptor and follows no link.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use maxhq_os::{backup, fsmode};
use maxhq_protocol::clean_up::CleanedUp;
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::time::Timestamp;
use maxhq_transfer::folder_bytes;
use serde::{Deserialize, Serialize};
use tracing::{info, warn};

use super::leftovers::later;
use super::rows::Rows;
use super::sentence;
use crate::changes::git::Git;
use crate::db::Db;
use crate::worktrees::{blocking, branch_of, ours, real, remove_tree, there, within};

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
const HOOKED: &str = "Git would run a hook that its repository's settings name. Take \
                      hook.<name>.command out of them first.";

/// How long `maxd` itself has to have run since a worktree's days were first
/// over by the clock, which can be wrong.
const SURE: u64 = 24 * 60 * 60 * 1_000;

/// A removal as it's stored, and beside a held folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Removal {
    /// What a client sees of it.
    #[serde(flatten)]
    pub(super) shown: CleanedUp,
    /// Set once its deletion for good began, so nobody gets half of it back,
    /// and for a branch that's back. The commits kept with that stay until
    /// the note's time is over, since a branch comes back without its log.
    #[serde(default)]
    pub(super) going: bool,
    /// Whether it went before all of it was made, so an agent gets a new one
    /// rather than this.
    #[serde(default)]
    pub(super) half_made: bool,
    /// The agents it went from. Each comes back to this one and to no other,
    /// since another agent may have had the same folder since.
    #[serde(default)]
    pub(super) agents: Vec<AgentId>,
    /// The Claude session whose sub-agent it was made for. It comes back once
    /// that does something again.
    #[serde(default)]
    pub(super) session: Option<String>,
    /// Where it's being put back, from before it moves until it's done.
    #[serde(default)]
    pub(super) to: Option<PathBuf>,
    /// How long `maxd` had run, in milliseconds, when its days were first
    /// seen to be over.
    #[serde(default)]
    pub(super) due_at: Option<u64>,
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
    /// The agents that come back to it.
    pub(crate) agents: Vec<AgentId>,
    /// The Claude session whose sub-agent it was made for, and what that was
    /// to do.
    pub(crate) session: Option<(String, Option<String>)>,
}

/// The holding place of the device `db` is for.
fn place(db: &Db) -> Result<PathBuf, String> {
    db.holding()
        // Git can't take Windows' long form of a path.
        .map(maxhq_os::path::plain)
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
    let branch = branch_of(ask.path).await.map_err(sentence)?;
    let commit = commit_of(ask.path).await.map_err(sentence)?;
    let (session, title) = ask.session.unzip();
    let at = Timestamp::now();
    let removal = Removal {
        shown: CleanedUp {
            id: uuid::Uuid::now_v7().to_string(),
            at,
            counts_from: (!ask.by_itself || ask.half_made).then_some(at),
            waits: None,
            repo: ask.repo.display().to_string(),
            path: Some(ask.path.display().to_string()),
            branch,
            commit,
            bytes: ask.bytes,
            by_itself: ask.by_itself,
            title: title.flatten(),
            held: true,
            taken: false,
            stuck: None,
            turned_up: Vec::new(),
        },
        going: false,
        half_made: ask.half_made,
        agents: ask.agents,
        session,
        to: None,
        due_at: None,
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

/// Notes the files `names` that turned up in the held worktree `id` after the
/// last look at it.
pub(super) async fn turned_up(db: &Db, id: &str, names: Vec<String>) {
    if names.is_empty() {
        return;
    }
    let _turn = TURN.lock().await;
    let rows = Rows(db.clone());
    if let Some(mut removal) = rows.removal(id).filter(|one| !one.going) {
        removal.shown.turned_up = names;
        if let Err(err) = rows.removing(&removal) {
            warn!(%err, "couldn't note what turned up in a held worktree");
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
        Some(Inside::Mount) => return Err("Another disk is mounted in it.".to_owned()),
        Some(Inside::Worktree) => return Err("Another worktree is in it.".to_owned()),
        None => {}
    }
    let git = Git::new(path, None, Instant::now() + WITHIN);
    if git.runs_hooks().map_err(sentence)? {
        return Err(HOOKED.to_owned());
    }
    Ok(())
}

/// What in a folder keeps it from moving or going.
#[derive(Debug, PartialEq, Eq)]
enum Inside {
    /// Something on another disk, or another folder of the same one.
    Mount,
    /// Another worktree, of any repository, or a repository in here with
    /// worktrees elsewhere. Each would lose its way to the other.
    Worktree,
}

/// Looks through the whole folder `top` for what keeps it.
fn inside(top: &Path) -> io::Result<Option<Inside>> {
    let elsewhere = |dir: &Path, entry: &fs::DirEntry| {
        let name = entry.file_name();
        if entry.file_type()?.is_dir() {
            // A repository's own folder keeps its worktrees in here, whatever
            // it's called.
            return Ok(name == "worktrees"
                && dir.join("HEAD").is_file()
                && fs::read_dir(entry.path())?.next().is_some());
        }
        let link = || fs::read_to_string(entry.path()).unwrap_or_default();
        Ok(name == ".git" && dir != top && link().replace('\\', "/").contains("/worktrees/"))
    };
    Ok(find(top, elsewhere)?.map(|(what, _)| what))
}

/// The folder of the first repository or disk somewhere in the folder or file
/// at `top`, which may hold work whatever `top` is, and when anything looked at
/// in there last changed.
pub(super) fn holds_more(top: &Path) -> io::Result<(Option<PathBuf>, Option<SystemTime>)> {
    let mut newest = later(None, top.symlink_metadata()?.modified()?);
    let found = find(top, |_, entry| {
        let meta = entry.metadata()?;
        // A new link changes the folder it's in.
        if !meta.is_symlink() {
            newest = later(newest, meta.modified()?);
        }
        Ok(entry.file_name() == ".git")
    })?;
    Ok((found.map(|(_, at)| at), newest))
}

/// Looks through all of `top`, without following a link, for another disk or
/// something that `is` what's looked for, and gives the folder it's in.
fn find(
    top: &Path,
    mut is: impl FnMut(&Path, &fs::DirEntry) -> io::Result<bool>,
) -> io::Result<Option<(Inside, PathBuf)>> {
    if !top.symlink_metadata()?.is_dir() {
        return Ok(None);
    }
    // A folder bound from the same disk has the same number, so only the
    // system's list of mounts tells.
    if cfg!(target_os = "linux") {
        let mounts = fs::read_to_string("/proc/self/mountinfo")?;
        if mounts_below(&mounts, &real(top)) {
            return Ok(Some((Inside::Mount, top.to_owned())));
        }
    }
    let mut left = vec![top.to_owned()];
    while let Some(dir) = left.pop() {
        if !fsmode::same_volume(&dir, top)? {
            return Ok(Some((Inside::Mount, dir)));
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            if is(&dir, &entry)? {
                return Ok(Some((Inside::Worktree, dir)));
            }
            if entry.file_type()?.is_dir() {
                left.push(entry.path());
            }
        }
    }
    Ok(None)
}

/// Whether Linux's list of mounts has one below `top`: the fifth field of a
/// line is where, with a space as `\040`.
pub(super) fn mounts_below(mounts: &str, top: &Path) -> bool {
    (mounts.lines())
        .filter_map(|line| line.split(' ').nth(4))
        .map(|at| {
            let named = [
                ("\\040", " "),
                ("\\011", "\t"),
                ("\\012", "\n"),
                ("\\134", "\\"),
            ];
            let plain = |at: String, (from, to): (&str, &str)| at.replace(from, to);
            PathBuf::from(named.into_iter().fold(at.to_owned(), plain))
        })
        .any(|at| at != top && at.starts_with(top))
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
    (fsmode::private_dir(folder).and_then(|()| mark(folder, removal)))
        .map_err(|err| format!("MaxHQ couldn't make a place to hold it: {err}."))?;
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

/// Writes the file beside the held folder in `folder`.
fn mark(folder: &Path, removal: &Removal) -> io::Result<()> {
    fs::write(folder.join(MARK), serde_json::to_vec_pretty(removal)?)
}

/// The commit the worktree at `path` is on.
async fn commit_of(path: &Path) -> Result<String, String> {
    let commit = ["rev-parse", "--verify", "HEAD^{commit}"];
    let commit = within(ours(path).run(commit)).await?;
    Ok(commit.trim().to_owned())
}

/// Whether the repository at `repo` has the worktree at `path`. It hasn't
/// when it was cloned anew, or when its own folder isn't there.
async fn knows(repo: &Path, path: &Path) -> Result<bool, String> {
    if !repo.is_dir() {
        return Ok(false);
    }
    let list = ["worktree", "list", "--porcelain"];
    let listed = within(ours(repo).run(list)).await?;
    let path = real(path);
    Ok((listed.lines())
        .filter_map(|line| line.strip_prefix("worktree "))
        .any(|one| real(Path::new(one)) == path))
}

/// Has git note where the worktree at `path` is now, when it was stopped
/// before it did.
async fn repair(repo: &Path, path: &Path) {
    let args = ["worktree".as_ref(), "repair".as_ref(), path.as_os_str()];
    let _ = within(ours(repo).run(args)).await;
}

/// Why git can't be asked to change anything in these checkouts of one
/// repository now, as a sentence. Its settings may name a hook since the look
/// that let a worktree go, and git 2.54 runs that whatever the options say. In
/// one that git can't read it runs nothing at all.
pub(crate) async fn hooked(checkouts: &[&Path]) -> Result<(), String> {
    for one in checkouts.iter().filter(|one| one.is_dir()) {
        let at = one.to_path_buf();
        let names = blocking(move || {
            let git = Git::new(&at, None, Instant::now() + WITHIN);
            let reads = git.maybe(["rev-parse", "--git-dir"])?.is_some();
            Ok::<_, String>(reads && git.runs_hooks()?)
        });
        if names.await?.map_err(sentence)? {
            return Err(HOOKED.to_owned());
        }
    }
    Ok(())
}

/// Frees the branch of a held worktree and locks it, which may be done again
/// at any time.
async fn settle(db: &Db, removal: &Removal) {
    let Ok(root) = place(db) else { return };
    let shown = &removal.shown;
    let (repo, tree) = (PathBuf::from(&shown.repo), root.join(&shown.id).join(TREE));
    if !repo.is_dir() {
        return;
    }
    if let Err(reason) = hooked(&[&repo, &tree]).await {
        info!(reason, id = shown.id, "a held worktree stays as it is");
        return;
    }
    repair(&repo, &tree).await;
    // Only from its own branch, and at the commit that has now: whatever
    // still ran in it may have gone on.
    if let Some(branch) = &shown.branch
        && matches!(branch_of(&tree).await, Ok(Some(on)) if on == *branch)
        && let Ok(now) = commit_of(&tree).await
    {
        let detach = ["update-ref", "--no-deref", "HEAD", &now];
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

/// Forgets the deleted branches whose notes are too old, with the commits
/// kept of them. One whose repository may be on a disk that's away waits.
pub(super) async fn forget_branches(db: &Db) {
    let rows = Rows(db.clone());
    for one in rows.old_branches(Timestamp::now()) {
        let repo = Path::new(&one.shown.repo);
        if hooked(&[repo]).await.is_err() {
            continue;
        }
        if repo.is_dir() {
            drop_refs(repo, &one.shown.id).await;
        }
        if reachable(repo) {
            rows.not_removed(&one.shown.id);
        }
    }
}

/// Whether the repository at `repo` is there, or gone for good. One whose
/// folder's own folder isn't there either may be on a disk that's away.
fn reachable(repo: &Path) -> bool {
    repo.is_dir() || repo.parent().is_some_and(Path::is_dir)
}

/// Forgets a hold that didn't come to pass. The worktree is where it was.
async fn undo(db: &Db, repo: &Path, id: &str, folder: &Path) {
    drop_refs(repo, id).await;
    Rows(db.clone()).not_removed(id);
    let _ = fs::remove_file(folder.join(MARK));
    let _ = fs::remove_dir(folder);
}

/// Every commit that something of this worktree's own names: the log of its
/// HEAD, and refs that only it has, such as `ORIG_HEAD`. Git is asked, since
/// where it keeps them differs. Before 2.45 it can't say the last kind, and
/// keeps each in a file.
pub(super) fn own_commits(git: &Git<'_>) -> Result<HashSet<String>, String> {
    let text = |bytes: Vec<u8>| String::from_utf8_lossy(&bytes).into_owned();
    let mut named = logged(git, "HEAD")?;
    // An older git doesn't list the first kind. Of the others only these are
    // a worktree's own: a stash, for one, is the repository's.
    let format = "--format=%(objectname) %(refname)";
    let own = ["refs/bisect/", "refs/worktree/", "refs/rewritten/"];
    let all = ["for-each-ref", "--include-root-refs", format];
    let fewer = [&["for-each-ref", format][..], &own].concat();
    let refs = match git.must(git.command(all), None) {
        Ok(refs) => refs,
        Err(_) => {
            let head = git.own_paths(&["HEAD"])?;
            let own = head.first().and_then(|head| head.parent());
            named.extend(root_refs(
                own.ok_or("git didn't say where it keeps its refs")?,
            )?);
            git.must(git.command(fewer), None)?
        }
    };
    for line in text(refs).lines() {
        if let Some((commit, name)) = line.split_once(' ')
            && (!name.starts_with("refs/") || own.iter().any(|start| name.starts_with(start)))
        {
            named.insert(commit.to_owned());
        }
    }
    Ok(named)
}

/// The commits that the refs in files at the top of a worktree's own folder in
/// git name, such as `ORIG_HEAD`, without what a fetch or a merge notes.
pub(super) fn root_refs(own: &Path) -> Result<Vec<String>, String> {
    let failed = |err: io::Error| format!("the refs of its own couldn't be read: {err}");
    let mut named = Vec::new();
    for entry in fs::read_dir(own).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let name = entry.file_name().into_string().unwrap_or_default();
        let is_ref = (name.chars()).all(|c| c.is_ascii_uppercase() || matches!(c, '_' | '-'))
            && !matches!(name.as_str(), "FETCH_HEAD" | "MERGE_HEAD");
        if !is_ref || !entry.file_type().map_err(failed)?.is_file() {
            continue;
        }
        let text = fs::read(entry.path()).map_err(failed)?;
        let text = String::from_utf8_lossy(&text);
        let first = text.lines().next().unwrap_or("");
        if first.len() >= 40 && first.chars().all(|c| c.is_ascii_hexdigit()) {
            named.push(first.to_owned());
        }
    }
    Ok(named)
}

/// The commits in the log of the ref `name`, which may have none.
pub(super) fn logged(git: &Git<'_>, name: &str) -> Result<HashSet<String>, String> {
    let show = ["reflog", "show", "--format=%H", name, "--"];
    let printed = git.must(git.command(show), None)?;
    let printed = String::from_utf8_lossy(&printed);
    Ok(printed.lines().map(str::to_owned).collect())
}

/// Gives each commit that only the worktree at `path` names, or the log of
/// its branch, a ref that keeps it. This blocks.
fn keep_commits(path: &Path, id: &str, branch: Option<&str>) -> Result<(), String> {
    let git = Git::new(path, None, Instant::now() + WITHIN);
    let mut named = own_commits(&git)?;
    if let Some(branch) = branch {
        named.extend(logged(&git, &format!("refs/heads/{branch}"))?);
    }
    keep(&git, id, &named)
}

/// Gives the commits that the log of `branch` names a ref, before the branch
/// goes from the repository at `repo`, since its log goes with it.
pub(super) async fn keep_log(repo: &Path, id: &str, branch: &str) -> Result<(), String> {
    let (repo, id) = (repo.to_owned(), id.to_owned());
    let name = format!("refs/heads/{branch}");
    blocking(move || {
        let git = Git::new(&repo, None, Instant::now() + WITHIN);
        let named = logged(&git, &name)?;
        keep(&git, &id, &named)
    })
    .await?
}

/// Gives those of the `named` commits that no branch or tag here leads to a
/// ref under `id`. Remote branches don't count: a fetch drops one that went
/// there.
fn keep(git: &Git<'_>, id: &str, named: &HashSet<String>) -> Result<(), String> {
    if named.is_empty() {
        return Ok(());
    }
    let asked: String = named.iter().map(|commit| format!("{commit}\n")).collect();
    let list = [
        "rev-list",
        "--ignore-missing",
        "--stdin",
        "--not",
        "--branches",
        "--tags",
    ];
    let loose = git.must(git.command(list), Some(asked.into_bytes()))?;
    let loose = String::from_utf8_lossy(&loose);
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
pub(super) async fn drop_refs(repo: &Path, id: &str) {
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

/// The held worktree that was at `path` when it went from `agent`, by its ID.
/// None when its folder isn't here any more.
pub(crate) fn held_from(db: &Db, path: &Path, agent: AgentId) -> Option<String> {
    // One side may have the path as it was typed, and the other without
    // links.
    let path = real(path);
    let rows = Rows(db.clone()).removals().unwrap_or_default();
    (rows.into_iter())
        .filter(|one| one.shown.held && !one.going && !one.half_made)
        .filter(|one| one.agents.contains(&agent))
        .find(|one| {
            let was = one.shown.path.as_deref().map(|was| real(Path::new(was)));
            was.as_ref() == Some(&path) && folder_of(db, &one.shown.id).is_some()
        })
        .map(|one| one.shown.id)
}

/// Puts the held worktree `id` back, at `to`, on its branch. The answer says
/// what's different about it, as a sentence: that its branch moved on or is
/// elsewhere, so it's at its commit without one, or that git doesn't know it
/// any more, so it's a plain folder.
pub(crate) async fn put_back(db: &Db, id: &str, to: &Path) -> Result<Option<String>, String> {
    let _turn = TURN.lock().await;
    let rows = Rows(db.clone());
    let mut removal = (rows.removal(id))
        .filter(|one| one.shown.held && !one.going)
        .ok_or(GONE)?;
    let folder = folder_for(&place(db)?, &removal)?;
    let to = maxhq_os::path::plain(to.to_owned());
    let (repo, tree) = (PathBuf::from(&removal.shown.repo), folder.join(TREE));
    if !matches!(there(&to), Ok(false)) {
        return Err(format!("Something else is at {} now.", to.display()));
    }
    // It would be a plain folder until its disk is back, and then git would
    // look for it here.
    if !reachable(&repo) {
        return Err(format!(
            "Its repository at {} isn't there. If that's on a disk, plug it in first.",
            repo.display()
        ));
    }
    hooked(&[&repo, &tree]).await?;
    let known = knows(&repo, &tree).await.map_err(sentence)?;
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("{} couldn't be made: {err}.", parent.display()))?;
    }
    // Before it moves, so a `maxd` that stops now knows where it went.
    removal.to = Some(to.clone());
    rows.removing(&removal).map_err(|err| {
        warn!(%err, "couldn't write down where a worktree goes back to");
        "MaxHQ couldn't write down where it goes.".to_owned()
    })?;
    let moved = if known {
        let unlock = ["worktree".as_ref(), "unlock".as_ref(), tree.as_os_str()];
        let _ = within(ours(&repo).run(unlock)).await;
        let args = [
            "worktree".as_ref(),
            "move".as_ref(),
            tree.as_os_str(),
            to.as_os_str(),
        ];
        let moved = within(ours(&repo).run(args)).await;
        moved.map(|_| ()).map_err(sentence)
    } else {
        fs::rename(&tree, &to).map_err(|err| format!("It couldn't be moved back: {err}."))
    };
    if let Err(reason) = moved
        && !matches!(there(&tree), Ok(false))
    {
        removal.to = None;
        if let Err(err) = rows.removing(&removal) {
            warn!(%err, "couldn't note that a worktree stays held");
        }
        settle(db, &removal).await;
        return Err(reason);
    }
    let said = arrived(db, &removal, &to).await;
    info!(path = %to.display(), id, "brought a held worktree back");
    Ok(said)
}

/// Finishes the way back of a worktree that's at `to` now, and forgets that
/// it was held.
async fn arrived(db: &Db, removal: &Removal, to: &Path) -> Option<String> {
    let shown = &removal.shown;
    let repo = PathBuf::from(&shown.repo);
    if repo.is_dir() {
        repair(&repo, to).await;
    }
    let said = if matches!(knows(&repo, to).await, Ok(true)) {
        match &shown.branch {
            Some(branch) => reattach(&repo, to, branch, &shown.commit).await,
            None => None,
        }
    } else {
        Some(format!(
            "It's back with every file in it, but the repository at {} doesn't know it any more, \
             so it's a folder and no worktree. If that repository moved, run git worktree repair \
             {} in it.",
            repo.display(),
            to.display()
        ))
    };
    if let Ok(root) = place(db) {
        undo(db, &repo, &shown.id, &root.join(&shown.id)).await;
    }
    said
}

/// Checks the branch out again in the worktree at `tree`, which has its files
/// already, if nothing else has it and it's still at the commit `was`, where
/// it was when the worktree went. A commit made in the worktree since moves
/// the branch along.
async fn reattach(repo: &Path, tree: &Path, branch: &str, was: &str) -> Option<String> {
    let git = ours(repo);
    let now = commit_of(tree).await.unwrap_or_else(|_| was.to_owned());
    if !matches!(branch_of(tree).await, Ok(None)) {
        // It has one, so there's nothing to put right.
        return None;
    }
    let name = format!("refs/heads/{branch}");
    let look = [
        "for-each-ref",
        "--format=%(objectname) %(worktreepath)",
        &name,
    ];
    let at = within(git.run(look)).await.unwrap_or_default();
    let ahead = now != was;
    let follows = ["merge-base", "--is-ancestor", was, &now];
    let free = match at.trim_end_matches('\n').split_once(' ') {
        // It was deleted meanwhile.
        None => {
            let none = "0".repeat(now.len());
            let make = ["update-ref", "--no-deref", &name, &now, &none];
            within(git.run(make)).await.is_ok()
        }
        Some((at, elsewhere)) if elsewhere.is_empty() && at == now => true,
        Some((at, elsewhere)) if elsewhere.is_empty() && at == was && ahead => {
            let along = ["update-ref", "--no-deref", &name, &now, was];
            within(git.run(follows)).await.is_ok() && within(git.run(along)).await.is_ok()
        }
        Some(_) => false,
    };
    let attached = free
        && within(ours(tree).run(["symbolic-ref", "HEAD", &name]))
            .await
            .is_ok();
    let short = now.get(..10).unwrap_or(&now);
    match (attached, ahead) {
        (true, false) => None,
        (true, true) => Some(format!(
            "It's back with everything in it. Something went on in it after it went, and its \
             branch {branch} has those commits now, up to {short}."
        )),
        (false, _) => Some(format!(
            "It's back with everything in it. Its branch {branch} moved on or is checked out \
             elsewhere, so it's at the commit {short} without a branch."
        )),
    }
}

/// The folder in `root` of the worktree `removal` says is held: a real one
/// with a real one in it. The file beside it is written again when it's gone,
/// and one that's another's says that this isn't it.
fn folder_for(root: &Path, removal: &Removal) -> Result<PathBuf, String> {
    let one = uuid::Uuid::parse_str(&removal.shown.id).map_err(|_| GONE)?;
    let folder = root.join(one.to_string());
    let is_real = |path: &Path| path.symlink_metadata().is_ok_and(|meta| meta.is_dir());
    if !is_real(root) || !is_real(&folder) || !is_real(&folder.join(TREE)) {
        return Err(GONE.to_owned());
    }
    match read_mark(&folder) {
        Some(mark) if mark.shown.id != removal.shown.id => Err(GONE.to_owned()),
        Some(_) => Ok(folder),
        None => {
            // The row says what's here.
            if let Err(err) = mark(&folder, removal) {
                warn!(%err, "couldn't write again what's held in a folder");
            }
            Ok(folder)
        }
    }
}

/// What the file beside a held folder says, when it reads.
fn read_mark(folder: &Path) -> Option<Removal> {
    let mark = fs::read(folder.join(MARK)).ok()?;
    serde_json::from_slice(&mark).ok()
}

/// How long one is held where no setting says it, in days.
pub(crate) const DAYS: u16 = 14;

/// The worktrees that may be deleted for good, by their IDs: held for `days`
/// since you knew, seen to be that at two looks with [`SURE`] between them,
/// and still known to git, so they could have come back whole until now. `ran`
/// is how long `maxd` has run in all, in milliseconds. One that nothing ever
/// ran in needs no way back.
pub(crate) async fn due(db: &Db, days: u16, ran: u64) -> Vec<String> {
    let _turn = TURN.lock().await;
    let before = u64::from(days) * 24 * 60 * 60 * 1_000;
    let before = Timestamp::now().0.saturating_sub(before);
    let rows = Rows(db.clone());
    let mut found = Vec::new();
    for mut one in rows.removals().unwrap_or_default() {
        if !one.shown.held || one.to.is_some() {
            continue;
        }
        if one.going {
            // Its deletion stopped halfway, so it's tried again.
            found.push(one.shown.id);
            continue;
        }
        let over = (one.shown.counts_from).is_some_and(|from| from.0 <= before);
        let since = one.due_at.filter(|at| over && *at <= ran);
        if since != one.due_at || (over && since.is_none()) {
            if !over {
                // They're longer now, so what held it past them doesn't.
                one.shown.waits = None;
            }
            one.due_at = over.then_some(ran);
            if let Err(err) = rows.removing(&one) {
                warn!(%err, "couldn't note that a held worktree's days are over");
            }
        }
        if since.is_none_or(|since| ran - since < SURE) {
            continue;
        }
        let Some(tree) = folder_of(db, &one.shown.id) else {
            // Someone deleted it, so only the notes of it are left.
            found.push(one.shown.id);
            continue;
        };
        let why = match knows(Path::new(&one.shown.repo), &tree).await {
            Ok(known) if known || one.half_made => {
                found.push(one.shown.id);
                continue;
            }
            Ok(_) => "Its repository isn't there or doesn't know it any more, so it goes only \
                      when you delete it."
                .to_owned(),
            Err(reason) => sentence(reason),
        };
        note_wait(&rows, one, why);
    }
    found
}

/// Notes why a worktree whose days are over is still held, for the list.
fn note_wait(rows: &Rows, mut one: Removal, why: String) {
    let why = Some(why);
    if one.shown.waits == why {
        return;
    }
    one.shown.waits = why;
    if let Err(err) = rows.removing(&one) {
        warn!(%err, "couldn't note why a held worktree stays");
    }
}

/// The same for the one called `id`, unless its deletion began: then it's
/// stuck.
pub(super) async fn waits(db: &Db, id: &str, why: String) {
    let _turn = TURN.lock().await;
    let rows = Rows(db.clone());
    if let Some(one) = rows.removal(id).filter(|one| !one.going) {
        note_wait(&rows, one, why);
    }
}

/// The worktrees that went by themselves and that the bell hasn't named yet,
/// oldest first.
pub(super) fn untold(rows: &Rows) -> Vec<CleanedUp> {
    let mut all = rows.removals().unwrap_or_default();
    all.retain(|one| one.shown.held && !one.going && one.shown.counts_from.is_none());
    all.into_iter().rev().map(|one| one.shown).collect()
}

/// Notes that the bell named these held worktrees `at` that time.
pub(super) async fn told(db: &Db, named: &[CleanedUp], at: Timestamp) {
    let _turn = TURN.lock().await;
    let rows = Rows(db.clone());
    for id in named.iter().map(|one| &one.id) {
        if let Some(mut removal) = rows.removal(id).filter(|one| !one.going) {
            removal.shown.counts_from = Some(at);
            if let Err(err) = rows.removing(&removal) {
                warn!(%err, "couldn't note that you were told of a held worktree");
            }
        }
    }
}

/// Every worktree that's held now, by its ID.
#[cfg(test)]
pub(crate) fn all(db: &Db) -> Vec<String> {
    let rows = Rows(db.clone()).removals().unwrap();
    (rows.into_iter())
        .filter(|one| one.shown.held)
        .map(|one| one.shown.id)
        .collect()
}

/// Deletes the held worktree `id` for good. The caller made sure that nothing
/// uses it. Its branch stays.
pub(crate) async fn let_go(db: &Db, id: &str) -> Result<(), String> {
    let gone = delete(db, id).await;
    if let Err(reason) = &gone {
        let _turn = TURN.lock().await;
        let rows = Rows(db.clone());
        // Part of it may be gone, so it can't come back, and it still takes
        // disk. The list says so.
        if let Some(mut removal) = rows.removal(id).filter(|one| one.going) {
            removal.shown.stuck = Some(reason.clone());
            if let Err(err) = rows.removing(&removal) {
                warn!(%err, "couldn't note why a held worktree stays");
            }
        }
    }
    gone
}

async fn delete(db: &Db, id: &str) -> Result<(), String> {
    let root = place(db)?;
    let failed = |err: io::Error| format!("MaxHQ couldn't look at its folder: {err}.");
    let turn = TURN.lock().await;
    let rows = Rows(db.clone());
    let mut removal = (rows.removal(id))
        .filter(|one| one.shown.held && one.to.is_none())
        .ok_or(GONE)?;
    let folder = root.join(&removal.shown.id);
    let tree = folder.join(TREE);
    // Letting go of its commits changes the repository.
    hooked(&[Path::new(&removal.shown.repo), &tree]).await?;
    // Someone deleted it by hand, or this did before it was stopped. While
    // the whole place isn't there, nothing is known to be gone.
    let gone = root.is_dir() && !there(&tree).map_err(failed)?;
    if !gone {
        folder_for(&root, &removal)?;
        let looked = tree.clone();
        let found = blocking(move || inside(&looked)).await?;
        if found.map_err(failed)? == Some(Inside::Mount) {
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
    if matches!(knows(&repo, &tree).await, Ok(true)) {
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
            Some(read_mark(folder)?.half_made)
        };
        half_made() == Some(true)
    })
}

/// The folder a held worktree is in now, for measuring it or looking who uses
/// it.
pub(super) fn folder_of(db: &Db, id: &str) -> Option<PathBuf> {
    let removal = Rows(db.clone()).removal(id).filter(|one| one.shown.held)?;
    Some(folder_for(&place(db).ok()?, &removal).ok()?.join(TREE))
}

/// Makes the rows again of what's held in `root` and that the database
/// doesn't know, as after MaxHQ was installed anew. Their days start now.
fn from_marks(rows: &Rows, root: &Path) {
    let folders = fs::read_dir(root).into_iter().flatten().flatten();
    for folder in folders.map(|entry| entry.path()) {
        let Some(mut removal) = read_mark(&folder) else {
            continue;
        };
        let id = removal.shown.id.clone();
        if rows.removal(&id).is_some() || folder_for(root, &removal).as_ref() != Ok(&folder) {
            continue;
        }
        let now = Timestamp::now();
        // The bell names one that went by itself again, which starts them.
        let knew = !removal.shown.by_itself || removal.half_made;
        removal.shown.at = now;
        removal.shown.counts_from = knew.then_some(now);
        (removal.to, removal.due_at) = (None, None);
        match rows.removing(&removal) {
            Ok(()) => info!(id, "found a held worktree that no row named"),
            Err(err) => warn!(%err, id, "couldn't note a held worktree that was found"),
        }
    }
}

/// Goes on with what a `maxd` that stopped left halfway: a move that git
/// made or didn't, either way, and a deletion that began.
pub(crate) async fn go_on(db: &Db) {
    let Ok(root) = place(db) else { return };
    let rows = Rows(db.clone());
    from_marks(&rows, &root);
    let removals = rows.removals().unwrap_or_else(|err| {
        warn!(%err, "couldn't read the held worktrees");
        Vec::new()
    });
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
        let Some(mut removal) = rows.removal(id) else {
            continue;
        };
        let (repo, tree) = (PathBuf::from(&removal.shown.repo), root.join(id).join(TREE));
        let back = removal.to.clone().unwrap_or_default();
        if let Err(reason) = hooked(&[&repo, &tree, &back]).await {
            info!(reason, id, "a held worktree stays as it is");
            continue;
        }
        let missing = matches!(there(&tree), Ok(false));
        let has_git = |at: &Path| matches!(there(&at.join(".git")), Ok(true));
        if let Some(to) = removal.to.take() {
            if missing && has_git(&to) {
                let said = arrived(db, &removal, &to).await;
                info!(said, path = %to.display(), id, "a held worktree is back");
                continue;
            }
            if let Err(err) = rows.removing(&removal) {
                warn!(%err, id, "couldn't note that a worktree stays held");
            }
        }
        if folder_for(&root, &removal).is_ok() {
            settle(db, &removal).await;
            if removal.shown.bytes.is_none() {
                tokio::spawn(measure(db.clone(), id.clone()));
            }
        } else if missing
            && removal
                .shown
                .path
                .as_deref()
                .is_some_and(|path| has_git(Path::new(path)))
        {
            // It never moved.
            undo(db, &repo, id, &root.join(id)).await;
        }
    }
}
