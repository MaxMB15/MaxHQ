// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab beside GitHub, since [`crate::message::GITLAB_SINCE`]: how a
//! device signs in to a GitLab host, and how often it reads one.
//!
//! GitLab has nothing like a GitHub App, so each device that reads a
//! GitLab host signs in to it by itself: through your own OAuth
//! application's device flow there, with a token you made there, or, for
//! reads only, through `glab`'s own login. Whatever it holds never leaves
//! that device. A host counts as GitLab once a device signed in to it or
//! `glab` is signed in to it there, besides gitlab.com, which always does.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

/// The most characters a host's address may have.
pub const MAX_URL: usize = 300;
/// The most characters an OAuth application's client ID may have.
pub const MAX_CLIENT_ID: usize = 200;
/// The most bytes a CA certificate may have, as PEM.
pub const MAX_CA_CERT: usize = 64 * 1024;

/// How a device is signed in to a forge's host.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ForgeSignInMethod {
    /// Your own OAuth application's device flow, whose token the device
    /// refreshes.
    DeviceFlow,
    /// A token you made on the host and gave the device, such as a
    /// personal access token. It works until the host says it expires.
    Token,
    /// `glab`'s own login on the device, which MaxHQ only reads through.
    /// You sign it in and out with `glab auth`.
    Glab,
}

/// What a sign-in to a forge's host needs besides you: where the host's
/// API is, your OAuth application's client ID there, whether to ask only
/// to read, and a CA certificate for a host whose TLS chains to one of
/// your own. The device keeps it with the sign-in.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ForgeHostSetup {
    /// Where GitLab is: `https://{host}`, or with a path for one installed
    /// under it, such as `https://example.com/gitlab`. None for
    /// `https://{host}`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// The client ID of your OAuth application on the host, which the
    /// device flow signs you in through. A pasted token needs none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    /// Asks only to read, so nothing merges or approves as you there.
    #[serde(default)]
    pub read_only: bool,
    /// A CA certificate, as PEM, that the host's TLS may chain to besides
    /// the system's own roots.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ca_cert: Option<String>,
}

/// How often a device reads its GitLab hosts. gitlab.com counts every
/// request, a 304 included, against 5,000 an hour and 100 a minute for
/// each person, shared with your own browser, `glab` and git over HTTPS,
/// so the watcher reads more slowly than on GitHub and leaves some of
/// each window for you. A `maxd` from before
/// [`crate::message::GITLAB_SINCE`] leaves it out, which reads as the
/// defaults.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct GitlabSettings {
    /// Minutes between reads of a project's open merge requests.
    #[serde(default = "default_list_minutes")]
    pub list_minutes: u16,
    /// Minutes between reads of a merge request whose agent worked in the
    /// last half hour.
    #[serde(default = "default_active_minutes")]
    pub active_minutes: u16,
    /// Minutes between reads of a quiet merge request.
    #[serde(default = "default_quiet_minutes")]
    pub quiet_minutes: u16,
    /// Requests of each hour the watcher leaves for you.
    #[serde(default = "default_reserve_hour")]
    pub reserve_hour: u16,
    /// Requests of each minute the watcher leaves for you.
    #[serde(default = "default_reserve_minute")]
    pub reserve_minute: u16,
    /// Minutes between checks of a project a GitLab events task watches,
    /// while no webhook of this device's delivers there. Since
    /// [`crate::message::GITLAB_EVENTS_SINCE`]; left out, the default.
    #[serde(default = "default_events_minutes")]
    pub events_minutes: u16,
    /// Minutes between checks of such a project while its webhook
    /// delivers, which only back the webhook up. Since
    /// [`crate::message::GITLAB_EVENTS_SINCE`]; left out, the default.
    #[serde(default = "default_backstop_minutes")]
    pub backstop_minutes: u16,
}

