// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab's replies read into MaxHQ's terms, from a fake that answers
//! each read and keeps each write.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use maxhq_core::forge::{Forge, Known, KnownHost};
use serde_json::json;

use super::*;
use crate::secrets::fake_gitlab::merge_request;

/// Answers reads from what the test put in, and keeps writes.
#[derive(Default)]
struct Fake {
    /// REST replies by path.
    gets: Mutex<HashMap<String, Value>>,
    /// The open list.
    open: Mutex<Vec<Value>>,
    /// MRs by number.
    mrs: Mutex<HashMap<u64, Value>>,
    /// Every write, oldest first.
    sent: Mutex<Vec<(Method, String, Value)>>,
    /// What each write answers, in order; done when there's none.
    replies: Mutex<VecDeque<Result<Value, GitlabError>>>,
}

impl GitlabReads for Fake {
    fn get<'a>(
        &'a self,
        _repo: &'a RepoRef,
        path: String,
        _fresh: Duration,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>> {
        let found = self.gets.lock().unwrap().get(&path).cloned();
        Box::pin(async move { found.map(Arc::new).ok_or_else(not_found) })
    }

    fn query<'a>(
        &'a self,
        _repo: &'a RepoRef,
        name: &'static str,
        _query: &'static str,
        variables: Vec<(&'static str, String)>,
        _fresh: Duration,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>> {
        let data = match name {
            "list" => {
                json!({ "project": { "mergeRequests": { "nodes": *self.open.lock().unwrap() } } })
            }
            _ => {
                let iid: u64 = variables[1].1.parse().unwrap();
                json!({ "project": { "mergeRequest": self.mrs.lock().unwrap().get(&iid) } })
            }
        };
        Box::pin(async move { Ok(Arc::new(data)) })
    }

    fn send<'a>(
        &'a self,
        _user: &'a UserToken,
        _repo: &'a RepoRef,
        method: Method,
        path: String,
        body: Value,
    ) -> BoxFuture<'a, Result<Value, GitlabError>> {
        self.sent.lock().unwrap().push((method, path, body));
        let reply = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Ok(json!({})));
        Box::pin(async move { reply })
    }

    fn pacing(&self, _repo: &RepoRef) -> Budget {
        Budget::default()
    }

    fn forget(&self, _repo: &RepoRef, _number: Option<u64>) {}
}

fn source() -> Gitlab<Arc<Fake>> {
    Gitlab(Arc::new(Fake::default()))
}

fn repo() -> RepoRef {
    RepoRef::parse("git@gitlab.com:Group/App.git").unwrap()
}

fn you() -> UserToken {
    UserToken {
        value: maxhq_protocol::Secret::new("glpat-test-not-a-real-token-1".to_owned()),
        login: "octo".to_owned(),
    }
}

#[tokio::test]
async fn the_open_list_reads_each_mr_and_tells_forks_apart() {
    let gitlab = source();
    let mut fork = merge_request(5, "def");
    fork["sourceProject"]["fullPath"] = json!("someone/app");
    fork["draft"] = json!(true);
    *gitlab.0.open.lock().unwrap() = vec![merge_request(4, "abc"), fork];
    let listed = gitlab.open_list(&repo()).await.unwrap();
    assert_eq!(listed.len(), 2);
    assert_eq!(
        (listed[0].number, listed[0].here, listed[0].draft),
        (4, true, false)
    );
    assert_eq!(
        (listed[1].number, listed[1].here, listed[1].draft),
        (5, false, true)
    );
    assert_eq!(listed[0].head, "fix");
    assert_eq!(listed[0].author.as_deref(), Some("someone"));
}

