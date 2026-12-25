// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Notices a repository an agent made next to your projects, so a project
//! you asked for shows in the sidebar even when the agent said nothing.
//!
//! When a turn ends, it looks one level deep in the folders that hold your
//! projects for a repository that wasn't there at the last look. The agent
//! whose turn it was made it when its commands or edits name the folder. One
//! no turn names, such as a clone from your own terminal, adds nothing: it's
//! a project once you start an agent in it or add it.
//!
//! It misses a repository further down, one in a place none of your projects
//! is in, one a scaffold made without git, and one from an agent MaxHQ
//! doesn't run. `add_project` is there for those.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use maxhq_protocol::agents::Actor;
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemBody, TimelineItem};
use tracing::warn;

use super::{Input, Manager};
use crate::guarded::guarded;
use crate::own_projects;

/// The most entries of one folder a look reads.
const MOST_ENTRIES: usize = 2_000;

/// How long a new repository waits for a turn that names it.
const WAITS: Duration = Duration::from_secs(24 * 60 * 60);

/// What the looks have seen, shared with the look that runs off the loop.
#[derive(Clone, Default)]
pub(super) struct NewRepos(Arc<Mutex<Seen>>);

#[derive(Default)]
struct Seen {
    /// The repositories in each folder looked in. A folder's first look
    /// only fills this.
    known: HashMap<PathBuf, HashSet<PathBuf>>,
    /// The ones that came since and no turn has named, with when.
    fresh: HashMap<PathBuf, Instant>,
}

impl NewRepos {
    /// Looks in `roots` and gives the repositories no turn has named yet.
    pub(super) fn look(&self, roots: &[PathBuf], home: Option<&Path>) -> Vec<PathBuf> {
        let found: Vec<(&PathBuf, HashSet<PathBuf>)> = roots
            .iter()
            .map(|root| (root, repositories(root, home)))
            .collect();
        let now = Instant::now();
        let mut seen = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        for (root, repos) in found {
            if let Some(before) = seen.known.get(root) {
                let new: Vec<PathBuf> = repos.difference(before).cloned().collect();
                seen.fresh.extend(new.into_iter().map(|repo| (repo, now)));
            }
            seen.known.insert(root.clone(), repos);
        }
        seen.fresh
            .retain(|_, since| now.duration_since(*since) < WAITS);
        seen.fresh.keys().cloned().collect()
    }

    /// Leaves `repo` out of the next looks, now that a turn named it.
    fn named(&self, repo: &Path) {
        let mut seen = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        seen.fresh.remove(repo);
    }
}

/// The git repositories right inside `root`. A linked worktree isn't one, as
/// its `.git` is a file. Folders macOS asks about are left alone.
fn repositories(root: &Path, home: Option<&Path>) -> HashSet<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return HashSet::new();
    };
    entries
        .take(MOST_ENTRIES)
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .filter(|path| !guarded(path, home) && path.join(".git").is_dir())
        .collect()
}

/// The folders your projects are in: the one around each checkout, and a
/// plain folder of yours itself, which holds what's made in it.
fn roots(mains: Vec<PathBuf>) -> Vec<PathBuf> {
    let around = mains.into_iter().filter_map(|main| {
        if main.join(".git").exists() {
            main.parent().map(Path::to_path_buf)
        } else {
            Some(main)
        }
    });
    let mut roots: Vec<PathBuf> = around.collect();
    roots.sort();
    roots.dedup();
    roots
}

/// Whether `text` has `name` as a word of its own, so `app` isn't found in
/// `my-app`.
fn names(text: &str, name: &str) -> bool {
    let inside = |c: char| c.is_alphanumeric() || matches!(c, '-' | '_' | '.');
    text.match_indices(name).any(|(at, _)| {
        !text[..at].chars().next_back().is_some_and(inside)
            && !text[at + name.len()..].chars().next().is_some_and(inside)
    })
}

/// Whether an item of a turn made something in a folder called `name`.
fn touches(item: &TimelineItem, name: &str) -> bool {
    match &item.body {
        ItemBody::Command { command, cwd, .. } => {
            names(command, name) || cwd.as_deref().is_some_and(|cwd| names(cwd, name))
        }
        ItemBody::FileChange { changes } => changes.iter().any(|change| names(&change.path, name)),
        _ => false,
    }
}

