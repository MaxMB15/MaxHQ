// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Reads what changed in an agent's checkout, for the Changes pane. It
//! runs where the files are: in host `maxd` for a folder on the device,
//! and in `maxd guest` for a container, as the agent's user.
//!
//! The read changes nothing in the checkout. New files show beside the
//! others because git reads a copy of the index in a folder of our own,
//! with the new files marked to be added, and any object git writes for
//! that lands in the same folder.
//!
//! Git runs no program the repository names. Options turn off what options
//! can: hooks, the file system monitor, external diffs and text
//! converters. Filters, includes, another work tree and a promisor remote
//! have no such option, so on the device a repository whose own config
//! sets one isn't read until you've seen the settings and agreed. In a
//! container the agent can run anything there already, so nothing is
//! asked.

pub(crate) mod git;
mod parse;
pub(crate) mod snapshot;
#[cfg(test)]
pub(crate) mod tests;

use std::path::{Component, Path};
use std::time::{Duration, Instant};

use maxhq_core::secret_names;
use maxhq_hold::RunAs;
use maxhq_protocol::changes::{
    ChangedFile, ChangedPatch, ChangedPath, Changes, ChangesAsk, ChangesOf, ChangesPart,
    ChangesRead, NoPatch, MAX_CHANGED_FILES, MAX_COMMITS, MAX_PATCHES_LEN, MAX_PATCH_LEN,
    MAX_PATCH_PATHS,
};
use ring::digest::{Context, SHA256};

use git::{Git, Scratch, Sides, Untracked};

/// How long one read may take.
pub(crate) const READ_WITHIN: Duration = Duration::from_secs(20);

/// The most bytes of a path.
const MAX_PATH: usize = 4_096;

/// The most settings a [`ChangesRead::NeedsTrust`] lists, and how long
/// each may be.
const MAX_SETTINGS: usize = 20;
const MAX_SETTING_LEN: usize = 300;

/// Whose repository it is, which says what git may run.
pub(crate) enum Place {
    /// A folder on this device. The repository's own programs wait for
    /// your yes.
    Device,
    /// A container, where git runs as the agent's user. Only a guest reads
    /// one, and Windows runs none.
    #[cfg_attr(not(unix), allow(dead_code))]
    Container(Option<RunAs>),
}

