// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Pull requests on a forge: the ones an agent's work is linked to, what
//! the watcher last saw of each, and what the list and the viewer show. A
//! PR is its repository and number on a host, which is github.com unless
//! its key names another. GitLab's merge requests are PRs here too, each
//! numbered by its number in its project.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::forge::Forge;
use crate::ids::AgentId;
use crate::time::Timestamp;

/// One pull request.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullKey {
    /// The repository's path on its host, in lower case: "owner/name" on
    /// GitHub, the project's full path, groups and all, on GitLab.
    pub repo: String,
    /// The PR's number in the repository: on GitLab, the merge request's
    /// number in its project, as `!12` names it.
    #[specta(type = specta_typescript::Number)]
    pub number: u64,
    /// The host, in lower case, for any but github.com. A key from before
    /// [`crate::message::GITLAB_SINCE`] leaves it out, and so does every
    /// key on github.com, so such a key reads as before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// The forge the host is, left out for GitHub, which a key from before
    /// [`crate::message::GITLAB_SINCE`] is.
    #[serde(default, skip_serializing_if = "Forge::is_github")]
    pub forge: Forge,
}

impl PullKey {
    /// Whether the PR is on github.com, the only host a client from before
    /// [`crate::message::GITLAB_SINCE`] reads.
    #[must_use]
    pub fn on_github(&self) -> bool {
        self.forge == Forge::Github && self.host.is_none()
    }

    /// The host the PR is on.
    #[must_use]
    pub fn host(&self) -> &str {
        self.host.as_deref().unwrap_or_else(|| self.forge.host())
    }
}

/// Whether a PR is still open.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PullState {
    /// Open, a draft or not.
    Open,
    /// Closed without being merged.
    Closed,
    /// Merged.
    Merged,
}

/// How a PR's checks stand, all of them together.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChecksState {
    /// Every check passed.
    Passing,
    /// At least one failed.
    Failing,
    /// None failed and some still run.
    Pending,
    /// The PR has no checks.
    None,
    /// The checks couldn't be read, such as when a GitHub App's
    /// installation hasn't accepted the read permissions.
    Unknown,
}

/// Whether its forge can merge a PR as it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Mergeable {
    /// It merges cleanly.
    Yes,
    /// It conflicts with its base.
    Conflicting,
    /// The forge hasn't worked it out yet.
    Unknown,
}

/// Where a PR's reviews leave it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReviewState {
    /// Approved, with no changes asked for since.
    Approved,
    /// A reviewer asked for changes.
    ChangesRequested,
    /// No review decides it yet.
    None,
}

/// What the watcher last read of a PR.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullSnapshot {
    /// The PR's title.
    pub title: String,
    /// Open, closed or merged.
    pub state: PullState,
    /// Whether it's a draft.
    pub draft: bool,
    /// The login of whoever opened it.
    pub author: String,
    /// The branch it merges from.
    pub head: String,
    /// The branch it merges into.
    pub base: String,
    /// The commit the head branch is at.
    pub head_sha: String,
    /// Its checks, together.
    pub checks: ChecksState,
    /// Whether it merges cleanly.
    pub mergeable: Mergeable,
    /// Where its reviews leave it.
    pub review: ReviewState,
    /// Lines added.
    pub additions: u32,
    /// Lines deleted.
    pub deletions: u32,
    /// When its forge last changed it.
    pub updated_at: Timestamp,
    /// When it was merged, once it was.
    pub merged_at: Option<Timestamp>,
    /// Its page on its forge, as the forge gave it, so a client opens the
    /// page it read rather than building one. A `maxd` from before
    /// [`crate::message::GITLAB_SINCE`] leaves it out, and a client builds
    /// GitHub's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// How a PR came to be linked to an agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum LinkSource {
    /// The agent opened it with `gh pr create` or `glab mr create`.
    Created,
    /// Its head branch is the agent's branch.
    Branch,
    /// The agent linked it with a tool.
    Agent,
    /// You linked it.
    You,
    /// You unlinked it, so a branch match doesn't bring it back. A client
    /// doesn't show it.
    Dismissed,
}

/// An agent's watch on a PR: it gets a message when checks fail, required
/// checks pass, new comments or reviews arrive, no checks report for a
/// while, or the PR conflicts.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullWatch {
    /// Comments and reviews up to this time have been told to the agent.
    pub remarks_through: Option<Timestamp>,
    /// The comments and reviews at `remarks_through` already told, so one
    /// isn't told twice.
    #[specta(type = Vec<specta_typescript::Number>)]
    pub remark_ids: Vec<u64>,
    /// How many times only a comment woke the agent. The watch stops
    /// waking it for comments alone after a limit.
    pub comment_wakes: u32,
    /// Reads of the PR that failed in a row. The watch ends after a limit.
    pub failures: u32,
    /// Since when the PR's head has had no checks, while the agent waits
    /// to hear that none reported. None once a check shows up or it's
    /// been told. A watch from before this field waits from the next push.
    #[serde(default)]
    pub checks_awaited_since: Option<Timestamp>,
}