/// The default minutes between reads of a project's open list.
pub const DEFAULT_LIST_MINUTES: u16 = 2;
/// The default minutes between reads of an active merge request.
pub const DEFAULT_ACTIVE_MINUTES: u16 = 2;
/// The default minutes between reads of a quiet merge request: twice
/// GitHub's, since GitLab counts every request.
pub const DEFAULT_QUIET_MINUTES: u16 = 10;
/// The default requests of each hour left for you.
pub const DEFAULT_RESERVE_HOUR: u16 = 1_000;
/// The default requests of each minute left for you.
pub const DEFAULT_RESERVE_MINUTE: u16 = 20;
/// The default minutes between checks for a GitLab events task's events:
/// twice GitHub's, since GitLab counts every request.
pub const DEFAULT_EVENTS_MINUTES: u16 = 2;
/// The default minutes between checks while a webhook delivers, as on
/// GitHub.
pub const DEFAULT_BACKSTOP_MINUTES: u16 = 15;
/// The most minutes between reads.
pub const MAX_MINUTES: u16 = 120;
/// The most requests of an hour left for you: gitlab.com's whole hour.
pub const MAX_RESERVE_HOUR: u16 = 5_000;
/// The most requests of a minute left for you: gitlab.com's whole minute.
pub const MAX_RESERVE_MINUTE: u16 = 100;

fn default_list_minutes() -> u16 {
    DEFAULT_LIST_MINUTES
}

fn default_active_minutes() -> u16 {
    DEFAULT_ACTIVE_MINUTES
}

fn default_quiet_minutes() -> u16 {
    DEFAULT_QUIET_MINUTES
}

fn default_reserve_hour() -> u16 {
    DEFAULT_RESERVE_HOUR
}

fn default_reserve_minute() -> u16 {
    DEFAULT_RESERVE_MINUTE
}

fn default_events_minutes() -> u16 {
    DEFAULT_EVENTS_MINUTES
}

fn default_backstop_minutes() -> u16 {
    DEFAULT_BACKSTOP_MINUTES
}

impl Default for GitlabSettings {
    fn default() -> Self {
        Self {
            list_minutes: DEFAULT_LIST_MINUTES,
            active_minutes: DEFAULT_ACTIVE_MINUTES,
            quiet_minutes: DEFAULT_QUIET_MINUTES,
            reserve_hour: DEFAULT_RESERVE_HOUR,
            reserve_minute: DEFAULT_RESERVE_MINUTE,
            events_minutes: DEFAULT_EVENTS_MINUTES,
            backstop_minutes: DEFAULT_BACKSTOP_MINUTES,
        }
    }
}

impl GitlabSettings {
    /// Whether these are the defaults, which the settings leave out.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// These settings brought into range: each wait from 1 minute to
    /// [`MAX_MINUTES`], and each reserve up to the whole of gitlab.com's
    /// window.
    #[must_use]
    pub fn in_range(mut self) -> Self {
        self.list_minutes = self.list_minutes.clamp(1, MAX_MINUTES);
        self.active_minutes = self.active_minutes.clamp(1, MAX_MINUTES);
        self.quiet_minutes = self.quiet_minutes.clamp(1, MAX_MINUTES);
        self.reserve_hour = self.reserve_hour.min(MAX_RESERVE_HOUR);
        self.reserve_minute = self.reserve_minute.min(MAX_RESERVE_MINUTE);
        self.events_minutes = self.events_minutes.clamp(1, MAX_MINUTES);
        self.backstop_minutes = self.backstop_minutes.clamp(1, MAX_MINUTES);
        self
    }
}

/// How the tokens a device makes for GitLab projects in its container
/// workspaces live. GitLab has nothing like a GitHub App's one-hour token,
/// so each workspace gets a project access token of its own, made with
/// your sign-in and ended when the workspace goes, or uses a token you
/// made for the project. Your own sign-in never goes into a container. A
/// `maxd` from before [`crate::message::CONTAINER_TOKENS_SINCE`] leaves it
/// out, which reads as the defaults.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ContainerTokenSettings {
    /// Days each token MaxHQ makes lasts, from 1 to [`MAX_TOKEN_DAYS`].
    /// GitLab ends a token at midnight UTC, so one lasts at least this
    /// long and less than a day more.
    #[serde(default = "default_token_days")]
    pub token_days: u16,
    /// Hours before a token ends that the device makes the next one, from
    /// 1 to [`MAX_ROTATE_HOURS`].
    #[serde(default = "default_rotate_hours")]
    pub rotate_hours: u16,
    /// Whether the token may use GitLab's API, the `api` scope, which
    /// `glab` and opening a merge request through the API need. Without
    /// it the token only clones and pushes, with `read_repository` and
    /// `write_repository`, and an agent opens a merge request with the
    /// push options `merge_request.create`.
    #[serde(default = "yes")]
    pub api: bool,
}

