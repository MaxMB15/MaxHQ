// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab's replies read into MaxHQ's terms, from a fake that answers
//! each read and keeps each write.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use maxhq_core::forge::{Forge, Known, KnownHost};
use serde_json::json;

use maxhq_protocol::pulls::{PullSide, PullSpot, ReviewLine};

use super::review::{line_numbers, CANT_TELL, LINE_GONE, NOT_A_REVIEWER, OTHER_DRAFTS};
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

    fn mutate<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        _: &'static str,
        variables: Value,
    ) -> BoxFuture<'a, Result<Value, GitlabError>> {
        self.send(user, repo, Method::POST, "graphql".to_owned(), variables)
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
async fn failed_jobs_run_again_one_by_one_or_with_their_pipeline() {
    let gitlab = source();
    let repo = repo();
    let mut mr = merge_request(4, "abc");
    mr["headPipeline"] = json!({ "id": "gid://gitlab/Ci::Pipeline/46", "status": "FAILED", "jobs": { "nodes": [
        { "id": "gid://gitlab/Ci::Build/1", "name": "test", "status": "FAILED", "allowFailure": false, "webPath": null },
        { "id": "gid://gitlab/Ci::Build/2", "name": "lint", "status": "FAILED", "allowFailure": true, "webPath": null },
        { "id": "gid://gitlab/Ci::Build/3", "name": "build", "status": "SUCCESS", "allowFailure": false, "webPath": null },
    ] } });
    gitlab.0.mrs.lock().unwrap().insert(4, mr.clone());
    let (_, checks) = gitlab.checks(&repo, 4).await.unwrap();
    assert_eq!(
        checks[0].rerun,
        Some(CheckRerun::Ready {
            id: "jobs/1".to_owned()
        })
    );
    assert_eq!((&checks[1].rerun, &checks[2].rerun), (&None, &None));

    let you = you();
    let rerun = |check, sha| gitlab.rerun(&you, &repo, 4, check, sha);
    rerun(Some("jobs/1"), "abc").await.unwrap();
    rerun(None, "abc").await.unwrap();
    let paths: Vec<String> = {
        let sent = gitlab.0.sent.lock().unwrap();
        sent.iter().map(|(_, path, _)| path.clone()).collect()
    };
    assert_eq!(
        paths,
        [
            "/projects/Group%2FApp/jobs/1/retry",
            "/projects/Group%2FApp/pipelines/46/retry"
        ]
    );

    let moved = rerun(None, "old").await.unwrap_err();
    assert_eq!(moved.to_string(), MOVED_RERUN);
    let passed = rerun(Some("jobs/3"), "abc").await.unwrap_err();
    assert_eq!(passed.to_string(), NOTHING_FAILED);
    let no = GitlabError::Refused {
        status: 403,
        message: "no".to_owned(),
    };
    gitlab.0.replies.lock().unwrap().push_back(Err(no));
    let refused = rerun(None, "abc").await.unwrap_err();
    assert_eq!(refused.to_string(), NO_RIGHTS_RERUN);
}

#[tokio::test]
async fn an_mr_merges_by_itself_where_gitlab_offers_it() {
    let gitlab = source();
    let repo = repo();
    let shown = async |auto: Value| {
        let mut mr = merge_request(4, "abc");
        for (name, value) in auto.as_object().unwrap() {
            mr[name] = value.clone();
        }
        gitlab.0.mrs.lock().unwrap().insert(4, mr);
        gitlab.detail(&repo, 4, None).await.unwrap().auto_merge
    };
    let offered = json!({ "autoMergeEnabled": false, "availableAutoMergeStrategies": ["merge_when_checks_pass"] });
    assert_eq!(shown(offered).await, Some(AutoMerge::Off));
    let not = json!({ "autoMergeEnabled": false, "availableAutoMergeStrategies": [] });
    assert_eq!(shown(not).await, Some(AutoMerge::NothingToWaitFor));
    let on = json!({ "autoMergeEnabled": true, "squashOnMerge": true, "mergeUser": { "username": "octo" } });
    assert_eq!(
        shown(on).await,
        Some(AutoMerge::On {
            method: Some(MergeMethod::Squash),
            by: Some("octo".to_owned())
        })
    );
    assert_eq!(shown(json!({})).await, None);

    let you = you();
    let set = |method| gitlab.auto_merge(&you, &repo, 4, method, "abc");
    set(Some(MergeMethod::Merge)).await.unwrap();
    set(None).await.unwrap();
    {
        let sent = gitlab.0.sent.lock().unwrap();
        assert_eq!(sent[0].1, "/projects/Group%2FApp/merge_requests/4/merge");
        assert_eq!(
            sent[0].2,
            json!({ "sha": "abc", "squash": false, "auto_merge": true, "merge_when_pipeline_succeeds": true })
        );
        assert_eq!(
            sent[1].1,
            "/projects/Group%2FApp/merge_requests/4/cancel_merge_when_pipeline_succeeds"
        );
    }

    // GitLab answers some refusals as if they went through.
    let error = json!({ "status": "error", "message": "Can't cancel the automatic merge" });
    gitlab.0.replies.lock().unwrap().push_back(Ok(error));
    let refused = set(None).await.unwrap_err();
    assert_eq!(
        refused.to_string(),
        "GitLab refused: Can't cancel the automatic merge"
    );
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
    let moved = gitlab
        .review(&you(), &repo, 4, ReviewOf::APPROVAL, "old")
        .await
        .unwrap_err();
    assert_eq!(moved.to_string(), MOVED_APPROVE);
    assert!(gitlab.0.sent.lock().unwrap().is_empty());
    gitlab
        .review(&you(), &repo, 4, ReviewOf::APPROVAL, "abc")
        .await
        .unwrap();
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
    let ended = gitlab
        .review(&you(), &repo, 4, ReviewOf::APPROVAL, "abc")
        .await
        .unwrap_err();
    assert_eq!(ended.to_string(), NOT_OPEN);
    assert!(gitlab.merged(&repo, 4).await);
}