/// A PR linked to an agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullLink {
    /// The PR.
    pub key: PullKey,
    /// How it was linked.
    pub source: LinkSource,
    /// When.
    pub at: Timestamp,
    /// What the watcher last read of it, none until its first read.
    pub snapshot: Option<PullSnapshot>,
    /// The agent's watch on it, if it asked for one.
    #[serde(default)]
    pub watch: Option<PullWatch>,
}

/// Which PRs a list shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PullListState {
    /// Open ones.
    Open,
    /// Closed and merged ones.
    Closed,
}

/// A row in the PR list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullSummary {
    /// The PR.
    pub key: PullKey,
    /// What was last read of it.
    pub pull: PullSnapshot,
    /// The agents it's linked to, on the device that answered.
    pub agents: Vec<AgentId>,
}

/// How a merge combines a PR's commits.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MergeMethod {
    /// A merge commit.
    Merge,
    /// One squashed commit.
    Squash,
    /// The commits rebased onto the base.
    Rebase,
}

/// What a review said.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReviewVerdict {
    /// Approved.
    Approved,
    /// Asked for changes.
    ChangesRequested,
    /// Only commented.
    Commented,
    /// Was dismissed.
    Dismissed,
}

/// One review of a PR.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullReview {
    /// The reviewer's login.
    pub author: String,
    /// What it said.
    pub verdict: ReviewVerdict,
    /// The commit it reviewed, so a client can tell whether you approved
    /// the current head.
    pub commit_sha: String,
    /// When it was sent.
    pub at: Option<Timestamp>,
}

/// How one check stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CheckState {
    /// It passed.
    Passing,
    /// It failed.
    Failing,
    /// It still runs, or hasn't started.
    Pending,
    /// It was skipped or ended neutral.
    Skipped,
}

/// One check run or commit status on a PR's head.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullCheck {
    /// The check's name, or a status's context.
    pub name: String,
    /// How it stands.
    pub state: CheckState,
    /// Its page on its forge.
    pub url: Option<String>,
}

/// A PR as the viewer shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullDetail {
    /// Its row.
    pub summary: PullSummary,
    /// Its description, as Markdown.
    pub body: Option<String>,
    /// Its checks.
    pub checks: Vec<PullCheck>,
    /// Its reviews, oldest first.
    pub reviews: Vec<PullReview>,
    /// The merge methods the repository allows.
    pub merge_methods: Vec<MergeMethod>,
}

/// How a file changed in a PR.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PullFileStatus {
    /// It's new.
    Added,
    /// It's gone.
    Removed,
    /// Its content changed.
    Modified,
    /// It moved.
    Renamed,
    /// It was copied from another file.
    Copied,
    /// Only its mode changed.
    Changed,
    /// It didn't change.
    Unchanged,
}

/// One file a PR changes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullFile {
    /// Its path.
    pub path: String,
    /// How it changed.
    pub status: PullFileStatus,
    /// Lines added.
    pub additions: u32,
    /// Lines deleted.
    pub deletions: u32,
    /// The unified diff, which a forge leaves out for a binary or very
    /// large file.
    pub patch: Option<String>,
}

/// A comment on a PR, on the conversation or on a line.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PullComment {
    /// Its forge's ID for it.
    #[specta(type = specta_typescript::Number)]
    pub id: u64,
    /// Its author's login.
    pub author: String,
    /// What it says, as Markdown.
    pub body: String,
    /// When it was made.
    pub at: Timestamp,
    /// The file a line comment is on. None for the conversation.
    pub path: Option<String>,
    /// The line a line comment is on.
    pub line: Option<u32>,
    /// Its page on its forge.
    pub url: String,
}

/// What you do to a PR, as yourself, through the device holding your
/// sign-in on its forge.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum PullAction {
    /// Merge it.
    Merge {
        /// How.
        method: MergeMethod,
    },
    /// Approve its head.
    Approve,
}

/// The longest title a new PR may have, in characters. GitHub takes one
/// more, and GitLab no more than this.
pub const MAX_PULL_TITLE: usize = 255;

/// The longest text a new PR may have, in characters: what GitHub takes.
/// GitLab takes more.
pub const MAX_PULL_BODY: usize = 65_536;

