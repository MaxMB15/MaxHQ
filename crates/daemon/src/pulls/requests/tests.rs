// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use maxhq_protocol::pulls::{
    CheckState, ChecksState, MergeMethod, Mergeable, PullFileStatus, ReviewState,
};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::Secret;
use serde_json::json;

use super::*;
use crate::pulls::github::fake::FakePulls;
use crate::pulls::github::rest::{
    CheckRun, CheckRuns, Comment, File, Pull, RepoSettings, Review, Run, Runs, Status, Statuses,
};
use crate::pulls::github::{
    read, shown_checks, Github, MOVED_APPROVE, MOVED_MERGE, NOT_OPEN, YOUR_OWN,
};
use crate::secrets::GithubError;

fn repo() -> RepoRef {
    RepoRef::parse("owner/repo").unwrap()
}

fn you() -> Result<UserToken, ForgeError> {
    Ok(UserToken {
        value: Secret::new("user-token".to_owned()),
        login: "you".to_owned(),
    })
}

fn pull(number: u64, author: &str, sha: &str) -> Pull {
    serde_json::from_value(json!({
        "number": number,
        "title": format!("PR {number}"),
        "state": "open",
        "user": {"login": author},
        "head": {"ref": "feature", "sha": sha, "repo": {"full_name": "owner/repo"}},
        "base": {"ref": "main", "sha": "base", "repo": {"full_name": "owner/repo"}},
        "body": "What it does",
        "html_url": format!("https://github.com/owner/repo/pull/{number}"),
        "updated_at": format!("2026-10-31T12:00:{number:02}Z"),
        "merged_at": null,
        "mergeable": true,
        "additions": 3,
        "deletions": 1,
    }))
    .unwrap()
}

fn review(user: &str, state: &str, at: &str) -> Review {
    serde_json::from_value(json!({
        "id": 7,
        "user": {"login": user},
        "state": state,
        "body": "",
        "commit_id": "abc",
        "submitted_at": at,
        "html_url": "https://github.com/owner/repo/pull/12#review",
    }))
    .unwrap()
}

fn fake_with(pulls: Vec<Pull>) -> FakePulls {
    let fake = FakePulls::default();
    fake.state().pulls.insert(repo().key(), pulls);
    fake
}

fn run(name: &str, status: &str, conclusion: Option<&str>) -> CheckRun {
    CheckRun {
        name: name.to_owned(),
        status: status.to_owned(),
        conclusion: conclusion.map(str::to_owned),
        html_url: None,
    }
}

#[tokio::test]
async fn with_no_sign_in_nothing_is_asked() {
    let fake = fake_with(vec![pull(12, "octocat", "abc")]);
    let outcome = act(
        &Github(&fake),
        Err(GithubError::NotSignedIn.into()),
        &repo(),
        12,
        PullAction::Approve,
        "abc",
    )
    .await;
    let ActionOutcome::Refused { reason } = outcome else {
        panic!("expected a refusal, got {outcome:?}");
    };
    assert_eq!(reason, GithubError::NotSignedIn.to_string());
    assert!(fake.state().calls.is_empty());
}

#[tokio::test]
async fn a_merge_drops_the_cache_around_it_and_rereads_before_it_says_merged() {
    let fake = fake_with(vec![pull(12, "octocat", "abc")]);
    let merge = PullAction::Merge {
        method: MergeMethod::Squash,
    };
    let outcome = act(&Github(&fake), you(), &repo(), 12, merge, "abc").await;
    assert_eq!(outcome, ActionOutcome::PullMerged { queued: false });
    let state = fake.state();
    assert_eq!(
        state.calls,
        [
            "forget owner/repo#12",
            "merge owner/repo#12",
            "forget owner/repo#12",
            "pull owner/repo#12",
        ]
    );
    assert_eq!(state.merged[0].1, MergeMethod::Squash);
    assert_eq!(state.merged[0].2, "you");
}