#[tokio::test]
async fn threads_show_as_gitlab_holds_them_and_take_replies() {
    let gitlab = source();
    let repo = repo();
    let path = "/projects/Group%2FApp/merge_requests/4/discussions?per_page=100";
    let note = |id: u64, minute: u64, more: Value| {
        let mut note = json!({ "id": id, "body": "Why?", "author": { "username": "sam" }, "created_at": format!("2026-12-14T10:{minute:02}:00Z"), "system": false });
        for (name, value) in more.as_object().unwrap() {
            note[name] = value.clone();
        }
        note
    };
    let on_line = json!({ "resolvable": true, "resolved": false, "position": { "new_path": "a.rs", "new_line": 4 } });
    let found = json!([
        { "id": "6a9c", "notes": [note(1, 0, on_line.clone()), note(2, 5, on_line)] },
        { "id": "7b0d", "notes": [note(3, 2, json!({}))] },
        { "id": "8c1e", "notes": [note(4, 1, json!({ "system": true }))] },
    ]);
    gitlab.0.gets.lock().unwrap().insert(path.to_owned(), found);
    let said = gitlab.conversation(&repo, 4).await.unwrap();
    let shown: Vec<(u64, &str, Option<bool>)> = said
        .iter()
        .map(|one| {
            let thread = one.thread.as_ref().unwrap();
            (one.id, thread.id.as_str(), thread.resolved)
        })
        .collect();
    assert_eq!(
        shown,
        [
            (1, "6a9c", Some(false)),
            (3, "7b0d", None),
            (2, "6a9c", Some(false))
        ]
    );
    assert_eq!(
        (said[0].path.as_deref(), said[0].line),
        (Some("a.rs"), Some(4))
    );

    let you = you();
    gitlab
        .comment(&you, &repo, 4, Some("6a9c"), "Fixed.")
        .await
        .unwrap();
    gitlab.comment(&you, &repo, 4, None, "Hi.").await.unwrap();
    gitlab.resolve(&you, &repo, 4, "6a9c", true).await.unwrap();
    let sent = gitlab.0.sent.lock().unwrap().clone();
    let mr = "/projects/Group%2FApp/merge_requests/4";
    assert_eq!(
        sent,
        [
            (
                Method::POST,
                format!("{mr}/discussions/6a9c/notes"),
                json!({ "body": "Fixed." })
            ),
            (
                Method::POST,
                format!("{mr}/notes"),
                json!({ "body": "Hi." })
            ),
            (
                Method::PUT,
                format!("{mr}/discussions/6a9c"),
                json!({ "resolved": true })
            ),
        ]
    );
    // Nothing but an ID of GitLab's goes in a path.
    let odd = gitlab.resolve(&you, &repo, 4, "../9", true).await;
    assert_eq!(odd.unwrap_err().to_string(), NO_THREAD);
}