#[tokio::test]
async fn a_summary_reads_its_pipeline_merge_status_and_reviews() {
    let gitlab = source();
    let mut failing = merge_request(4, "abc");
    failing["headPipeline"] = json!({ "status": "FAILED" });
    failing["detailedMergeStatus"] = json!("CONFLICT");
    failing["approved"] = json!(true);
    let mut asked = merge_request(5, "def");
    asked["headPipeline"] = json!({ "status": "RUNNING" });
    asked["approvedBy"] = json!({ "nodes": [{ "username": "reviewer" }] });
    asked["reviewers"] = json!({ "nodes": [
        { "username": "picky", "mergeRequestInteraction": { "reviewState": "REQUESTED_CHANGES" } }
    ] });
    let mut none = merge_request(6, "ghi");
    none["headPipeline"] = json!(null);
    none["detailedMergeStatus"] = json!("CHECKING");
    *gitlab.0.open.lock().unwrap() = vec![failing, asked, none];
    let rows = gitlab.summaries(&repo()).await.unwrap();
    let [(4, failing), (5, asked), (6, none)] = rows.as_slice() else {
        panic!("{rows:?}");
    };
    assert_eq!(failing.checks, ChecksState::Failing);
    assert_eq!(failing.mergeable, Mergeable::Conflicting);
    assert_eq!(failing.review, ReviewState::Approved);
    assert_eq!((failing.additions, failing.deletions), (3, 1));
    assert_eq!(
        failing.url.as_deref(),
        Some("https://gitlab.example.test/group/app/-/merge_requests/4")
    );
    assert_eq!(asked.checks, ChecksState::Pending);
    assert_eq!(asked.review, ReviewState::ChangesRequested);
    assert_eq!(none.checks, ChecksState::None);
    assert_eq!(none.mergeable, Mergeable::Unknown);
}

#[tokio::test]
async fn each_job_is_a_check_as_its_pipeline_counts_it() {
    let gitlab = source();
    let mut mr = merge_request(4, "abc");
    mr["headPipeline"] = json!({ "status": "RUNNING", "jobs": { "nodes": [
        { "name": "build", "status": "SUCCESS", "allowFailure": false, "webPath": "/group/app/-/jobs/1" },
        { "name": "lint", "status": "FAILED", "allowFailure": true, "webPath": "/group/app/-/jobs/2" },
        { "name": "deploy", "status": "MANUAL", "allowFailure": true, "webPath": null },
        { "name": "release", "status": "MANUAL", "allowFailure": false, "webPath": null },
        { "name": "docs", "status": "SKIPPED", "allowFailure": false, "webPath": null },
    ] } });
    gitlab.0.mrs.lock().unwrap().insert(4, mr.clone());
    let (state, checks) = gitlab.checks(&repo(), 4).await.unwrap();
    let states: Vec<(&str, CheckState)> = checks
        .iter()
        .map(|check| (check.name.as_str(), check.state))
        .collect();
    assert_eq!(
        states,
        [
            ("build", CheckState::Passing),
            ("lint", CheckState::Skipped),
            ("deploy", CheckState::Skipped),
            ("release", CheckState::Pending),
            ("docs", CheckState::Skipped),
        ]
    );
    assert_eq!(state, ChecksState::Pending);
    assert_eq!(
        checks[0].url.as_deref(),
        Some("https://gitlab.com/group/app/-/jobs/1")
    );
    mr["headPipeline"]["jobs"]["nodes"][1]["allowFailure"] = json!(false);
    gitlab.0.mrs.lock().unwrap().insert(4, mr);
    let (state, _) = gitlab.checks(&repo(), 4).await.unwrap();
    assert_eq!(state, ChecksState::Failing);
}

#[tokio::test]
async fn a_watch_reads_the_notes_of_people_and_who_they_are() {
    let gitlab = source();
    let mut mr = merge_request(4, "abc");
    mr["reviewers"] = json!({ "nodes": [
        { "username": "reviewer", "mergeRequestInteraction": { "reviewState": "REVIEWED" } }
    ] });
    gitlab.0.mrs.lock().unwrap().insert(4, mr);
    gitlab.0.gets.lock().unwrap().insert(
        "/projects/Group%2FApp/merge_requests/4/notes?sort=asc&order_by=created_at&per_page=100".to_owned(),
        json!([
            { "id": 1, "body": "added 1 commit", "system": true, "author": { "username": "someone" }, "created_at": "2026-12-14T10:00:00Z" },
            { "id": 2, "body": "Please rename this.", "system": false, "author": { "username": "reviewer" }, "created_at": "2026-12-14T11:00:00Z", "position": { "new_path": "src/lib.rs", "new_line": 12 } },
        ]),
    );
    let read = gitlab.read(&repo(), 4, None, true).await.unwrap();
    assert_eq!(read.key, maxhq_core::pulls::key_in(&repo(), 4));
    assert_eq!(read.key.forge, Forge::Gitlab);
    assert_eq!(read.key.host.as_deref(), Some("gitlab.com"));
    assert_eq!(read.remarks.len(), 1);
    let note = &read.remarks[0];
    assert_eq!(
        (note.id, note.path.as_deref(), note.line),
        (2, Some("src/lib.rs"), Some(12))
    );
    assert_eq!(
        note.url,
        "https://gitlab.example.test/group/app/-/merge_requests/4#note_2"
    );
    assert_eq!(read.known, ["someone", "reviewer"]);
    assert_eq!(read.own, ["someone"]);
    assert_eq!(read.checks.len(), 1);
    let quiet = gitlab.read(&repo(), 4, None, false).await.unwrap();
    assert!(quiet.remarks.is_empty());
}

