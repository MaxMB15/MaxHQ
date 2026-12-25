// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use maxhq_protocol::message::{MERGE_WAIT_SINCE, PULL_ACTS_SINCE};
use maxhq_protocol::notices::{Notice, NoticeCall, NoticeKind};
use maxhq_protocol::pulls::MergeMethod;
use maxhq_protocol::Secret;
use serde_json::json;

use super::*;
use crate::pulls::github::fake::FakePulls;
use crate::pulls::github::rest::{AutoMerging, Pull};
use crate::pulls::github::Github;
use crate::secrets::testing::hub;
use crate::secrets::GithubError;

/// When every wait here begins, so a pass can be long after it.
const LATER: Duration = Duration::from_secs(5 * 60);

fn repo() -> RepoRef {
    RepoRef::parse("owner/repo").unwrap()
}

/// PR 12 at "abc", which GitHub merges by itself.
fn waiting() -> FakePulls {
    let mut pull: Pull = serde_json::from_value(json!({
        "number": 12,
        "title": "Fix the login",
        "state": "open",
        "node_id": "PR_12",
        "user": {"login": "octocat"},
        "head": {"ref": "feature", "sha": "abc", "repo": {"full_name": "owner/repo"}},
        "base": {"ref": "main", "sha": "base", "repo": {"full_name": "owner/repo"}},
        "html_url": "https://github.com/owner/repo/pull/12",
        "updated_at": "2026-10-31T12:00:00Z",
    }))
    .unwrap();
    pull.auto_merge = Some(AutoMerging::default());
    let fake = FakePulls::default();
    fake.state().pulls.insert(repo().key(), vec![pull]);
    fake
}

/// Changes PR 12.
fn change(fake: &FakePulls, edit: impl FnOnce(&mut Pull)) {
    edit(&mut fake.state().pulls.get_mut(&repo().key()).unwrap()[0]);
}

fn open(db: &Db) -> Waits {
    Waits::open(hub(), db.clone(), |_| {
        Box::pin(async {
            Ok(UserToken {
                value: Secret::new("user-token".to_owned()),
                login: "you".to_owned(),
            })
        })
    })
}

/// Has GitHub merge PR 12 at "abc" by itself, which `answer` comes of.
async fn ask(waits: &Waits, answer: impl Future<Output = ActionOutcome>) {
    let on = PullAction::AutoMerge {
        method: Some(MergeMethod::Squash),
    };
    let key = pulls::key_in(&repo(), 12);
    waits.around(key, &on, "abc", answer).await;
}

/// Waits for PR 12 at "abc", which you just had GitHub merge by itself.
async fn left(db: &Db) -> Waits {
    let waits = open(db);
    ask(&waits, async { ActionOutcome::Done }).await;
    waits
}

/// GitHub's refusal, or what's said when its answer never came.
fn refused() -> ActionOutcome {
    ActionOutcome::Refused {
        reason: "The PR changed since you looked. Reload it first.".to_owned(),
    }
}

/// What clients see of PR 12's wait.
fn shown(waits: &Waits) -> Option<MergeWait> {
    let id = MergeWait::id_for(waits.hub.device().id, &pulls::key_in(&repo(), 12));
    match waits.hub.get(&EntityKey::MergeWait(id)) {
        Some(Entity::MergeWait(wait)) => Some(wait),
        _ => None,
    }
}

async fn look(waits: &Waits, fake: &FakePulls) -> Option<MergeWaitState> {
    let now = Timestamp::now().after(LATER);
    waits.pass(&Github(fake), now).await;
    shown(waits).map(|wait| wait.now)
}