/// What a review of MR `number` needs: its diff, and each write's answer.
/// A review that stops halfway is remembered by its MR, so a test of one
/// takes a number of its own.
fn reviewed(number: u64, replies: Vec<Result<Value, GitlabError>>) -> Gitlab<Arc<Fake>> {
    let gitlab = source();
    let fake = &gitlab.0;
    let mr = merge_request(number, "abc");
    fake.mrs.lock().unwrap().insert(number, mr);
    let diffs = json!([{ "old_path": "a.rs", "new_path": "a.rs", "diff": "@@ -1,3 +1,4 @@\n one\n-two\n+2\n+2b\n three\n" }]);
    fake.gets
        .lock()
        .unwrap()
        .insert(diffs_path(&repo(), number, 1), diffs);
    fake.replies.lock().unwrap().extend(replies);
    gitlab
}

fn on(side: PullSide, line: u32) -> ReviewLine {
    let spot = PullSpot { side, line };
    ReviewLine {
        path: "a.rs".to_owned(),
        start: spot,
        end: spot,
        body: "Why?".to_owned(),
    }
}

#[tokio::test]
async fn a_review_is_drafted_then_decided_then_published() {
    let gitlab = reviewed(4, vec![refs(), Ok(json!([])), draft(1), draft(2)]);
    let lines = [on(PullSide::New, 4)];
    let review = ReviewOf {
        verdict: ReviewAsk::Approve,
        body: "Nice.",
        lines: &lines,
    };
    gitlab
        .review(&you(), &repo(), 4, review, "abc")
        .await
        .unwrap();
    assert_eq!(
        steps(&gitlab, 4),
        [
            "GET ",
            DRAFTS,
            "POST /draft_notes",
            "POST /draft_notes",
            "POST /approve",
            "POST /draft_notes/bulk_publish",
        ]
    );
    let sent = gitlab.0.sent.lock().unwrap().clone();
    // A line that's in both files goes by both numbers.
    assert_eq!(
        sent[2].2["position"],
        json!({
            "position_type": "text", "base_sha": "b", "start_sha": "s", "head_sha": "abc",
            "old_path": "a.rs", "new_path": "a.rs", "old_line": 3, "new_line": 4,
        })
    );
    assert_eq!(sent[3].2, json!({ "note": "Nice." }));
    assert_eq!(sent[5].2, json!({ "ids": [1, 2] }));
}

/// The commits an MR's comments are placed by.
fn refs() -> Result<Value, GitlabError> {
    Ok(json!({ "diff_refs": { "base_sha": "b", "start_sha": "s", "head_sha": "abc" } }))
}

/// GitLab's answer to a new draft.
fn draft(id: u64) -> Result<Value, GitlabError> {
    Ok(json!({ "id": id }))
}

/// GitLab not answering.
fn down() -> Result<Value, GitlabError> {
    Err(GitlabError::Refused {
        status: 502,
        message: "Bad gateway".to_owned(),
    })
}

const DRAFTS: &str = "GET /draft_notes?page=1&per_page=100";

/// What was asked of MR `number`, in order.
fn steps(gitlab: &Gitlab<Arc<Fake>>, number: u64) -> Vec<String> {
    let base = format!("/projects/Group%2FApp/merge_requests/{number}");
    let sent = gitlab.0.sent.lock().unwrap();
    sent.iter()
        .map(|(method, path, _)| format!("{method} {}", path.replace(&base, "")))
        .collect()
}

/// Approves MR `number` with a comment on a line and one on all of it.
async fn approve_with_comments(gitlab: &Gitlab<Arc<Fake>>, number: u64) -> Result<(), ForgeError> {
    gitlab.0.sent.lock().unwrap().clear();
    let lines = [on(PullSide::New, 4)];
    let review = ReviewOf {
        verdict: ReviewAsk::Approve,
        body: "Nice.",
        lines: &lines,
    };
    gitlab.review(&you(), &repo(), number, review, "abc").await
}

/// Answers the next writes with `replies`.
fn then(gitlab: &Gitlab<Arc<Fake>>, replies: Vec<Result<Value, GitlabError>>) {
    *gitlab.0.replies.lock().unwrap() = replies.into();
}

#[tokio::test]
async fn a_review_that_stopped_halfway_sends_only_whats_missing() {
    let none = || Ok(json!([]));
    let first = vec![
        refs(),
        none(),
        draft(1),
        draft(2),
        Ok(json!({})),
        down(),
        Ok(json!([{ "id": 1 }, { "id": 2 }])),
    ];
    let gitlab = reviewed(41, first);
    let stopped = approve_with_comments(&gitlab, 41).await.unwrap_err();
    let why = stopped.to_string();
    assert!(
        why.starts_with("GitLab took your approval, but not"),
        "{why}"
    );

    // The approval is out, so only the comments go, as new drafts.
    let again = vec![
        refs(),
        Ok(json!([{ "id": 1 }, { "id": 2 }])),
        Ok(json!({})),
        Ok(json!({})),
        draft(3),
        draft(4),
    ];
    then(&gitlab, again);
    approve_with_comments(&gitlab, 41).await.unwrap();
    assert_eq!(
        steps(&gitlab, 41),
        [
            "GET ",
            DRAFTS,
            "DELETE /draft_notes/1",
            "DELETE /draft_notes/2",
            "POST /draft_notes",
            "POST /draft_notes",
            "POST /draft_notes/bulk_publish",
        ]
    );
}