#[tokio::test]
async fn an_mr_that_isnt_there_reads_as_404() {
    let gitlab = source();
    let missing = gitlab.read(&repo(), 9, None, false).await.unwrap_err();
    assert!(matches!(missing, ForgeError::Refused { status: 404, .. }));
}

#[tokio::test]
async fn the_viewer_shows_reviews_and_the_merges_the_project_allows() {
    let gitlab = source();
    let mut mr = merge_request(4, "abc");
    mr["approvedBy"] = json!({ "nodes": [{ "username": "lead" }] });
    mr["reviewers"] = json!({ "nodes": [
        { "username": "picky", "mergeRequestInteraction": { "reviewState": "REQUESTED_CHANGES" } },
        { "username": "lead", "mergeRequestInteraction": { "reviewState": "APPROVED" } },
    ] });
    gitlab.0.mrs.lock().unwrap().insert(4, mr);
    gitlab.0.gets.lock().unwrap().insert(
        "/projects/Group%2FApp".to_owned(),
        json!({ "squash_option": "always" }),
    );
    let detail = gitlab.detail(&repo(), 4, None).await.unwrap();
    assert_eq!(detail.body.as_deref(), Some("Fixes it."));
    assert_eq!(detail.merge_methods, [MergeMethod::Squash]);
    let verdicts: Vec<(&str, ReviewVerdict)> = detail
        .reviews
        .iter()
        .map(|review| (review.author.as_str(), review.verdict))
        .collect();
    assert_eq!(
        verdicts,
        [
            ("lead", ReviewVerdict::Approved),
            ("picky", ReviewVerdict::ChangesRequested)
        ]
    );
    assert_eq!(detail.summary.pull.review, ReviewState::ChangesRequested);
}

#[tokio::test]
async fn a_merge_sends_the_head_you_saw_and_says_why_gitlab_refused() {
    let gitlab = source();
    let repo = repo();
    gitlab
        .merge(&you(), &repo, 4, MergeMethod::Squash, "abc")
        .await
        .unwrap();
    let (method, path, body) = gitlab.0.sent.lock().unwrap()[0].clone();
    assert_eq!(method, Method::PUT);
    assert_eq!(path, "/projects/Group%2FApp/merge_requests/4/merge");
    assert_eq!(body, json!({ "sha": "abc", "squash": true }));
    let refusals = [
        (409, MOVED_MERGE),
        (401, NO_RIGHTS_MERGE),
        (405, NOT_MERGEABLE),
        (406, CONFLICTS),
    ];
    for (status, why) in refusals {
        gitlab
            .0
            .replies
            .lock()
            .unwrap()
            .push_back(Err(GitlabError::Refused {
                status,
                message: "no".to_owned(),
            }));
        let refused = gitlab
            .merge(&you(), &repo, 4, MergeMethod::Merge, "abc")
            .await;
        assert_eq!(refused.unwrap_err().to_string(), why, "{status}");
    }
    let rebase = gitlab
        .merge(&you(), &repo, 4, MergeMethod::Rebase, "abc")
        .await;
    assert_eq!(rebase.unwrap_err().to_string(), NO_REBASE);
}

#[tokio::test]
async fn an_approval_checks_the_head_first() {
    let gitlab = source();
    let repo = repo();
    gitlab
        .0
        .mrs
        .lock()
        .unwrap()
        .insert(4, merge_request(4, "abc"));
    let moved = gitlab.approve(&you(), &repo, 4, "old").await.unwrap_err();
    assert_eq!(moved.to_string(), MOVED_APPROVE);
    assert!(gitlab.0.sent.lock().unwrap().is_empty());
    gitlab.approve(&you(), &repo, 4, "abc").await.unwrap();
    let (method, path, body) = gitlab.0.sent.lock().unwrap()[0].clone();
    assert_eq!(
        (method, path.as_str()),
        (
            Method::POST,
            "/projects/Group%2FApp/merge_requests/4/approve"
        )
    );
    assert_eq!(body, json!({ "sha": "abc" }));
    let mut merged = merge_request(4, "abc");
    merged["state"] = json!("merged");
    gitlab.0.mrs.lock().unwrap().insert(4, merged);
    let ended = gitlab.approve(&you(), &repo, 4, "abc").await.unwrap_err();
    assert_eq!(ended.to_string(), NOT_OPEN);
    assert!(gitlab.merged(&repo, 4).await);
}