#[tokio::test]
async fn a_merge_of_a_head_you_didnt_see_is_refused_in_words() {
    let fake = fake_with(vec![pull(12, "octocat", "new")]);
    let merge = PullAction::Merge {
        method: MergeMethod::Merge,
    };
    let outcome = act(&Github(&fake), you(), &repo(), 12, merge, "old").await;
    assert_eq!(outcome, refused_in(MOVED_MERGE));
    let state = fake.state();
    assert!(state.merged.is_empty());
    assert_eq!(state.calls.last().unwrap(), "forget owner/repo#12");
}

#[tokio::test]
async fn an_approval_rereads_and_stops_when_the_head_moved() {
    let fake = fake_with(vec![pull(12, "octocat", "new")]);
    let outcome = act(
        &Github(&fake),
        you(),
        &repo(),
        12,
        PullAction::Approve,
        "old",
    )
    .await;
    assert_eq!(outcome, refused_in(MOVED_APPROVE));
    let state = fake.state();
    assert!(!state.calls.iter().any(|call| call.starts_with("approve")));
}

#[tokio::test]
async fn an_approval_goes_at_the_head_you_saw() {
    let fake = fake_with(vec![pull(12, "octocat", "abc")]);
    let outcome = act(
        &Github(&fake),
        you(),
        &repo(),
        12,
        PullAction::Approve,
        "abc",
    )
    .await;
    assert_eq!(outcome, ActionOutcome::Done);
    let approved = fake.state().approved.clone();
    assert_eq!(approved, [((repo().key(), 12), "abc".into(), "you".into())]);
}

#[tokio::test]
async fn your_own_pr_and_a_closed_one_arent_approved() {
    let mut closed = pull(13, "octocat", "abc");
    closed.state = "closed".into();
    let fake = fake_with(vec![pull(12, "You", "abc"), closed]);
    let own = act(
        &Github(&fake),
        you(),
        &repo(),
        12,
        PullAction::Approve,
        "abc",
    )
    .await;
    assert_eq!(own, refused_in(YOUR_OWN));
    let shut = act(
        &Github(&fake),
        you(),
        &repo(),
        13,
        PullAction::Approve,
        "abc",
    )
    .await;
    assert_eq!(shut, refused_in(NOT_OPEN));
    assert!(fake.state().approved.is_empty());
}

#[tokio::test]
async fn checks_and_statuses_add_up() {
    let fake = FakePulls::default();
    let pull = pull(12, "octocat", "abc");
    fake.state().checks.insert(
        "abc".into(),
        CheckRuns {
            check_runs: vec![
                run("build", "completed", Some("success")),
                run("lint", "completed", Some("skipped")),
                run("test", "in_progress", None),
            ],
        },
    );
    let (state, checks) = shown_checks(&fake, &repo(), &pull).await;
    assert_eq!(state, ChecksState::Pending);
    let states: Vec<CheckState> = checks.iter().map(|check| check.state).collect();
    assert_eq!(
        states,
        [
            CheckState::Passing,
            CheckState::Skipped,
            CheckState::Pending
        ]
    );

    fake.state().statuses.insert(
        "abc".into(),
        Statuses {
            state: "failure".into(),
            statuses: vec![Status {
                context: "ci/deploy".into(),
                state: "error".into(),
                target_url: None,
            }],
        },
    );
    let (state, checks) = shown_checks(&fake, &repo(), &pull).await;
    assert_eq!(state, ChecksState::Failing);
    assert_eq!(checks.last().unwrap().name, "ci/deploy");
    // The PR comes from the repo itself, so workflow runs aren't read.
    assert!(!fake
        .state()
        .calls
        .iter()
        .any(|call| call.starts_with("runs")));
}