#[tokio::test]
async fn comments_that_went_out_unheard_arent_sent_twice() {
    let sent = |after: Vec<Result<Value, GitlabError>>| {
        let mut replies = vec![refs(), Ok(json!([])), draft(1), draft(2), Ok(json!({}))];
        replies.extend(after);
        replies
    };
    // Its answer got lost, and the drafts are gone, so they're out.
    let gitlab = reviewed(42, sent(vec![down(), Ok(json!([]))]));
    approve_with_comments(&gitlab, 42).await.unwrap();

    // It doesn't answer that either. The next try finds them gone.
    let gitlab = reviewed(43, sent(vec![down(), down()]));
    let unsure = approve_with_comments(&gitlab, 43).await.unwrap_err();
    assert_eq!(unsure.to_string(), CANT_TELL);
    then(&gitlab, vec![refs(), Ok(json!([]))]);
    approve_with_comments(&gitlab, 43).await.unwrap();
    assert_eq!(steps(&gitlab, 43), ["GET ", DRAFTS]);
}

#[tokio::test]
async fn drafts_you_wrote_on_gitlab_arent_published_with_a_review() {
    let gitlab = reviewed(44, vec![refs(), Ok(json!([{ "id": 9 }]))]);
    let refused = approve_with_comments(&gitlab, 44).await.unwrap_err();
    assert_eq!(refused.to_string(), OTHER_DRAFTS);
    assert_eq!(steps(&gitlab, 44), ["GET ", DRAFTS]);
}

#[tokio::test]
async fn an_approval_gitlab_has_already_isnt_asked_again() {
    let gitlab = reviewed(45, vec![refs(), Ok(json!([])), draft(1), draft(2)]);
    let mut mr = merge_request(45, "abc");
    mr["approvedBy"] = json!({ "nodes": [{ "username": you().login }] });
    gitlab.0.mrs.lock().unwrap().insert(45, mr);
    approve_with_comments(&gitlab, 45).await.unwrap();
    assert!(!steps(&gitlab, 45).contains(&"POST /approve".to_owned()));
}

#[tokio::test]
async fn a_review_gitlab_refuses_leaves_no_drafts() {
    let not = json!({ "mergeRequestRequestChanges": { "errors": ["Reviewer not found"] } });
    let gitlab = reviewed(4, vec![Ok(json!([])), draft(1), Ok(not)]);
    let review = ReviewOf {
        verdict: ReviewAsk::RequestChanges,
        body: "Not yet.",
        lines: &[],
    };
    let refused = gitlab.review(&you(), &repo(), 4, review, "abc").await;
    assert_eq!(refused.unwrap_err().to_string(), NOT_A_REVIEWER);
    let sent = gitlab.0.sent.lock().unwrap().clone();
    let (method, path, _) = sent.last().unwrap();
    assert_eq!(*method, Method::DELETE);
    assert!(path.ends_with("/draft_notes/1"), "{path}");

    // A line that isn't there is said before anything goes out.
    let gitlab = reviewed(4, vec![Ok(json!({}))]);
    let lines = [on(PullSide::Old, 9)];
    let review = ReviewOf {
        verdict: ReviewAsk::Comment,
        body: "",
        lines: &lines,
    };
    let gone = gitlab.review(&you(), &repo(), 4, review, "abc").await;
    assert_eq!(gone.unwrap_err().to_string(), LINE_GONE);
    assert_eq!(gitlab.0.sent.lock().unwrap().len(), 1);
}

#[test]
fn a_line_is_found_on_either_side_of_a_diff() {
    let patch = "@@ -10,3 +20,3 @@ fn a()\n one\n-two\n+2\n three\n\\ No newline at end of file\n";
    let at = |side, line| line_numbers(patch, PullSpot { side, line });
    assert_eq!(at(PullSide::Old, 10), Some((Some(10), Some(20))));
    assert_eq!(at(PullSide::Old, 11), Some((Some(11), None)));
    assert_eq!(at(PullSide::New, 21), Some((None, Some(21))));
    assert_eq!(at(PullSide::New, 22), Some((Some(12), Some(22))));
    assert_eq!(at(PullSide::New, 11), None);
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