#[tokio::test]
async fn files_count_their_lines_from_the_diff() {
    let gitlab = source();
    gitlab.0.gets.lock().unwrap().insert(
        "/projects/Group%2FApp/merge_requests/4/diffs?page=1&per_page=30".to_owned(),
        json!([
            { "new_path": "a.rs", "old_path": "a.rs", "new_file": true, "deleted_file": false, "renamed_file": false, "diff": "@@ -0,0 +1,2 @@\n+one\n+two\n" },
            { "new_path": "b.rs", "old_path": "old.rs", "new_file": false, "deleted_file": false, "renamed_file": true, "diff": "" },
        ]),
    );
    let (files, more) = gitlab.files(&repo(), 4, 1).await.unwrap();
    assert!(!more);
    assert_eq!(
        (files[0].status, files[0].additions, files[0].deletions),
        (PullFileStatus::Added, 2, 0)
    );
    assert_eq!(
        (files[1].status, files[1].patch.as_deref()),
        (PullFileStatus::Renamed, None)
    );
}

#[tokio::test]
async fn each_forge_reads_through_its_own_source() {
    use crate::pulls::github::fake::FakePulls;
    use crate::pulls::source::{forges, forges_with};

    let github = Arc::new(FakePulls::default());
    let gitlab = Arc::new(Fake::default());
    *gitlab.open.lock().unwrap() = vec![merge_request(4, "abc")];
    let both = forges_with(github.clone(), gitlab.clone());
    let listed = both.open_list(&repo()).await.unwrap();
    assert_eq!(listed[0].number, 4);
    let on_github = RepoRef::parse("owner/repo").unwrap();
    both.open_list(&on_github).await.unwrap();
    assert_eq!(github.state().calls, ["open_list owner/repo"]);

    // Where GitLab has no source, a GitLab repository has nothing to read
    // it with, and says so.
    let only_github = forges(github);
    let unread = only_github.open_list(&repo()).await.unwrap_err();
    assert!(matches!(unread, ForgeError::NoReader(why) if why.contains("gitlab.com")));
    assert!(!only_github.merged(&repo(), 4).await);
}

#[tokio::test]
async fn a_gitlab_of_your_own_names_pages_under_its_path() {
    let known = Known::new();
    known.set([KnownHost::gitlab("https://code.pages-test.test/gitlab").unwrap()]);
    let repo = RepoRef::parse("git@code.pages-test.test:team/app.git").unwrap();
    assert_eq!(project_id(&repo), "team%2Fapp");
    assert_eq!(
        repo.pull_url(3),
        "https://code.pages-test.test/gitlab/team/app/-/merge_requests/3"
    );
    assert_eq!(
        page(&repo, "/gitlab/team/app/-/jobs/1"),
        "https://code.pages-test.test/gitlab/team/app/-/jobs/1"
    );
}

/// What GitLab answers for a project, its open MRs from a branch, the two
/// branches and the commits between them, in the order they're asked.
fn answers(open: Value, commits: Value) -> Vec<Result<Value, GitlabError>> {
    vec![
        Ok(json!({ "id": 7 })),
        Ok(open),
        Ok(json!({ "name": "fix/login" })),
        Ok(json!({ "name": "main" })),
        Ok(commits),
    ]
}

/// MR `number` from fix/login into main, as REST gives it.
fn opened(number: u64, from: u64) -> Value {
    json!({
        "iid": number,
        "web_url": format!("https://gitlab.com/Group/App/-/merge_requests/{number}"),
        "target_branch": "main",
        "source_project_id": from,
        "target_project_id": 7,
    })
}

fn fix() -> NewPull {
    NewPull {
        head: "fix/login".to_owned(),
        base: "main".to_owned(),
        title: "Fix the login".to_owned(),
        body: "Why.\n".to_owned(),
        draft: true,
    }
}