#[tokio::test]
async fn a_forks_workflow_runs_count_too() {
    let fake = FakePulls::default();
    let mut pull = pull(12, "octocat", "abc");
    pull.head.repo = Some(crate::pulls::github::rest::Repo {
        full_name: "someone/repo".into(),
    });
    fake.state().runs.insert(
        "abc".into(),
        Runs {
            workflow_runs: vec![Run {
                name: Some("CI".into()),
                status: Some("completed".into()),
                conclusion: Some("failure".into()),
                html_url: "https://github.com/owner/repo/actions/runs/1".into(),
            }],
        },
    );
    let (state, checks) = shown_checks(&fake, &repo(), &pull).await;
    assert_eq!(state, ChecksState::Failing);
    assert_eq!(checks[0].name, "CI");
}

#[tokio::test]
async fn checks_the_app_cant_read_are_unknown_and_none_are_none() {
    let fake = FakePulls::default();
    let pull = pull(12, "octocat", "abc");
    let (state, checks) = shown_checks(&fake, &repo(), &pull).await;
    assert_eq!((state, checks.len()), (ChecksState::None, 0));
    fake.state().failing = Some(GithubError::Refused {
        status: 403,
        message: "Resource not accessible by integration".into(),
    });
    let (state, _) = shown_checks(&fake, &repo(), &pull).await;
    assert_eq!(state, ChecksState::Unknown);
}

#[tokio::test]
async fn the_open_list_has_checks_reviews_and_whats_linked() {
    let fake = fake_with(vec![pull(12, "octocat", "abc"), pull(13, "octocat", "def")]);
    fake.state().checks.insert(
        "abc".into(),
        CheckRuns {
            check_runs: vec![run("build", "completed", Some("success"))],
        },
    );
    fake.state().reviews.insert(
        (repo().key(), 12),
        vec![review("a", "APPROVED", "2026-10-31T12:00:00Z")],
    );
    let agent = AgentId::derive("agent");
    let mut seen = read::snapshot(
        &pull(12, "octocat", "abc"),
        ChecksState::None,
        ReviewState::None,
        None,
    );
    seen.mergeable = Mergeable::Conflicting;
    let link = PullLink {
        key: PullKey {
            repo: "Owner/Repo".into(),
            number: 12,
            host: None,
            forge: maxhq_core::forge::Forge::Github,
        },
        source: LinkSource::Branch,
        at: Timestamp(1),
        snapshot: Some(seen),
        watch: None,
    };
    let rows = list(
        &Github(&fake),
        &repo(),
        PullListState::Open,
        &[(agent, link)],
    )
    .await
    .unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].key.number, 12);
    assert_eq!(rows[0].agents, [agent]);
    assert_eq!(rows[0].pull.checks, ChecksState::Passing);
    assert_eq!(rows[0].pull.review, ReviewState::Approved);
    assert_eq!(rows[0].pull.mergeable, Mergeable::Conflicting);
    assert_eq!(rows[1].pull.checks, ChecksState::None);
    assert!(rows[1].agents.is_empty());
}

#[tokio::test]
async fn the_closed_list_is_what_the_watcher_saw_close() {
    let fake = FakePulls::default();
    let mut merged = read::snapshot(
        &pull(9, "octocat", "abc"),
        ChecksState::None,
        ReviewState::None,
        None,
    );
    merged.state = PullState::Merged;
    let open = read::snapshot(
        &pull(10, "octocat", "def"),
        ChecksState::None,
        ReviewState::None,
        None,
    );
    let link = |number, snapshot| PullLink {
        key: PullKey {
            repo: "owner/repo".into(),
            number,
            host: None,
            forge: maxhq_core::forge::Forge::Github,
        },
        source: LinkSource::Created,
        at: Timestamp(1),
        snapshot: Some(snapshot),
        watch: None,
    };
    let agent = AgentId::derive("agent");
    let links = [(agent, link(9, merged)), (agent, link(10, open))];
    let rows = list(&Github(&fake), &repo(), PullListState::Closed, &links)
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].key.number, 9);
    assert!(fake.state().calls.is_empty());
}