/// A PR to open as yourself, through the device holding your sign-in on
/// its forge. Both branches are in the repository itself and named as the
/// forge names them, so "main" and not "origin/main".
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct NewPull {
    /// The branch it brings in.
    pub head: String,
    /// The branch it goes into.
    pub base: String,
    /// Its title, at most [`MAX_PULL_TITLE`] characters.
    pub title: String,
    /// What it says, as Markdown, at most [`MAX_PULL_BODY`] characters. It
    /// goes to the forge as typed, and may be empty.
    pub body: String,
    /// Whether to open it as a draft.
    pub draft: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot() -> PullSnapshot {
        PullSnapshot {
            title: "Fix the build".into(),
            state: PullState::Open,
            draft: false,
            author: "octocat".into(),
            head: "fix-build".into(),
            base: "main".into(),
            head_sha: "abc123".into(),
            checks: ChecksState::Pending,
            mergeable: Mergeable::Unknown,
            review: ReviewState::None,
            additions: 3,
            deletions: 1,
            updated_at: Timestamp(10),
            merged_at: None,
            url: None,
        }
    }

    #[test]
    fn a_link_round_trips() {
        let link = PullLink {
            key: PullKey {
                repo: "owner/repo".into(),
                number: 12,
                host: None,
                forge: Forge::Github,
            },
            source: LinkSource::Created,
            at: Timestamp(5),
            snapshot: Some(snapshot()),
            watch: Some(PullWatch {
                remark_ids: vec![4_000_000_001],
                ..PullWatch::default()
            }),
        };
        let json = serde_json::to_value(&link).expect("it serializes");
        assert_eq!(json["source"], "created");
        assert_eq!(json["snapshot"]["checks"], "pending");
        let back: PullLink = serde_json::from_value(json).expect("it reads back");
        assert_eq!(back, link);
    }

    #[test]
    fn a_github_key_reads_and_writes_as_before() {
        let key = PullKey {
            repo: "owner/repo".into(),
            number: 3,
            host: None,
            forge: Forge::Github,
        };
        let json = serde_json::to_value(&key).expect("it serializes");
        assert_eq!(json, serde_json::json!({"repo": "owner/repo", "number": 3}));
        let back: PullKey = serde_json::from_value(json).expect("it reads back");
        assert_eq!(back, key);
        assert!(back.on_github());
        assert_eq!(back.host(), "github.com");
    }

    #[test]
    fn a_gitlab_key_names_its_host_and_forge() {
        let key = PullKey {
            repo: "group/sub/project".into(),
            number: 12,
            host: Some("gitlab.example.com".into()),
            forge: Forge::Gitlab,
        };
        let json = serde_json::to_value(&key).expect("it serializes");
        assert_eq!(json["host"], "gitlab.example.com");
        assert_eq!(json["forge"], "gitlab");
        let back: PullKey = serde_json::from_value(json).expect("it reads back");
        assert_eq!(back, key);
        assert!(!back.on_github());
        assert_eq!(back.host(), "gitlab.example.com");
        let snapshot = PullSnapshot {
            url: Some("https://gitlab.example.com/group/sub/project/-/merge_requests/12".into()),
            ..snapshot()
        };
        let json = serde_json::to_value(&snapshot).expect("it serializes");
        let back: PullSnapshot = serde_json::from_value(json).expect("it reads back");
        assert_eq!(back, snapshot);
        let mut old = serde_json::to_value(snapshot).expect("it serializes");
        old.as_object_mut().unwrap().remove("url");
        let back: PullSnapshot = serde_json::from_value(old).expect("an older one reads");
        assert_eq!(back.url, None);
    }

    #[test]
    fn a_link_without_a_watch_reads() {
        let json = serde_json::json!({
            "key": {"repo": "owner/repo", "number": 3},
            "source": "branch",
            "at": 1,
            "snapshot": null,
        });
        let link: PullLink = serde_json::from_value(json).expect("it reads");
        assert_eq!(link.watch, None);
    }

    #[test]
    fn an_action_round_trips() {
        let merge = PullAction::Merge {
            method: MergeMethod::Squash,
        };
        let json = serde_json::to_value(merge).expect("it serializes");
        assert_eq!(
            json,
            serde_json::json!({"action": "merge", "method": "squash"})
        );
        let back: PullAction = serde_json::from_value(json).expect("it reads back");
        assert_eq!(back, merge);
    }

    #[test]
    fn a_detail_round_trips() {
        let detail = PullDetail {
            summary: PullSummary {
                key: PullKey {
                    repo: "owner/repo".into(),
                    number: 7,
                    host: None,
                    forge: Forge::Github,
                },
                pull: snapshot(),
                agents: vec![AgentId::derive("a")],
            },
            body: Some("Fixes it.".into()),
            checks: vec![PullCheck {
                name: "test".into(),
                state: CheckState::Failing,
                url: None,
            }],
            reviews: vec![PullReview {
                author: "octocat".into(),
                verdict: ReviewVerdict::ChangesRequested,
                commit_sha: "abc123".into(),
                at: Some(Timestamp(9)),
            }],
            merge_methods: vec![MergeMethod::Merge, MergeMethod::Rebase],
        };
        let json = serde_json::to_value(&detail).expect("it serializes");
        assert_eq!(json["reviews"][0]["verdict"], "changes_requested");
        let back: PullDetail = serde_json::from_value(json).expect("it reads back");
        assert_eq!(back, detail);
    }
}
