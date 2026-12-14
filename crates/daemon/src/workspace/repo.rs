// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The GitHub repository a workspace checks out, and where it lives in the
//! container.

use std::fmt;

use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::names;
use maxhq_protocol::ids::{DeviceId, ProjectId};

use crate::recipe::WORK;

/// A repository on github.com, the only forge a container clones from,
/// with the GitHub App's token.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Repo(RepoRef);

impl Repo {
    /// Reads a clone URL or `owner/name`. None for a remote that isn't on
    /// github.com.
    pub fn parse(text: &str) -> Option<Self> {
        RepoRef::parse(text)
            .filter(|repo| repo.forge() == Forge::Github)
            .map(Self)
    }

    /// The name after the owner, as GitHub shows it.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn name(&self) -> &str {
        self.0.name()
    }

    /// `owner/name`, which the GitHub App mints tokens for.
    pub fn path(&self) -> String {
        self.0.path().to_owned()
    }

    /// The URL the container clones.
    pub fn clone_url(&self) -> String {
        self.0.clone_url()
    }

    /// The checkout's folder in the container.
    pub fn dir(&self) -> String {
        format!("{WORK}/{}", self.0.name())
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
        self.0.fmt(f)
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
