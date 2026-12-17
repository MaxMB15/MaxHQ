// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The repository a workspace checks out, on GitHub or on a GitLab, and
//! where it lives in the container.

use std::fmt;

use maxhq_core::forge::{Forge, KnownHost, RepoRef};
use maxhq_core::names;
use maxhq_protocol::ids::{DeviceId, ProjectId};

use crate::recipe::WORK;

/// A repository a container clones over https: on github.com, with the
/// GitHub App's token, or on a GitLab, with a token for its project alone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Repo {
    repo: RepoRef,
    /// The URL the container clones.
    url: String,
    /// Where the GitLab it's on is, with any port and the path of one
    /// installed under it. None on GitHub.
    gitlab: Option<String>,
}

impl Repo {
    /// Reads a clone URL or `owner/name` on github.com. None for a remote
    /// anywhere else.
    pub fn parse(text: &str) -> Option<Self> {
        RepoRef::parse(text)
            .filter(|repo| repo.forge() == Forge::Github)
            .map(|repo| Self {
                url: repo.clone_url(),
                repo,
                gitlab: None,
            })
    }

    /// The project at `path` on the GitLab at `base`, such as
    /// `https://gitlab.example.com:8443`. None when `base` isn't an https
    /// address or `path` isn't a project's.
    pub fn on_gitlab(base: &str, path: &str) -> Option<Self> {
        let base = base.trim().trim_end_matches('/');
        let known = KnownHost::gitlab(base)?;
        let url = format!("{base}/{}.git", path.trim().trim_matches('/'));
        let repo = RepoRef::parse_on(&url, known)?;
        Some(Self {
            repo,
            url,
            gitlab: Some(base.to_owned()),
        })
    }

    /// A workspace's repository as its keys keep it: its clone URL, and
    /// where the GitLab it's on is, if it's on one. It reads without this
    /// device knowing the GitLab, so a workspace stays itself after you
    /// sign out of it.
    pub fn of(url: &str, gitlab: Option<&str>) -> Option<Self> {
        let Some(base) = gitlab else {
            return Self::parse(url);
        };
        let path = url
            .trim()
            .strip_prefix(base.trim().trim_end_matches('/'))?
            .strip_prefix('/')?
            .trim_end_matches('/');
        Self::on_gitlab(base, path.strip_suffix(".git").unwrap_or(path))
    }

    /// The forge it's on.
    pub fn forge(&self) -> Forge {
        self.repo.forge()
    }

    /// Where it is, as the forge names it.
    pub fn reference(&self) -> &RepoRef {
        &self.repo
    }

    /// Where the GitLab it's on is, or none on GitHub.
    pub fn gitlab(&self) -> Option<&str> {
        self.gitlab.as_deref()
    }

    /// Its name: the last part of its path.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn name(&self) -> &str {
        self.repo.name()
    }

    /// Its path: `owner/name` on GitHub, which the GitHub App mints tokens
    /// for, or `group/sub/project` on a GitLab.
    pub fn path(&self) -> String {
        self.repo.path().to_owned()
    }

    /// The URL the container clones.
    pub fn clone_url(&self) -> String {
        self.url.clone()
    }

    /// The host and port a container reaches to clone it, when that isn't
    /// github.com, which every container reaches anyway.
    pub fn reached(&self) -> Option<(String, u16)> {
        self.gitlab.as_ref()?;
        let authority = self
            .url
            .strip_prefix("https://")?
            .split('/')
            .next()
            .filter(|authority| !authority.is_empty())?;
        Some(match authority.rsplit_once(':') {
            Some((host, port)) => (host.to_ascii_lowercase(), port.parse().ok()?),
            None => (authority.to_ascii_lowercase(), 443),
        })
    }

    /// The checkout's folder in the container.
    pub fn dir(&self) -> String {
        format!("{WORK}/{}", self.repo.name())
    }

    /// The project every checkout of this repository belongs to, as the
    /// observers name it.
    pub fn project(&self, device: DeviceId) -> ProjectId {
        names::project(device, "", Some(&self.clone_url())).id
    }

    /// The project's name, as the observers give it.
    pub fn title(&self, device: DeviceId) -> String {
        names::project(device, "", Some(&self.clone_url())).name
    }
}