/// What came of opening [`fix`] where GitLab gives `replies`, and what was
/// sent.
async fn open_with(
    replies: Vec<Result<Value, GitlabError>>,
) -> (Result<Opened, ForgeError>, Vec<(Method, String, Value)>) {
    let gitlab = source();
    *gitlab.0.replies.lock().unwrap() = replies.into();
    let came = PullSource::open(&gitlab, &you(), &repo(), &fix()).await;
    let sent = gitlab.0.sent.lock().unwrap().clone();
    (came, sent)
}

fn no(status: u16, message: &str) -> Result<Value, GitlabError> {
    Err(GitlabError::Refused {
        status,
        message: message.to_owned(),
    })
}

#[tokio::test]
async fn an_mr_opens_once_its_branches_and_commits_are_there() {
    // A fork's MR from a branch of the same name isn't this one.
    let mut replies = answers(json!([opened(3, 8)]), json!([{ "id": "abc" }]));
    replies.push(Ok(opened(4, 7)));
    let (came, sent) = open_with(replies).await;
    assert_eq!(
        came.unwrap(),
        Opened {
            number: 4,
            url: "https://gitlab.com/Group/App/-/merge_requests/4".to_owned(),
            existing: false,
        }
    );
    let paths: Vec<&str> = sent.iter().map(|(_, path, _)| path.as_str()).collect();
    assert_eq!(
        paths,
        [
            "/projects/Group%2FApp",
            "/projects/Group%2FApp/merge_requests?state=opened&source_branch=fix%2Flogin&per_page=100",
            "/projects/Group%2FApp/repository/branches/fix%2Flogin",
            "/projects/Group%2FApp/repository/branches/main",
            "/projects/Group%2FApp/repository/commits?ref_name=main..fix%2Flogin&per_page=1",
            "/projects/Group%2FApp/merge_requests",
        ]
    );
    let (method, _, body) = sent.last().unwrap();
    assert_eq!(*method, Method::POST);
    assert_eq!(
        *body,
        json!({
            "source_branch": "fix/login",
            "target_branch": "main",
            "title": "Draft: Fix the login",
            "description": "Why.\n",
        })
    );
}

#[tokio::test]
async fn an_mr_that_is_open_already_is_the_answer() {
    let (came, sent) = open_with(answers(json!([opened(4, 7)]), json!([]))).await;
    assert!(matches!(
        came,
        Ok(Opened {
            number: 4,
            existing: true,
            ..
        })
    ));
    assert!(sent.iter().all(|(method, _, _)| *method == Method::GET));

    // One opened since the read is too, which GitLab answers with 409.
    let mut replies = answers(json!([]), json!([{ "id": "abc" }]));
    replies.push(no(409, "Another open merge request already exists"));
    replies.push(Ok(json!([opened(5, 7)])));
    let (came, _) = open_with(replies).await;
    assert!(matches!(
        came,
        Ok(Opened {
            number: 5,
            existing: true,
            ..
        })
    ));
}

#[tokio::test]
async fn what_stops_an_mr_is_said_in_words() {
    let commits = || json!([{ "id": "abc" }]);
    let with = |at: usize, reply: Result<Value, GitlabError>| {
        let mut replies = answers(json!([]), commits());
        replies.truncate(at.max(4));
        if at < 4 {
            replies[at] = reply;
        } else {
            replies.resize(at, Ok(commits()));
            replies.push(reply);
        }
        replies
    };
    for (replies, why) in [
        (
            with(0, Ok(json!({ "forked_from_project": { "id": 1 } }))),
            "Group/App is a fork, and MaxHQ can't open a merge request from a fork yet. Open it on GitLab.",
        ),
        (
            with(0, no(404, "404 Project Not Found")),
            "Your sign-in to gitlab.com can't reach Group/App.",
        ),
        (
            with(2, no(404, "404 Branch Not Found")),
            "The branch fix/login isn't on Group/App yet. Push it first, then open the merge request.",
        ),
        (
            with(3, no(404, "404 Branch Not Found")),
            "Group/App has no branch named main.",
        ),
        (
            with(4, Ok(json!([]))),
            "fix/login has no commits that main doesn't have, so there's nothing to open.",
        ),
        (
            with(5, no(403, "403 Forbidden")),
            "You need the Developer role or more on this project to open a merge request.",
        ),
        (
            with(5, no(400, "title is reserved")),
            "GitLab refused with 400: title is reserved",
        ),
    ] {
        let (came, _) = open_with(replies).await;
        assert_eq!(came.unwrap_err().to_string(), why);
    }
}
