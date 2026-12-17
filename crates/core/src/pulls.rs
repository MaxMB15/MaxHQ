// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The rules for an agent's pull requests: which ones a command opened,
//! when the watcher reads them, when one wakes its agent and when a merge
//! settles it.

use maxhq_protocol::forge::Forge;
use maxhq_protocol::pulls::{LinkSource, PullKey, PullLink, PullState};

use crate::forge::RepoRef;

pub mod cadence;
pub mod created;
pub mod settle;
pub mod watch;

pub use created::{changes_pulls, created_by, git_runs, GitRuns};

/// A PR's key on GitHub in the one spelling MaxHQ keeps: GitHub matches a
/// repository's name in any case, so it's kept in lower case.
pub fn key(repo: &str, number: u64) -> PullKey {
    PullKey {
        repo: repo.to_ascii_lowercase(),
        number,
        host: None,
        forge: Forge::Github,
    }
}

/// PR `number` in `repo`, on whichever forge and host it's on, in the one
/// spelling MaxHQ keeps.
pub fn key_in(repo: &RepoRef, number: u64) -> PullKey {
    PullKey {
        repo: repo.key(),
        number,
        host: repo.key_host(),
        forge: repo.forge(),
    }
}

/// The repository a PR's key is in, where it's on a forge this device
/// reads.
pub fn repo_of(key: &PullKey) -> Option<RepoRef> {
    RepoRef::at(key.host.as_deref(), &key.repo).filter(|repo| repo.forge() == key.forge)
}

/// Whether `key` is a PR in `repo`, whatever the case of either.
pub fn in_repo(key: &PullKey, repo: &RepoRef) -> bool {
    let same_host = match (&key.host, repo.key_host()) {
        (None, None) => true,
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(&b),
        _ => false,
    };
    key.forge == repo.forge() && same_host && key.repo.eq_ignore_ascii_case(repo.path())
}

/// The repository a PR's key is stored under: its path on github.com, as
/// before other hosts, and its host and path anywhere else, so two
/// repositories with one path on two hosts never share a row.
pub fn stored(key: &PullKey) -> String {
    match &key.host {
        None => key.repo.clone(),
        Some(host) => format!("{host}/{}", key.repo),
    }
}

/// Whether a link counts: one you unlinked only stops a branch match from
/// bringing it back.
pub fn shown(link: &PullLink) -> bool {
    link.source != LinkSource::Dismissed
}

/// Whether a link's PR may still be open: it is, or it hasn't been read.
pub fn open(link: &PullLink) -> bool {
    shown(link)
        && link
            .snapshot
            .as_ref()
            .is_none_or(|snapshot| snapshot.state == PullState::Open)
}

/// Whether any of an agent's PRs may still be open.
pub fn any_open(links: &[PullLink]) -> bool {
    links.iter().any(open)
}

#[cfg(test)]
pub(crate) mod fixtures {
    use maxhq_protocol::pulls::{
        ChecksState, LinkSource, Mergeable, PullLink, PullSnapshot, PullState, ReviewState,
    };
    use maxhq_protocol::time::Timestamp;

    /// An open PR with pending checks.
    pub fn snapshot() -> PullSnapshot {
        PullSnapshot {
            title: "Fix the build".into(),
            state: PullState::Open,
            draft: false,
            author: "octocat".into(),
            head: "fix-build".into(),
            base: "main".into(),
            head_sha: "abc1234def".into(),
            checks: ChecksState::Pending,
            mergeable: Mergeable::Yes,
            review: ReviewState::None,
            additions: 3,
            deletions: 1,
            updated_at: Timestamp(10),
            merged_at: None,
            url: None,
        }
    }

    /// PR `number` in owner/repo, linked at `at`.
    pub fn link(number: u64, at: u64, snapshot: Option<PullSnapshot>) -> PullLink {
        PullLink {
            key: super::key("owner/repo", number),
            source: LinkSource::Created,
            at: Timestamp(at),
            snapshot,
            watch: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::{link, snapshot};
    use super::*;

    #[test]
    fn an_unread_or_open_link_may_be_open() {
        let merged = maxhq_protocol::pulls::PullSnapshot {
            state: PullState::Merged,
            ..snapshot()
        };
        let mut dismissed = link(3, 0, None);
        dismissed.source = LinkSource::Dismissed;
        assert!(open(&link(1, 0, None)));
        assert!(open(&link(2, 0, Some(snapshot()))));
        assert!(!open(&link(4, 0, Some(merged))));
        assert!(!open(&dismissed));
        assert!(!any_open(&[dismissed]));
        assert_eq!(key("Owner/Repo", 4).repo, "owner/repo");
    }

    #[test]
    fn a_key_names_its_host_off_github_only() {
        let github = RepoRef::parse("Owner/Repo").unwrap();
        assert_eq!(key_in(&github, 4), key("owner/repo", 4));
        assert_eq!(stored(&key_in(&github, 4)), "owner/repo");
        assert_eq!(repo_of(&key("owner/repo", 4)), Some(github.clone()));
        let gitlab = RepoRef::parse("git@gitlab.com:Group/Sub/App.git").unwrap();
        let mr = key_in(&gitlab, 7);
        assert_eq!(mr.repo, "group/sub/app");
        assert_eq!(mr.host.as_deref(), Some("gitlab.com"));
        assert_eq!(mr.forge, Forge::Gitlab);
        assert_eq!(stored(&mr), "gitlab.com/group/sub/app");
        assert_eq!(repo_of(&mr), Some(gitlab.clone()));
        assert!(in_repo(&mr, &gitlab));
        assert!(!in_repo(&mr, &github));
        assert!(!in_repo(&key("group/sub/app", 7), &gitlab));
    }
}
