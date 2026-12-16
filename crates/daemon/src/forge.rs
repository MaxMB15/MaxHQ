// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What every feature that reads a forge shares: a repository is a
//! [`RepoRef`], a read or an action fails with a [`ForgeError`], and your
//! sign-in on a host is found by the repository's forge and host. The pull
//! requests' sources build on these, and so can anything else a forge
//! holds, such as runs waiting on a review.

use maxhq_core::forge::{Forge, RepoRef};
use thiserror::Error;

use crate::secrets::{self, GithubError, GitlabError, UserToken};

/// Why a forge couldn't be read or acted on, in words for a person.
#[derive(Clone, Debug, Error, PartialEq, Eq)]
pub enum ForgeError {
    /// Nothing on this device reads the forge, such as a device without a
    /// GitHub App. A watcher keeps quiet about it, since it's no news.
    #[error("{0}")]
    NoReader(String),
    /// The forge answered with an error status.
    #[error("{message}")]
    Refused {
        /// The HTTP status.
        status: u16,
        /// What the forge said, with its name.
        message: String,
    },
    /// Anything else.
    #[error("{0}")]
    Failed(String),
}

impl From<GithubError> for ForgeError {
    fn from(err: GithubError) -> Self {
        match err {
            GithubError::NoApp => Self::NoReader(err.to_string()),
            GithubError::Refused { status, .. } => Self::Refused {
                status,
                message: err.to_string(),
            },
            err => Self::Failed(err.to_string()),
        }
    }
}

/// Why nothing reads a forge on this device before its secrets are open,
/// worded for the only forge read yet.
pub fn no_reader() -> ForgeError {
    GithubError::NoApp.into()
}

/// Why a request names no repository on a forge this device reads, worded
/// for the only forge read yet.
pub fn not_a_repo() -> ForgeError {
    GithubError::BadRepo.into()
}

/// Your sign-in on this device for the forge and host `repo` is at, which
/// merges and approves as you there. The token never leaves `maxd`.
pub async fn you(repo: &RepoRef) -> Result<UserToken, ForgeError> {
    match repo.forge() {
        Forge::Github => secrets::github_user().await.map_err(ForgeError::from),
        Forge::Gitlab => secrets::gitlab_user(repo.host())
            .await
            .map_err(ForgeError::from),
    }
}

/// [`you`], for opening a PR, which a missing sign-in is worded for.
pub async fn you_to_open(repo: &RepoRef) -> Result<UserToken, ForgeError> {
    match repo.forge() {
        Forge::Github => secrets::github_user().await.map_err(github_open),
        Forge::Gitlab => secrets::gitlab_user(repo.host()).await.map_err(gitlab_open),
    }
}

/// What stopped a PR from opening on GitHub.
pub fn github_open(err: GithubError) -> ForgeError {
    match err {
        GithubError::NotSignedIn => ForgeError::Failed(
            "Sign in to GitHub in Settings to open pull requests here.".to_owned(),
        ),
        err => err.into(),
    }
}

/// What stopped an MR from opening on a GitLab.
pub fn gitlab_open(err: GitlabError) -> ForgeError {
    match err {
        GitlabError::NotSignedIn(host) => ForgeError::Failed(format!(
            "Sign in to {host} in Settings to open merge requests here."
        )),
        GitlabError::ReadOnly(host) => ForgeError::Failed(format!(
            "Your sign-in to {host} on this device only reads. Sign in again without Read only to open merge requests here."
        )),
        err => err.into(),
    }
}

/// Why nothing reads `repo`'s forge on this device.
pub fn unread(repo: &RepoRef) -> ForgeError {
    match repo.forge() {
        Forge::Github => no_reader(),
        Forge::Gitlab => GitlabError::NotSignedIn(repo.host().to_owned()).into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_github_error_keeps_its_words_and_status() {
        for err in [
            GithubError::NoApp,
            GithubError::NotSignedIn,
            GithubError::BadReply,
            GithubError::Refused {
                status: 404,
                message: "Not Found".to_owned(),
            },
        ] {
            assert_eq!(ForgeError::from(err.clone()).to_string(), err.to_string());
        }
        for (err, said) in [
            (
                github_open(GithubError::NotSignedIn),
                "Sign in to GitHub in Settings to open pull requests here.",
            ),
            (
                gitlab_open(GitlabError::NotSignedIn("gitlab.com".to_owned())),
                "Sign in to gitlab.com in Settings to open merge requests here.",
            ),
            (
                gitlab_open(GitlabError::ReadOnly("gitlab.com".to_owned())),
                "Your sign-in to gitlab.com on this device only reads. Sign in again without Read only to open merge requests here.",
            ),
        ] {
            assert_eq!(err.to_string(), said);
        }
        assert!(matches!(no_reader(), ForgeError::NoReader(_)));
        assert!(matches!(
            ForgeError::from(GithubError::Refused {
                status: 409,
                message: "moved".to_owned(),
            }),
            ForgeError::Refused { status: 409, .. }
        ));
    }
}