/// Reads what `ask` names in the checkout around `cwd`. This blocks for up
/// to [`READ_WITHIN`], so callers run it off the async threads.
pub(crate) fn read(cwd: &Path, ask: &ChangesAsk, place: &Place) -> Result<ChangesRead, String> {
    if !cwd.is_absolute() {
        return Err("the agent's folder isn't an absolute path".to_owned());
    }
    if maxhq_core::git::find_checkout(cwd).is_none() {
        return Ok(ChangesRead::NoCheckout);
    }
    if let ChangesPart::Patches { paths } = &ask.part {
        check_paths(paths)?;
    }
    if let ChangesOf::Commit { id } = &ask.of {
        check_commit(id)?;
    }
    let (user, ours) = match place {
        Place::Device => (None, true),
        Place::Container(user) => (user.as_ref(), false),
    };
    let git = Git::new(cwd, user, Instant::now() + READ_WITHIN);
    if ours {
        let settings = git.settings_that_run(false)?;
        if !settings.is_empty() {
            let token = token(&settings);
            if ask.trusted.as_deref() != Some(token.as_str()) {
                return Ok(ChangesRead::NeedsTrust {
                    settings: shown(&settings),
                    token,
                });
            }
        }
    }
    let Some(tree) = git.tree()? else {
        return Ok(ChangesRead::NoCheckout);
    };
    let git = git.at(&tree.root);
    let head = git.commit("HEAD")?;
    let (base, bases) = match &ask.of {
        ChangesOf::Uncommitted | ChangesOf::Commit { .. } => (None, git.bases(head.as_deref())?),
        ChangesOf::Branch { base } => {
            let bases = git.bases(head.as_deref())?;
            (base.clone().or_else(|| bases.first().cloned()), bases)
        }
    };
    // What the files are compared with: the commit before the one you look
    // at, where the branch left its base, its last commit, or nothing before
    // the first one.
    let sides = match (&ask.of, &base, &head) {
        (ChangesOf::Commit { id }, ..) => Sides {
            from: match git.commit(&format!("{id}^"))? {
                Some(before) => before,
                None => git.empty_tree()?,
            },
            to: Some(git.commit(id)?.ok_or("that commit isn't here anymore")?),
            ignore_space: ask.ignore_space,
        },
        (_, base, head) => Sides {
            from: match (base, head) {
                (Some(base), Some(_)) => git.left(base)?,
                (_, Some(head)) => head.clone(),
                (_, None) => git.empty_tree()?,
            },
            to: None,
            ignore_space: ask.ignore_space,
        },
    };
    let scratch = Scratch::new(&tree, user, &git)?;
    // New files aren't part of a commit that's already made.
    let untracked = if sides.to.is_some() {
        Untracked::default()
    } else {
        git.untracked(&tree.root)?
    };
    git.add_untracked(&scratch, &untracked)?;
    match &ask.part {
        ChangesPart::Files => {
            let mut files = git.files(&scratch, &sides)?;
            let conflicts = git.conflicts()?;
            // Cut first, so the rest costs nothing for files nobody sees.
            files.sort_by(|a, b| a.path.cmp(&b.path));
            // A commit's files stay as it made them, whatever is on disk now.
            let on_disk = if sides.to.is_some() {
                0
            } else {
                MAX_CHANGED_FILES
            };
            for file in files.iter_mut().take(on_disk) {
                file.stamp = stamp(&tree.root.join(&file.path));
                file.untracked = untracked.paths.contains(&file.path);
                file.conflict = conflicts.contains(&file.path);
            }
            let sum =
                |of: fn(&ChangedFile) -> u32| files.iter().map(of).fold(0u32, u32::saturating_add);
            let total = files.len() + untracked.left_out;
            let branch = git.branch()?;
            let follows = match &branch {
                Some(branch) => git.upstream(branch)?,
                None => None,
            };
            let mut changes = Changes {
                root: tree.root.to_string_lossy().into_owned(),
                against: sides.from,
                branch,
                unpushed: if head.is_some() { git.unpushed()? } else { 0 },
                head,
                base,
                bases,
                upstream: None,
                ahead: 0,
                behind: 0,
                files_total: u32::try_from(total).unwrap_or(u32::MAX),
                additions: sum(|file| file.additions),
                deletions: sum(|file| file.deletions),
                files,
                commits: Some(git.newest_commits(MAX_COMMITS)?),
            };
            if let Some(follows) = follows {
                changes.upstream = Some(follows.name);
                changes.ahead = follows.ahead;
                changes.behind = follows.behind;
            }
            changes.files.truncate(MAX_CHANGED_FILES);
            Ok(ChangesRead::Files {
                changes: Box::new(changes),
            })
        }
        ChangesPart::Patches { paths } => Ok(ChangesRead::Patches {
            patches: patches(&git, &scratch, &sides, paths)?,
        }),
    }
}

/// The settings in a repository's own config that name programs git would
/// run as it writes a checkout's files.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Programs {
    /// Them as you read them.
    pub(crate) settings: Vec<String>,
    /// What stands for exactly these.
    pub(crate) token: String,
}

/// The programs git would run as it makes a worktree from the checkout
/// around `cwd` on this device, or none when it would run none. This
/// blocks, as [`read`] does.
pub(crate) fn programs(cwd: &Path) -> Result<Option<Programs>, String> {
    programs_of(&Git::new(cwd, None, Instant::now() + READ_WITHIN), true)
}

/// The programs `git` would run as it reads its checkout, or with `writes`
/// as it writes one, or none when it would run none.
pub(crate) fn programs_of(git: &Git<'_>, writes: bool) -> Result<Option<Programs>, String> {
    let settings = git.settings_that_run(writes)?;
    Ok((!settings.is_empty()).then(|| Programs {
        settings: shown(&settings),
        token: token(&settings),
    }))
}

