// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The composer's `#` lookup in a GitLab project: its merge requests and
//! issues, read with this device's sign-in to the host or through `glab`.
//! A number, with or without `#` or `!`, looks that one up; words search
//! titles and descriptions; nothing lists the most recently updated open
//! ones. A reply is kept for [`FRESH`], since GitLab counts every request.

use std::time::Duration;

use maxhq_core::forge::RepoRef;
use maxhq_core::git_items::{FoundItem, MAX_GIT_ITEMS};
use maxhq_protocol::context::{GitItemKind, GitItemState};
use maxhq_protocol::find::GitItemSearch;
use serde_json::Value;

use crate::pulls::gitlab::{project_id, GitlabReads};
use crate::secrets::Secrets;

/// How long a reply is used before GitLab is asked again.
const FRESH: Duration = Duration::from_secs(30);
/// How much of a description an item carries.
const BODY_CHARS: usize = 2_000;
/// How many items each list asks for.
const LISTED: usize = 20;
/// The longest search sent, in characters.
const MAX_SEARCH: usize = 128;

/// An MR or an issue as REST gives it, as the lookup keeps it.
fn found(repo: &RepoRef, item: &Value, kind: GitItemKind) -> Option<FoundItem> {
    let number = u32::try_from(item["iid"].as_u64()?).ok()?;
    let state = match (item["state"].as_str(), kind) {
        (Some("merged"), _) => GitItemState::Merged,
        (Some("closed"), _) => GitItemState::Closed,
        (_, GitItemKind::PullRequest) if item["draft"].as_bool() == Some(true) => {
            GitItemState::Draft
        }
        _ => GitItemState::Open,
    };
    let text = |name: &str| item[name].as_str().map(str::to_owned);
    Some(FoundItem {
        repo: repo.path().to_owned(),
        number,
        kind,
        title: text("title").unwrap_or_default(),
        state,
        url: text("web_url").unwrap_or_default(),
        head: text("source_branch"),
        base: text("target_branch"),
        body: text("description")
            .unwrap_or_default()
            .replace("\r\n", "\n")
            .chars()
            .take(BODY_CHARS)
            .collect(),
        updated_at: text("updated_at").unwrap_or_default(),
    })
}

/// `text` for a URL's query, with only unreserved characters left as they
/// are.
fn encoded(text: &str) -> String {
    url::form_urlencoded::byte_serialize(text.as_bytes()).collect()
}

impl Secrets {
    /// Answers a `#` lookup for `query` in the GitLab project `repo`. Why
    /// nothing could be looked up comes back in the reply's `unavailable`.
    pub async fn find_gitlab_items(&self, repo: &RepoRef, query: &str) -> GitItemSearch {
        let query = query.trim();
        let query = query.trim_start_matches(['#', '!']).trim();
        let id = project_id(repo);
        let paths: Vec<(String, GitItemKind)> =
            if !query.is_empty() && query.bytes().all(|b| b.is_ascii_digit()) {
                vec![
                    (
                        format!("/projects/{id}/merge_requests/{query}"),
                        GitItemKind::PullRequest,
                    ),
                    (format!("/projects/{id}/issues/{query}"), GitItemKind::Issue),
                ]
            } else {
                let search: String = query.chars().take(MAX_SEARCH).collect();
                let search = if search.is_empty() {
                    String::new()
                } else {
                    format!("&search={}", encoded(&search))
                };
                let list = format!("?state=opened&order_by=updated_at&per_page={LISTED}{search}");
                vec![
                    (
                        format!("/projects/{id}/merge_requests{list}"),
                        GitItemKind::PullRequest,
                    ),
                    (format!("/projects/{id}/issues{list}"), GitItemKind::Issue),
                ]
            };
        let mut items = Vec::new();
        let mut unavailable = None;
        for (path, kind) in paths {
            match self.get(repo, path, FRESH).await {
                Ok(reply) => match &*reply {
                    Value::Array(list) => {
                        items.extend(list.iter().filter_map(|item| found(repo, item, kind)));
                    }
                    one => items.extend(found(repo, one, kind)),
                },
                // A number that's an MR isn't an issue too.
                Err(crate::secrets::GitlabError::Refused { status: 404, .. }) => {}
                Err(err) => unavailable = unavailable.or(Some(err.to_string())),
            }
        }
        // An MR and an issue may share a number, so each stays.
        items.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        items.truncate(MAX_GIT_ITEMS);
        let now = self.now();
        GitItemSearch {
            repo: Some(repo.to_string()),
            items: items.into_iter().map(|item| item.into_ref(now)).collect(),
            unavailable,
        }
    }
}
