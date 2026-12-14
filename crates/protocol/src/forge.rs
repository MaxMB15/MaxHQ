// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The services that host repositories and their pull requests. It lives in
//! the protocol so that what's sent about a repository, a pull request or a
//! run waiting on a review can say which forge it's on. Reading remotes and
//! links stays in `maxhq_core::forge`, which uses these rules.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

/// A service that hosts repositories and their pull requests. GitLab's are
/// merge requests, which MaxHQ keeps as pull requests too. A client from
/// before [`crate::message::GITLAB_SINCE`] reads GitHub only.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Forge {
    /// github.com.
    #[default]
    Github,
    /// gitlab.com, or a GitLab of your own at a host you signed in to.
    Gitlab,
}

impl Forge {
    /// The forge at `host`, whatever its case, or none for a host MaxHQ
    /// doesn't know by name. A GitLab of your own is known only once you
    /// sign in to it, which `maxhq_core::forge` keeps.
    pub fn at(host: &str) -> Option<Self> {
        if host.eq_ignore_ascii_case("github.com") {
            Some(Self::Github)
        } else if host.eq_ignore_ascii_case("gitlab.com") {
            Some(Self::Gitlab)
        } else {
            None
        }
    }

    /// The host its repositories are at, which a bare path names, or
    /// GitLab's own for GitLab.
    pub fn host(self) -> &'static str {
        match self {
            Self::Github => "github.com",
            Self::Gitlab => "gitlab.com",
        }
    }

    /// Its name, for a person to read.
    pub fn name(self) -> &'static str {
        match self {
            Self::Github => "GitHub",
            Self::Gitlab => "GitLab",
        }
    }

    /// Whether this is GitHub, which a field left out reads as. It takes a
    /// reference for serde's `skip_serializing_if`.
    #[must_use]
    pub fn is_github(&self) -> bool {
        *self == Self::Github
    }

    /// The path between a repository and a PR's number in its page's URL:
    /// `pull` on GitHub, `-/merge_requests` on GitLab.
    pub fn pull_segment(self) -> &'static str {
        match self {
            Self::Github => "pull",
            Self::Gitlab => "-/merge_requests",
        }
    }

    /// The same for an issue's page.
    pub fn issue_segment(self) -> &'static str {
        match self {
            Self::Github => "issues",
            Self::Gitlab => "-/issues",
        }
    }

    /// Whether `path` names a repository on this forge. On GitHub that's
    /// an account and a name, each spelled the way GitHub allows. On GitLab
    /// it's up to twenty groups and the project's name, each a word of
    /// letters, digits, `_`, `-` and `.` that doesn't start with a `-` or
    /// a `.`.
    pub fn holds(self, path: &str) -> bool {
        match self {
            Self::Github => {
                let Some((owner, name)) = path.split_once('/') else {
                    return false;
                };
                let owner_ok = (1..=39).contains(&owner.len())
                    && owner
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-');
                let name_ok = (1..=100).contains(&name.len())
                    && name != "."
                    && name != ".."
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
                owner_ok && name_ok
            }
            Self::Gitlab => {
                let parts: Vec<&str> = path.split('/').collect();
                (2..=21).contains(&parts.len())
                    && path.len() <= 1_024
                    && parts.iter().all(|part| {
                        (1..=255).contains(&part.len())
                            && !part.starts_with(['-', '.'])
                            && !part.ends_with(".git")
                            && !part.ends_with(".atom")
                            && part
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                    })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_each_forge_by_its_host() {
        assert_eq!(Forge::at("GitHub.com"), Some(Forge::Github));
        assert_eq!(Forge::at("gitlab.com"), Some(Forge::Gitlab));
        assert_eq!(Forge::at("gitlab.example.com"), None);
        assert_eq!(Forge::default(), Forge::Github);
        assert_eq!(
            serde_json::to_value(Forge::Gitlab).unwrap(),
            serde_json::json!("gitlab")
        );
    }

    #[test]
    fn a_gitlab_path_takes_groups_but_not_gitlabs_own_words() {
        for path in [
            "group/project",
            "group/sub/project",
            "Group_1/sub.group/my-project",
        ] {
            assert!(Forge::Gitlab.holds(path), "{path}");
        }
        let deep = vec!["g"; 22].join("/");
        for path in [
            "project",
            "group/-/merge_requests",
            "group/.hidden",
            "group/project.git",
            "group/feed.atom",
            "group//project",
            "group/pro ject",
            deep.as_str(),
        ] {
            assert!(!Forge::Gitlab.holds(path), "{path}");
        }
        assert!(!Forge::Github.holds("group/sub/project"));
    }
}