/// What stands for the settings in a repository's own config that nobody has
/// agreed to yet and that a read without its filters still goes by: an
/// include, another work tree or a promisor remote. None when it has none,
/// whatever filters it names. The token is the one [`read`] asks about, which
/// covers the filters too. This blocks, as [`read`] does.
pub(crate) fn waits_for_yes(git: &Git<'_>) -> Result<Option<String>, String> {
    let settings = git.settings_that_run(false)?;
    let only_filters = settings
        .iter()
        .all(|setting| setting.starts_with("filter."));
    Ok((!only_filters).then(|| token(&settings)))
}

/// Where a new branch from the checkout around `cwd` starts when you name
/// nothing: the branch a [`read`] compares with first, or the last commit
/// when there's none. This blocks, as [`read`] does.
pub(crate) fn starts_from(cwd: &Path) -> Result<String, String> {
    let git = Git::new(cwd, None, Instant::now() + READ_WITHIN);
    let head = git
        .commit("HEAD")?
        .ok_or("this repository has no commits yet, so a worktree has nothing to start from")?;
    Ok(git.bases(Some(&head))?.into_iter().next().unwrap_or(head))
}

/// Has a git command run none of the programs that an option can stop, as
/// [`read`]'s do.
pub(crate) fn keep_safe(command: &mut std::process::Command) {
    git::keep_safe(command);
}

/// The patches of `paths` in order, as many as fit in one answer and at
/// least one.
fn patches(
    git: &Git<'_>,
    scratch: &Scratch,
    sides: &Sides,
    paths: &[ChangedPath],
) -> Result<Vec<ChangedPatch>, String> {
    // One call reads them all, and each file's part starts with a header
    // that names it. A call stopped at the limit may miss the end of the
    // part it stopped in, so that one is read again.
    let all = git.patch(scratch, sides, paths, MAX_PATCHES_LEN)?;
    let mut sections = parse::sections(&all.text, paths);
    if all.cut {
        sections.remove_last();
    }
    let mut found: Vec<ChangedPatch> = Vec::new();
    let mut bytes = 0;
    for path in paths {
        let patch = match sections.take(path) {
            Some(text) => patch_of(path, text),
            // Past where the call stopped. The next ask starts here.
            None if all.cut && !found.is_empty() => break,
            // The first one is too long for the call, or git writes its
            // name another way, or it no longer differs. Reading it alone
            // tells which.
            None => alone(git, scratch, sides, path)?,
        };
        bytes += sent_len(&patch);
        if bytes > MAX_PATCHES_LEN && !found.is_empty() {
            break;
        }
        found.push(patch);
    }
    Ok(found)
}

/// One file's patch, read by itself.
fn alone(
    git: &Git<'_>,
    scratch: &Scratch,
    sides: &Sides,
    path: &ChangedPath,
) -> Result<ChangedPatch, String> {
    let read = git.patch(scratch, sides, std::slice::from_ref(path), MAX_PATCH_LEN)?;
    if read.cut {
        return Ok(missing(path, NoPatch::TooLong));
    }
    Ok(patch_of(path, read.text))
}

fn patch_of(path: &ChangedPath, text: String) -> ChangedPatch {
    if text.trim().is_empty() {
        return missing(path, NoPatch::Same);
    }
    if text.len() > MAX_PATCH_LEN {
        return missing(path, NoPatch::TooLong);
    }
    if parse::is_binary(&text) {
        return missing(path, NoPatch::Binary);
    }
    ChangedPatch {
        path: path.path.clone(),
        patch: Some(text),
        missing: None,
    }
}

fn missing(path: &ChangedPath, why: NoPatch) -> ChangedPatch {
    ChangedPatch {
        path: path.path.clone(),
        patch: None,
        missing: Some(why),
    }
}

/// How many bytes a patch takes on the wire, where a control character
/// takes six.
fn sent_len(patch: &ChangedPatch) -> usize {
    serde_json::to_string(patch).map_or(usize::MAX / 2, |json| json.len())
}

/// What stands for a file as it is now: when it last changed and how long
/// it is. It only looks at the name itself, so a link stands for itself.
fn stamp(path: &Path) -> Option<String> {
    let meta = path.symlink_metadata().ok()?;
    let changed = meta
        .modified()
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_nanos());
    Some(format!("{changed:x}-{:x}", meta.len()))
}

