// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use maxhq_core::forge::{Known, KnownHost};
use tokio::sync::Notify;

use super::*;

fn new(head: &str, base: &str) -> NewPull {
    NewPull {
        head: head.to_owned(),
        base: base.to_owned(),
        title: "Fix the login".to_owned(),
        body: String::new(),
        draft: false,
    }
}

fn github() -> RepoRef {
    RepoRef::parse("owner/repo").unwrap()
}

fn gitlab() -> RepoRef {
    RepoRef::parse("https://gitlab.com/group/app").unwrap()
}

/// Why `pull` is refused before anything is asked.
fn refusal(repo: &RepoRef, pull: &NewPull) -> String {
    check(repo, pull).unwrap_err().to_string()
}

#[test]
fn only_a_branch_git_would_name_goes_to_a_forge() {
    for name in ["main", "fix/login", "feat/#12", "release-1.2", "a@b"] {
        assert!(names_a_branch(name), "{name}");
    }
    for name in [
        "",
        "-x",
        "/x",
        "x/",
        "x.",
        "a..b",
        "a//b",
        "someone:main",
        "a b",
        "a\nb",
        "x~1",
        "x^",
        "a?b",
        "a*",
        "a[b",
        "a\\b",
        "x@{1}",
        ".x",
        "a/.b",
        "x.lock",
    ] {
        assert!(!names_a_branch(name), "{name}");
    }
    assert_eq!(
        refusal(&github(), &new("someone:main", "main")),
        "\"someone:main\" isn't the name of a branch."
    );
}

#[test]
fn a_branch_into_itself_and_a_blank_title_are_refused() {
    assert_eq!(
        refusal(&github(), &new("main", "main")),
        "A pull request goes from one branch into another, and both are main here."
    );
    let blank = NewPull {
        title: " \n".to_owned(),
        ..new("fix", "main")
    };
    assert_eq!(
        refusal(&gitlab(), &blank),
        "The merge request needs a title."
    );
}

#[test]
fn a_title_and_a_description_past_what_forges_take_are_refused() {
    let titled = |length: usize, draft: bool| NewPull {
        // Two bytes each, since the caps count characters.
        title: "é".repeat(length),
        draft,
        ..new("fix", "main")
    };
    for repo in [github(), gitlab()] {
        assert_eq!(check(&repo, &titled(255, false)), Ok(()));
        assert_eq!(
            refusal(&repo, &titled(256, false)),
            "The title is too long. It may have 255 characters."
        );
    }
    // GitLab marks a draft in the title itself.
    assert_eq!(check(&github(), &titled(255, true)), Ok(()));
    assert_eq!(check(&gitlab(), &titled(248, true)), Ok(()));
    assert_eq!(
        refusal(&gitlab(), &titled(249, true)),
        "The title is too long. It may have 248 characters."
    );

    let bodied = |length: usize| NewPull {
        body: "é".repeat(length),
        ..new("fix", "main")
    };
    assert_eq!(check(&github(), &bodied(65_536)), Ok(()));
    assert_eq!(
        refusal(&github(), &bodied(65_537)),
        "The description is too long. It may have 65536 characters."
    );
}

#[test]
fn only_a_gitlab_draft_says_so_in_its_title() {
    let draft = |title: &str| NewPull {
        title: title.to_owned(),
        draft: true,
        ..new("fix", "main")
    };
    assert_eq!(sent_title(Forge::Github, &draft("Fix")), "Fix");
    assert_eq!(sent_title(Forge::Gitlab, &draft("Fix")), "Draft: Fix");
    assert_eq!(
        sent_title(Forge::Gitlab, &draft("draft: Fix")),
        "draft: Fix"
    );
    assert_eq!(
        sent_title(Forge::Gitlab, &new("fix", "main")),
        "Fix the login"
    );
}

#[test]
fn what_a_sign_in_cant_do_is_said_in_the_forge_s_words() {
    let known = Known::new();
    known.set(KnownHost::gitlab("https://gitlab.open.example.test"));
    let own = RepoRef::parse("https://gitlab.open.example.test/group/app").unwrap();
    assert_eq!(
        out_of_reach(&own),
        "Your sign-in to gitlab.open.example.test can't reach group/app."
    );
    assert_eq!(
        fork_refusal(&own),
        "group/app is a fork, and MaxHQ can't open a merge request from a fork yet. Open it on GitLab."
    );
    assert_eq!(
        no_write(&github()),
        "You need write access on this repository to open a pull request."
    );
}

fn opened(number: u64) -> ActionOutcome {
    ActionOutcome::PullOpened {
        pull: maxhq_core::pulls::key_in(&github(), number),
        url: github().pull_url(number),
        existing: false,
    }
}

#[tokio::test]
async fn a_resend_waits_for_the_first_answer_and_later_ones_get_it_too() {
    let presses = Arc::new(Presses::default());
    let runs = Arc::new(AtomicUsize::new(0));
    let (started, go) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let key = IdempotencyKey::derive("press");
    let first = tokio::spawn({
        let (presses, runs) = (presses.clone(), runs.clone());
        let (started, go) = (started.clone(), go.clone());
        async move {
            let open = async {
                runs.fetch_add(1, Ordering::SeqCst);
                started.notify_one();
                go.notified().await;
                opened(12)
            };
            presses.answer(key, open).await
        }
    });
    started.notified().await;
    let never = || async { unreachable!("the key was seen before") };
    let second = tokio::spawn({
        let presses = presses.clone();
        async move { presses.answer(key, never()).await }
    });
    tokio::task::yield_now().await;
    go.notify_one();
    assert_eq!(first.await.unwrap(), opened(12));
    assert_eq!(second.await.unwrap(), opened(12));
    // The answer got lost and the app asks again: it's still the one that
    // was opened, not one that was there.
    assert_eq!(presses.answer(key, never()).await, opened(12));
    assert_eq!(runs.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn two_presses_open_one_after_the_other() {
    let presses = Presses::default();
    let inside = AtomicUsize::new(0);
    let open = || async {
        assert_eq!(inside.fetch_add(1, Ordering::SeqCst), 0);
        tokio::task::yield_now().await;
        inside.fetch_sub(1, Ordering::SeqCst);
        opened(12)
    };
    tokio::join!(
        presses.answer(IdempotencyKey::derive("a"), open()),
        presses.answer(IdempotencyKey::derive("b"), open()),
    );
}