#[tokio::test]
async fn the_viewer_reads_the_pull_its_checks_and_reviews() {
    let fake = fake_with(vec![pull(12, "octocat", "abc")]);
    fake.state().reviews.insert(
        (repo().key(), 12),
        vec![
            review("a", "PENDING", "2026-10-31T12:00:00Z"),
            review("b", "APPROVED", "2026-10-31T12:00:00Z"),
        ],
    );
    let detail = detail(&Github(&fake), &repo(), 12, &[]).await.unwrap();
    assert_eq!(detail.body.as_deref(), Some("What it does"));
    assert_eq!(detail.summary.pull.mergeable, Mergeable::Yes);
    assert_eq!(detail.summary.pull.review, ReviewState::Approved);
    assert_eq!(detail.reviews.len(), 1);
    assert_eq!(detail.reviews[0].commit_sha, "abc");
    assert_eq!(detail.merge_methods.len(), 3);
}

#[tokio::test]
async fn the_viewer_offers_only_the_merges_the_repo_allows() {
    let fake = fake_with(vec![pull(12, "octocat", "abc")]);
    let settings = RepoSettings {
        allow_merge_commit: false,
        allow_rebase_merge: false,
        ..RepoSettings::default()
    };
    fake.state().settings.insert(repo().key(), settings.clone());
    let squash = detail(&Github(&fake), &repo(), 12, &[]).await.unwrap();
    assert_eq!(squash.merge_methods, [MergeMethod::Squash]);

    // A repo that allows none offers all, so GitHub's refusal says why.
    let none = RepoSettings {
        allow_squash_merge: false,
        ..settings
    };
    fake.state().settings.insert(repo().key(), none);
    let all = detail(&Github(&fake), &repo(), 12, &[]).await.unwrap();
    assert_eq!(all.merge_methods.len(), 3);
}

#[tokio::test]
async fn the_branch_list_says_the_default_branch_where_github_does() {
    let fake = FakePulls::default();
    let names = vec!["dev".to_owned(), "main".to_owned()];
    fake.state().branches.insert(repo().key(), names.clone());
    let listed = |default_branch: Option<&str>| ActionOutcome::Branches {
        branches: names.clone(),
        default_branch: default_branch.map(str::to_owned),
    };
    assert_eq!(
        branches(&Github(&fake), &repo()).await.unwrap(),
        listed(None)
    );

    let settings = RepoSettings {
        default_branch: Some("main".to_owned()),
        ..RepoSettings::default()
    };
    fake.state().settings.insert(repo().key(), settings);
    assert_eq!(
        branches(&Github(&fake), &repo()).await.unwrap(),
        listed(Some("main"))
    );

    fake.state().failing = Some(GithubError::BadReply);
    assert_eq!(
        branches(&Github(&fake), &repo()).await,
        Err(GithubError::BadReply.into())
    );
}

#[tokio::test]
async fn files_and_comments_read_as_the_viewer_shows_them() {
    let fake = FakePulls::default();
    let file = |name: &str, status: &str| File {
        filename: name.into(),
        status: status.into(),
        additions: 1,
        deletions: 0,
        patch: None,
    };
    fake.state().files.insert(
        (repo().key(), 12),
        vec![
            file("a.rs", "added"),
            file("b.rs", "renamed"),
            file("c.rs", "modified"),
        ],
    );
    let (files, more) = Github(&fake).files(&repo(), 12, 1).await.unwrap();
    assert!(more);
    assert_eq!(files[1].status, PullFileStatus::Renamed);
    assert_eq!(files[0].path, "a.rs");

    fake.state().comments.insert(
        (repo().key(), 12),
        vec![Comment {
            id: 1,
            user: None,
            author_association: None,
            body: Some("Later".into()),
            created_at: "2026-10-31T12:05:00Z".into(),
            html_url: "https://github.com/owner/repo/pull/12#c1".into(),
        }],
    );
    let mut said = review("a", "CHANGES_REQUESTED", "2026-10-31T12:01:00Z");
    said.body = Some("Fix the test".into());
    let silent = review("b", "APPROVED", "2026-10-31T12:02:00Z");
    fake.state()
        .reviews
        .insert((repo().key(), 12), vec![said, silent]);
    let comments = Github(&fake).conversation(&repo(), 12).await.unwrap();
    let bodies: Vec<&str> = comments.iter().map(|c| c.body.as_str()).collect();
    assert_eq!(bodies, ["Fix the test", "Later"]);
}