impl Manager {
    /// Looks for repositories made since the last look, off the loop, after
    /// a turn of `ended` or, with none, at the start.
    pub(super) fn look_for_new_repos(&self, ended: Option<AgentId>) {
        // An agent in a container makes what it makes in there.
        if let Some(agent) = ended
            && (self.is_dispatcher(agent)
                || self
                    .held
                    .get(&agent)
                    .is_none_or(|held| held.guest.is_some()))
        {
            return;
        }
        let repos = self.new_repos.clone();
        let (hub, db, tx) = (self.hub.clone(), self.db.clone(), self.tx.clone());
        tokio::task::spawn_blocking(move || {
            let own: HashSet<_> = match db.own_projects() {
                Ok(rows) => rows
                    .into_iter()
                    .filter(|row| !row.removed)
                    .map(|row| row.own.project)
                    .collect(),
                Err(err) => return warn!(%err, "couldn't read your projects"),
            };
            let mains = own_projects::main_folders(&hub, |project| own.contains(&project));
            let fresh = repos.look(&roots(mains), maxhq_os::home::home_dir().as_deref());
            if let Some(agent) = ended
                && !fresh.is_empty()
            {
                let _ = tx.send(Input::NewRepos { agent, fresh });
            }
        });
    }

    /// Adds each of `fresh` that the turn of `agent` that just ended made.
    pub(super) fn add_new_repos(&self, agent: AgentId, fresh: Vec<PathBuf>) {
        let Some(since) = self.last_asked(agent) else {
            return;
        };
        for repo in fresh {
            let Some(name) = repo.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            // A sub-agent's work is its lead's.
            let made = self.timelines.iter().any(|(id, timeline)| {
                self.lead_of(*id) == agent
                    && timeline
                        .kept()
                        .rev()
                        .take_while(|item| item.started_at.is_none_or(|at| at >= since))
                        .any(|item| touches(item, name))
            });
            if !made {
                continue;
            }
            self.new_repos.named(&repo);
            let (hub, db) = (self.hub.clone(), self.db.clone());
            tokio::task::spawn_blocking(move || {
                let by = Some(Actor::Agent { agent });
                if let Err(err) = own_projects::add_folder(&hub, &db, &repo, by) {
                    warn!(repo = %repo.display(), "a new repository wasn't added: {err}");
                }
            });
        }
    }

    /// When the message the agent last worked on began.
    fn last_asked(&self, agent: AgentId) -> Option<Timestamp> {
        self.timelines
            .get(&agent)?
            .kept()
            .rev()
            .find(|item| matches!(item.body, ItemBody::UserMessage { .. }))
            .and_then(|item| item.started_at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    fn repo(root: &Path, name: &str) -> PathBuf {
        let path = root.join(name);
        fs::create_dir_all(path.join(".git")).unwrap();
        path
    }

    #[test]
    fn a_look_gives_only_what_came_since_the_last_one() {
        let dir = TempDir::new();
        let root = dir.path().to_path_buf();
        repo(&root, "comet");
        let looks = NewRepos::default();
        let look = || looks.look(std::slice::from_ref(&root), None);
        assert_eq!(look(), Vec::<PathBuf>::new(), "the first look only learns");

        let made = repo(&root, "orbit");
        fs::create_dir_all(root.join("notes")).unwrap();
        // A linked worktree's `.git` is a file.
        fs::create_dir_all(root.join("comet-fix")).unwrap();
        fs::write(
            root.join("comet-fix/.git"),
            "gitdir: ../comet/.git/worktrees/fix",
        )
        .unwrap();
        assert_eq!(look(), std::slice::from_ref(&made));
        // It waits for the turn that names it.
        assert_eq!(look(), std::slice::from_ref(&made));
        looks.named(&made);
        assert_eq!(look(), Vec::<PathBuf>::new());
    }

    #[test]
    fn a_folder_first_looked_in_later_has_nothing_new() {
        let dir = TempDir::new();
        let (one, two) = (dir.path().join("one"), dir.path().join("two"));
        repo(&one, "comet");
        repo(&two, "orbit");
        let looks = NewRepos::default();
        assert_eq!(looks.look(std::slice::from_ref(&one), None).len(), 0);
        assert_eq!(looks.look(&[one, two], None).len(), 0);
    }

    #[test]
    fn a_plain_folder_holds_what_is_made_in_it() {
        let dir = TempDir::new();
        let comet = repo(dir.path(), "comet");
        let plain = dir.path().join("plain");
        fs::create_dir_all(&plain).unwrap();
        assert_eq!(
            roots(vec![comet.clone(), plain.clone()]),
            [dir.path().to_path_buf(), plain]
        );
    }

    #[test]
    fn a_folder_is_named_only_as_a_word() {
        assert!(names("git init ~/code/orbit", "orbit"));
        assert!(names("cd orbit && git init", "orbit"));
        assert!(!names("cd my-orbit && ls", "orbit"));
        assert!(!names("cat orbit.md", "orbit"));
    }
}