/// The default days a container's token lasts: GitLab's shortest.
pub const DEFAULT_TOKEN_DAYS: u16 = 1;
/// The default hours before a token ends that the next one is made.
pub const DEFAULT_ROTATE_HOURS: u16 = 6;
/// The most days a container's token lasts.
pub const MAX_TOKEN_DAYS: u16 = 30;
/// The most hours before a token ends that the next one is made, under
/// the shortest token's day.
pub const MAX_ROTATE_HOURS: u16 = 23;

fn default_token_days() -> u16 {
    DEFAULT_TOKEN_DAYS
}

fn default_rotate_hours() -> u16 {
    DEFAULT_ROTATE_HOURS
}

fn yes() -> bool {
    true
}

impl Default for ContainerTokenSettings {
    fn default() -> Self {
        Self {
            token_days: DEFAULT_TOKEN_DAYS,
            rotate_hours: DEFAULT_ROTATE_HOURS,
            api: true,
        }
    }
}

impl ContainerTokenSettings {
    /// Whether these are the defaults, which the settings leave out.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// These settings brought into range: from 1 to [`MAX_TOKEN_DAYS`]
    /// days, and from 1 to [`MAX_ROTATE_HOURS`] hours.
    #[must_use]
    pub fn in_range(mut self) -> Self {
        self.token_days = self.token_days.clamp(1, MAX_TOKEN_DAYS);
        self.rotate_hours = self.rotate_hours.clamp(1, MAX_ROTATE_HOURS);
        self
    }

    /// The scopes a token made with these settings asks for.
    #[must_use]
    pub fn scopes(&self) -> Vec<&'static str> {
        let mut scopes = vec!["read_repository", "write_repository"];
        if self.api {
            scopes.push("api");
        }
        scopes
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn container_token_settings_left_out_read_as_the_defaults() {
        let read: ContainerTokenSettings = serde_json::from_value(json!({})).unwrap();
        assert_eq!(read, ContainerTokenSettings::default());
        assert!(read.is_default());
        assert_eq!((read.token_days, read.rotate_hours, read.api), (1, 6, true));
        assert_eq!(
            read.scopes(),
            ["read_repository", "write_repository", "api"]
        );
        let narrow = ContainerTokenSettings { api: false, ..read };
        assert_eq!(narrow.scopes(), ["read_repository", "write_repository"]);
        let wild = ContainerTokenSettings {
            token_days: 0,
            rotate_hours: 99,
            api: true,
        }
        .in_range();
        assert_eq!((wild.token_days, wild.rotate_hours), (1, MAX_ROTATE_HOURS));
        let long = ContainerTokenSettings {
            token_days: 400,
            rotate_hours: 0,
            api: true,
        }
        .in_range();
        assert_eq!((long.token_days, long.rotate_hours), (MAX_TOKEN_DAYS, 1));
    }

    #[test]
    fn settings_left_out_read_as_the_defaults() {
        let read: GitlabSettings = serde_json::from_value(json!({})).unwrap();
        assert_eq!(read, GitlabSettings::default());
        assert!(read.is_default());
        assert_eq!(read.quiet_minutes, 10);
        assert_eq!((read.reserve_hour, read.reserve_minute), (1_000, 20));
        assert_eq!((read.events_minutes, read.backstop_minutes), (2, 15));
    }

    #[test]
    fn settings_come_into_range() {
        let wild = GitlabSettings {
            list_minutes: 0,
            active_minutes: 500,
            quiet_minutes: 10,
            reserve_hour: 9_000,
            reserve_minute: 200,
            events_minutes: 0,
            backstop_minutes: 1_000,
        }
        .in_range();
        assert_eq!(wild.list_minutes, 1);
        assert_eq!(wild.active_minutes, MAX_MINUTES);
        assert_eq!(wild.reserve_hour, MAX_RESERVE_HOUR);
        assert_eq!(wild.reserve_minute, MAX_RESERVE_MINUTE);
        assert_eq!(
            (wild.events_minutes, wild.backstop_minutes),
            (1, MAX_MINUTES)
        );
    }

    #[test]
    fn a_setup_leaves_out_what_it_has_none_of() {
        let setup = ForgeHostSetup {
            client_id: Some("abc".into()),
            ..ForgeHostSetup::default()
        };
        assert_eq!(
            serde_json::to_value(&setup).unwrap(),
            json!({"client_id": "abc", "read_only": false})
        );
        let back: ForgeHostSetup = serde_json::from_value(json!({})).unwrap();
        assert_eq!(back, ForgeHostSetup::default());
    }
}