impl fmt::Display for Repo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.repo.fmt(f)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_github_remote_form() {
        for text in [
            "https://github.com/Example-User/MaxHQ.git",
            "https://github.com/Example-User/MaxHQ",
            "https://github.com/Example-User/MaxHQ/",
            "git@github.com:Example-User/MaxHQ.git",
            "ssh://git@github.com/Example-User/MaxHQ.git",
            "github.com/Example-User/MaxHQ",
            "Example-User/MaxHQ",
        ] {
            let repo = Repo::parse(text).unwrap_or_else(|| panic!("{text}"));
            assert_eq!(repo.path(), "Example-User/MaxHQ", "{text}");
        }
        let repo = Repo::parse("Example-User/MaxHQ").unwrap();
        assert_eq!(
            repo.clone_url(),
            "https://github.com/Example-User/MaxHQ.git"
        );
        assert_eq!(repo.dir(), "/home/agent/work/MaxHQ");
        assert_eq!(repo.name(), "MaxHQ");
        assert_eq!(repo.gitlab(), None);
        assert_eq!(repo.reached(), None);
    }

    #[test]
    fn refuses_other_hosts_and_odd_paths() {
        for text in [
            "https://gitlab.com/a/b.git",
            "git@gitlab.com:a/b.git",
            "a",
            "a/b/c",
            "a/",
            "../b",
            "a/b c",
            "",
        ] {
            assert_eq!(Repo::parse(text), None, "{text}");
        }
    }

    #[test]
    fn a_gitlab_project_clones_from_where_its_gitlab_is() {
        let repo = Repo::on_gitlab("https://gitlab.example.com:8443/", "group/sub/app").unwrap();
        assert_eq!(repo.forge(), Forge::Gitlab);
        assert_eq!(repo.path(), "group/sub/app");
        assert_eq!(
            repo.clone_url(),
            "https://gitlab.example.com:8443/group/sub/app.git"
        );
        assert_eq!(repo.gitlab(), Some("https://gitlab.example.com:8443"));
        assert_eq!(repo.dir(), "/home/agent/work/app");
        assert_eq!(
            repo.reached(),
            Some(("gitlab.example.com".to_owned(), 8443))
        );
        assert_eq!(repo.reference().host(), "gitlab.example.com");

        // One installed under a path keeps it in the URL but not the path.
        let under = Repo::on_gitlab("https://example.com/gitlab", "group/app").unwrap();
        assert_eq!(under.path(), "group/app");
        assert_eq!(
            under.clone_url(),
            "https://example.com/gitlab/group/app.git"
        );
        assert_eq!(under.reached(), Some(("example.com".to_owned(), 443)));

        assert_eq!(
            Repo::on_gitlab("http://gitlab.example.com", "group/app"),
            None
        );
        assert_eq!(Repo::on_gitlab("https://gitlab.example.com", "app"), None);
    }

    #[test]
    fn a_workspace_reads_its_repo_back_from_its_keys() {
        let repo = Repo::on_gitlab("https://example.com/gitlab", "group/app").unwrap();
        let back = Repo::of(&repo.clone_url(), repo.gitlab()).unwrap();
        assert_eq!(back, repo);
        // Keys that disagree read as nothing.
        assert_eq!(
            Repo::of("https://other.example/group/app.git", repo.gitlab()),
            None
        );
        let github = Repo::of("https://github.com/Example-User/MaxHQ.git", None).unwrap();
        assert_eq!(github.path(), "Example-User/MaxHQ");
    }

    #[test]
    fn names_the_project_as_the_observers_do() {
        let device = DeviceId::derive("devbox");
        let repo = Repo::parse("Example-User/MaxHQ").unwrap();
        let observed = names::project(
            DeviceId::derive("mac"),
            "/Users/max/MaxHQ",
            Some("git@github.com:example-user/maxhq.git"),
        );
        assert_eq!(repo.project(device), observed.id);
        assert_eq!(repo.title(device), "maxhq");
    }
}