/// A branch with commits, pushed to the repository, to open into main.
fn fix() -> NewPull {
    NewPull {
        head: "fix/login".to_owned(),
        base: "main".to_owned(),
        title: "Fix the login".to_owned(),
        body: "Why.\r\n\r\n- [ ] Test \u{1f600}\n  ".to_owned(),
        draft: true,
    }
}

/// A fake whose repository has main, fix/login and feature, and `pulls`.
fn pushed(pulls: Vec<Pull>) -> FakePulls {
    let fake = fake_with(pulls);
    let branches = ["main", "fix/login", "feature"].map(str::to_owned);
    fake.state().branches.insert(repo().key(), branches.into());
    fake
}

fn opened(number: u64, existing: bool) -> ActionOutcome {
    ActionOutcome::PullOpened {
        pull: maxhq_core::pulls::key("owner/repo", number),
        url: format!("https://github.com/owner/repo/pull/{number}"),
        existing,
    }
}

/// How many PRs the fake was asked to open.
fn asked(fake: &FakePulls) -> usize {
    let state = fake.state();
    let calls = state.calls.iter();
    calls.filter(|call| call.starts_with("open owner")).count()
}

#[tokio::test]
async fn a_pr_opens_as_you_with_the_body_as_typed_and_drops_the_list() {
    let fake = pushed(vec![pull(12, "octocat", "abc")]);
    let outcome = open(&Github(&fake), you(), &repo(), &fix()).await;
    assert_eq!(outcome, opened(13, false));
    let state = fake.state();
    assert_eq!(
        state.opened,
        [("owner/repo".to_owned(), fix(), "you".to_owned())]
    );
    assert_eq!(state.calls.last().unwrap(), "forget owner/repo#13");
}

#[tokio::test]
async fn opening_with_no_sign_in_asks_nothing() {
    let fake = pushed(Vec::new());
    let err = forge::github_open(GithubError::NotSignedIn);
    let outcome = open(&Github(&fake), Err(err), &repo(), &fix()).await;
    assert_eq!(
        outcome,
        refused_in("Sign in to GitHub in Settings to open pull requests here.")
    );
    assert!(fake.state().calls.is_empty());
}

#[tokio::test]
async fn a_pr_that_is_open_for_the_branch_is_the_answer() {
    let mut other = pull(9, "octocat", "abc");
    other.base.branch = "dev".to_owned();
    let mut fork = pull(8, "octocat", "abc");
    fork.head.repo = Some(crate::pulls::github::rest::Repo {
        full_name: "someone/repo".to_owned(),
    });
    let feature = NewPull {
        head: "feature".to_owned(),
        ..fix()
    };

    // The one into the same base comes first, a fork's never counts, and
    // one into another base still does.
    let fake = pushed(vec![fork.clone(), other.clone(), pull(12, "you", "abc")]);
    let outcome = open(&Github(&fake), you(), &repo(), &feature).await;
    assert_eq!(outcome, opened(12, true));
    assert_eq!(asked(&fake), 0);
    let fake = pushed(vec![fork.clone(), other]);
    let outcome = open(&Github(&fake), you(), &repo(), &feature).await;
    assert_eq!(outcome, opened(9, true));
    assert_eq!(asked(&fake), 0);
    let fake = pushed(vec![fork]);
    let outcome = open(&Github(&fake), you(), &repo(), &feature).await;
    assert_eq!(outcome, opened(9, false));
}

