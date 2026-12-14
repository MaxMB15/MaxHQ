// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The services that host repositories and their pull requests. It lives in
//! the protocol so that what's sent about a repository, a pull request or a
//! run waiting on a review can say which forge it's on. Reading remotes and
//! links stays in `maxhq_core::forge`, which uses these rules.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

/// A service that hosts repositories and their pull requests.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Forge {
    /// github.com.
    Github,
}

impl Forge {
    /// The forge at `host`, whatever its case, or none for a host MaxHQ
    /// doesn't read.
    pub fn at(host: &str) -> Option<Self> {
        host.eq_ignore_ascii_case("github.com")
            .then_some(Self::Github)
    }

    /// The host its repositories are at, which a bare path names.
    pub fn host(self) -> &'static str {
        match self {
            Self::Github => "github.com",
        }
    }

    /// The path segment before a PR's number in its page's URL.
    pub fn pull_segment(self) -> &'static str {
        match self {
            Self::Github => "pull",
        }
    }

    /// Whether `path` names a repository on this forge. On GitHub that's
    /// an account and a name, each spelled the way GitHub allows.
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
        }
    }
}