/// The log's notices for a client at `protocol`.
async fn told(waits: &Waits, protocol: u32) -> Vec<Notice> {
    let me = waits.hub.device().id;
    let list = NoticeCall::List { limit: 20 };
    match notices::answer(waits.db.clone(), me, me, list, protocol).await {
        ActionOutcome::Notices { page } => page.notices,
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn new_commits_turn_the_merge_off_and_you_hear_of_it_once() {
    let db = Db::open_in_memory().unwrap();
    let fake = waiting();
    let waits = left(&db).await;
    assert_eq!(look(&waits, &fake).await, Some(MergeWaitState::Waiting));
    assert_eq!(shown(&waits).unwrap().title, "Fix the login");
    assert!(fake.state().auto_merges.is_empty());
    assert!(told(&waits, MERGE_WAIT_SINCE).await.is_empty());

    change(&fake, |pull| pull.head.sha = "def".to_owned());
    let off = MergeWaitState::TurnedOff { by_forge: false };
    assert_eq!(look(&waits, &fake).await, Some(off.clone()));
    assert_eq!(
        fake.state().auto_merges,
        [("PR_12".to_owned(), None, "def".to_owned())]
    );
    // It isn't looked at any more, and you hear of it once.
    let calls = fake.state().calls.len();
    assert_eq!(look(&waits, &fake).await, Some(off.clone()));
    assert_eq!(fake.state().calls.len(), calls);
    let told_you = told(&waits, MERGE_WAIT_SINCE).await;
    assert_eq!(told_you.len(), 1);
    assert_eq!(told_you[0].kind, NoticeKind::MergeWait);
    assert_eq!(told_you[0].title, "PR #12: Fix the login");
    assert_eq!(told_you[0].merge_wait.as_ref().unwrap().now, off);
    assert_eq!(
        told_you[0].summary.as_deref(),
        Some("New commits arrived, so MaxHQ turned merging off. Turn it on again?")
    );
    // A client that knows the actions but not this keeps its list.
    for older in [PULL_ACTS_SINCE, MERGE_WAIT_SINCE - 1] {
        assert!(told(&waits, older).await.is_empty());
    }
}

#[tokio::test]
async fn a_forge_that_turned_it_off_itself_is_asked_nothing() {
    let db = Db::open_in_memory().unwrap();
    let fake = waiting();
    let waits = left(&db).await;
    change(&fake, |pull| {
        pull.head.sha = "def".to_owned();
        pull.auto_merge = None;
    });
    assert_eq!(
        look(&waits, &fake).await,
        Some(MergeWaitState::TurnedOff { by_forge: true })
    );
    assert!(fake.state().auto_merges.is_empty());
}

#[tokio::test]
async fn one_that_cant_be_turned_off_is_said_and_tried_again() {
    let db = Db::open_in_memory().unwrap();
    let fake = waiting();
    let waits = left(&db).await;
    change(&fake, |pull| pull.head.sha = "def".to_owned());
    let refuse = |message: &str| {
        Some(GithubError::Refused {
            status: 422,
            message: message.to_owned(),
        })
    };
    fake.state().act_refused = refuse("Try later");
    let Some(MergeWaitState::StillOn { reason }) = look(&waits, &fake).await else {
        panic!("{:?}", shown(&waits));
    };
    assert!(reason.contains("Try later"), "{reason}");
    // Another reason isn't news.
    fake.state().act_refused = refuse("Try even later");
    assert_eq!(
        look(&waits, &fake).await,
        Some(MergeWaitState::StillOn { reason })
    );
    assert_eq!(told(&waits, MERGE_WAIT_SINCE).await.len(), 1);

    fake.state().act_refused = None;
    assert_eq!(
        look(&waits, &fake).await,
        Some(MergeWaitState::TurnedOff { by_forge: false })
    );
    assert_eq!(told(&waits, MERGE_WAIT_SINCE).await.len(), 2);
}

#[tokio::test]
async fn one_that_merged_with_new_commits_says_so() {
    let db = Db::open_in_memory().unwrap();
    let fake = waiting();
    let waits = left(&db).await;
    change(&fake, |pull| {
        pull.head.sha = "def".to_owned();
        pull.state = "closed".to_owned();
        pull.merged_at = Some("2026-10-31T12:05:00Z".to_owned());
    });
    assert_eq!(
        look(&waits, &fake).await,
        Some(MergeWaitState::MergedUnseen)
    );
}

#[tokio::test]
async fn a_wait_ends_quietly_when_it_went_as_you_saw_it_or_you_stopped_it() {
    let db = Db::open_in_memory().unwrap();
    // Merged at the commit you saw.
    let fake = waiting();
    let waits = left(&db).await;
    change(&fake, |pull| {
        pull.merged_at = Some("2026-10-31T12:05:00Z".to_owned());
    });
    assert_eq!(look(&waits, &fake).await, None);

    // Turned off on GitHub, which may take a moment to show it's on.
    let fake = waiting();
    let waits = left(&db).await;
    change(&fake, |pull| pull.auto_merge = None);
    waits.pass(&Github(&fake), Timestamp::now()).await;
    assert_eq!(
        shown(&waits).map(|wait| wait.now),
        Some(MergeWaitState::Waiting)
    );
    assert_eq!(look(&waits, &fake).await, None);

    // Turned off, or merged, from MaxHQ.
    for (action, outcome) in [
        (PullAction::AutoMerge { method: None }, ActionOutcome::Done),
        (
            PullAction::Merge {
                method: MergeMethod::Squash,
            },
            ActionOutcome::PullMerged { queued: false },
        ),
    ] {
        let waits = left(&db).await;
        let key = pulls::key_in(&repo(), 12);
        waits.around(key, &action, "abc", async { outcome }).await;
        assert_eq!(shown(&waits), None);
    }
    assert!(told(&waits, MERGE_WAIT_SINCE).await.is_empty());
}

#[tokio::test]
async fn a_restart_goes_on_watching_and_what_came_of_one_goes_after_a_week() {
    let db = Db::open_in_memory().unwrap();
    drop(left(&db).await);
    let waits = open(&db);
    assert_eq!(
        shown(&waits).map(|wait| wait.now),
        Some(MergeWaitState::Waiting)
    );
    let fake = waiting();
    change(&fake, |pull| pull.head.sha = "def".to_owned());
    assert!(look(&waits, &fake).await.is_some());

    let long_after = Timestamp::now().after(SHOWN + 2 * LATER);
    waits.pass(&Github(&fake), long_after).await;
    assert_eq!(shown(&waits), None);
    assert_eq!(open(&db).kept().len(), 0);
}

#[tokio::test]
async fn a_refused_merge_leaves_what_there_was_and_says_nothing() {
    let db = Db::open_in_memory().unwrap();
    let fake = waiting();
    // An agent pushed since you looked, so GitHub refuses.
    change(&fake, |pull| {
        pull.head.sha = "def".to_owned();
        pull.auto_merge = None;
    });
    let waits = open(&db);
    ask(&waits, async {
        // A look in the middle of it settles nothing.
        assert_eq!(look(&waits, &fake).await, None);
        refused()
    })
    .await;
    assert_eq!(look(&waits, &fake).await, None);
    assert!(told(&waits, MERGE_WAIT_SINCE).await.is_empty());
    assert_eq!(open(&db).kept().len(), 0);

    // One that new commits did turn off still says so, and once.
    let waits = left(&db).await;
    let off = Some(MergeWaitState::TurnedOff { by_forge: true });
    assert_eq!(look(&waits, &fake).await, off);
    ask(&waits, async { refused() }).await;
    assert_eq!(look(&waits, &fake).await, off);
    assert_eq!(told(&waits, MERGE_WAIT_SINCE).await.len(), 1);
}

#[tokio::test]
async fn a_merge_github_took_though_its_answer_got_lost_is_watched() {
    let db = Db::open_in_memory().unwrap();
    let fake = waiting();
    // It takes GitHub a moment to show it.
    change(&fake, |pull| pull.auto_merge = None);
    let waits = open(&db);
    ask(&waits, async { refused() }).await;
    waits.pass(&Github(&fake), Timestamp::now()).await;
    assert_eq!(shown(&waits), None);
    change(&fake, |pull| pull.auto_merge = Some(AutoMerging::default()));
    assert_eq!(look(&waits, &fake).await, Some(MergeWaitState::Waiting));
    change(&fake, |pull| pull.head.sha = "def".to_owned());
    assert_eq!(
        look(&waits, &fake).await,
        Some(MergeWaitState::TurnedOff { by_forge: false })
    );
}