/// Refuses anything but a commit's own ID, which a list of commits names.
fn check_commit(id: &str) -> Result<(), String> {
    let fine = (40..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_hexdigit());
    fine.then_some(())
        .ok_or_else(|| "name the commit by its full ID".to_owned())
}

/// Refuses a path that could name something outside the checkout.
fn check_paths(paths: &[ChangedPath]) -> Result<(), String> {
    if paths.is_empty() || paths.len() > MAX_PATCH_PATHS {
        return Err(format!("ask for 1 to {MAX_PATCH_PATHS} files at a time"));
    }
    let fine = paths
        .iter()
        .flat_map(|one| std::iter::once(&one.path).chain(&one.from))
        .all(|path| inside(path));
    if !fine {
        return Err("a path has to stay inside the checkout".to_owned());
    }
    Ok(())
}

pub(crate) fn inside(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= MAX_PATH
        && !path.contains('\0')
        && Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

/// Whether a container's checkout is at a plain absolute path.
fn rooted(root: &str) -> bool {
    root.len() <= MAX_PATH
        && !root.contains('\0')
        && root.starts_with('/')
        && !Path::new(root)
            .components()
            .any(|part| part == Component::ParentDir)
}

/// What stands for these exact settings. It's a hash, so a setting changed
/// after you agreed asks again.
fn token(settings: &[String]) -> String {
    let mut hash = Context::new(&SHA256);
    for setting in settings {
        hash.update(&(setting.len() as u64).to_le_bytes());
        hash.update(setting.as_bytes());
    }
    hash.finish()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The settings as you read them: each on one line, cut when long, and a
/// last line that counts the ones left out.
fn shown(settings: &[String]) -> Vec<String> {
    let mut lines: Vec<String> = settings
        .iter()
        .take(MAX_SETTINGS)
        .map(|setting| {
            let line: String = setting
                .chars()
                .map(|c| if c.is_control() { ' ' } else { c })
                .take(MAX_SETTING_LEN)
                .collect();
            if setting.chars().count() > MAX_SETTING_LEN {
                line + "…"
            } else {
                line
            }
        })
        .collect();
    if settings.len() > MAX_SETTINGS {
        lines.push(format!("… {} more", settings.len() - MAX_SETTINGS));
    }
    lines
}

/// Marks the files that look like they hold a secret, so nothing but their
/// names reaches a model that writes a draft. Host `maxd` marks a guest's
/// too, whatever version the guest is.
pub(crate) fn mark_secrets(read: &mut ChangesRead) {
    let ChangesRead::Files { changes } = read else {
        return;
    };
    for file in &mut changes.files {
        file.secret = std::iter::once(&file.path)
            .chain(&file.from)
            .any(|path| secret_names::looks_secret(path));
    }
}

/// Checks what a guest read, since the host trusts nothing from it: the
/// sizes it may send, and paths that stay in the checkout.
pub(crate) fn checked(read: ChangesRead) -> Result<ChangesRead, String> {
    let fine = match &read {
        ChangesRead::NoCheckout => true,
        // A guest never asks, since the agent's user runs git there.
        ChangesRead::NeedsTrust { .. } => false,
        ChangesRead::Files { changes } => {
            changes.files.len() <= MAX_CHANGED_FILES
                && changes
                    .commits
                    .as_ref()
                    .is_none_or(|commits| commits.len() <= MAX_COMMITS)
                && rooted(&changes.root)
                && changes
                    .files
                    .iter()
                    .flat_map(|file| std::iter::once(&file.path).chain(&file.from))
                    .all(|path| inside(path))
        }
        ChangesRead::Patches { patches } => {
            patches.len() <= MAX_PATCH_PATHS
                && patches.iter().all(|patch| {
                    inside(&patch.path)
                        && patch
                            .patch
                            .as_ref()
                            .is_none_or(|text| text.len() <= MAX_PATCH_LEN)
                })
        }
    };
    if fine {
        Ok(read)
    } else {
        Err("the guest sent changes it may not send".to_owned())
    }
}