#[tokio::test]
async fn one_opened_a_moment_before_is_the_answer_too() {
    let fake = pushed(Vec::new());
    let mut theirs = pull(12, "octocat", "abc");
    theirs.head.branch = "fix/login".to_owned();
    fake.state().beaten = Some(theirs);
    let outcome = open(&Github(&fake), you(), &repo(), &fix()).await;
    assert_eq!(outcome, opened(12, true));
    assert!(fake.state().opened.is_empty());
}

#[tokio::test]
async fn one_whose_answer_got_lost_is_found_and_counts_as_opened() {
    let fake = pushed(Vec::new());
    fake.state().loses_answer = true;
    let outcome = open(&Github(&fake), you(), &repo(), &fix()).await;
    assert_eq!(outcome, opened(1, false));
    assert_eq!(asked(&fake), 1);
}

#[tokio::test]
async fn two_presses_at_once_open_one_pr() {
    let fake = pushed(Vec::new());
    let presses = Presses::default();
    let into_dev = NewPull {
        base: "feature".to_owned(),
        ..fix()
    };
    let (github, repo) = (Github(&fake), repo());
    let (one, two) = (fix(), into_dev);
    let (first, second) = tokio::join!(
        presses.answer(
            maxhq_protocol::ids::IdempotencyKey::derive("one"),
            open(&github, you(), &repo, &one)
        ),
        presses.answer(
            maxhq_protocol::ids::IdempotencyKey::derive("two"),
            open(&github, you(), &repo, &two)
        ),
    );
    assert_eq!((first, second), (opened(1, false), opened(1, true)));
    assert_eq!(fake.state().opened.len(), 1);
}

#[tokio::test]
async fn what_stops_a_pr_is_said_in_words() {
    let refused = |status: u16, message: &str| GithubError::Refused {
        status,
        message: message.to_owned(),
    };
    let on = |head: &str, base: &str| NewPull {
        head: head.to_owned(),
        base: base.to_owned(),
        ..fix()
    };
    type Set = fn(&mut crate::pulls::github::fake::State);
    let cases: [(&str, NewPull, Set); 4] = [
        (
            "The branch local isn't on owner/repo yet. Push it first, then open the pull request.",
            on("local", "main"),
            |_| {},
        ),
        (
            "owner/repo has no branch named origin/main.",
            on("fix/login", "origin/main"),
            |_| {},
        ),
        (
            "fix/login has no commits that main doesn't have, so there's nothing to open.",
            fix(),
            |state| state.level = vec!["fix/login".to_owned()],
        ),
        (
            "owner/repo is a fork, and MaxHQ can't open a pull request from a fork yet. Open it on GitHub.",
            fix(),
            |state| state.forks = vec!["owner/repo".to_owned()],
        ),
    ];
    for (why, pull, set) in cases {
        let fake = pushed(Vec::new());
        set(&mut fake.state());
        let outcome = open(&Github(&fake), you(), &repo(), &pull).await;
        assert_eq!(outcome, refused_in(why));
        assert!(fake.state().opened.is_empty());
    }

    let no_write = "You need write access on this repository to open a pull request.";
    for (err, why) in [
        (refused(403, "Resource not accessible"), no_write),
        (refused(404, "Not Found"), no_write),
        (
            refused(
                422,
                "Draft pull requests are not supported in this repository.",
            ),
            "GitHub refused with 422: Draft pull requests are not supported in this repository.",
        ),
        (
            GithubError::Unreachable("no route".to_owned()),
            "This device couldn't reach GitHub: no route",
        ),
    ] {
        let fake = pushed(Vec::new());
        fake.state().open_refused = Some(err);
        let outcome = open(&Github(&fake), you(), &repo(), &fix()).await;
        assert_eq!(outcome, refused_in(why));
    }

    let fake = pushed(Vec::new());
    fake.state().failing = Some(refused(404, "Not Found"));
    let outcome = open(&Github(&fake), you(), &repo(), &fix()).await;
    assert_eq!(
        outcome,
        refused_in(
            "Your GitHub sign-in can't reach owner/repo. The GitHub App has to be installed on it."
        )
    );
}
