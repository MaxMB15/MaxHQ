// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What every feature that reads a forge shares: a repository is a
//! [`RepoRef`], a read or an action fails with a [`ForgeError`], and your
//! sign-in on a host is found by the repository's forge and host. The pull
//! requests' sources build on these, and so can anything else a forge
//! holds, such as runs waiting on a review.

use maxhq_core::forge::{Forge, RepoRef};
use thiserror::Error;

use crate::secrets::{self, GithubError, UserToken};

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
        Forge::Gitlab => Err(ForgeError::NoReader(format!(
            "This device isn't signed in to {}. Sign in to it in Settings to merge and approve here.",
            repo.host()
        ))),
    }
}

/// Why nothing reads `repo`'s forge on this device.
pub fn unread(repo: &RepoRef) -> ForgeError {
    match repo.forge() {
        Forge::Github => no_reader(),
        Forge::Gitlab => ForgeError::NoReader(format!(
            "This device isn't signed in to {}, and glab isn't either. Sign in to it in Settings.",
            repo.host()
        )),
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
