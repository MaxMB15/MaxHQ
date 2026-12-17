// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Search across every conversation on the device: what agents MaxHQ runs
//! say, what a session in a terminal wrote, and what a restart, a delete
//! and a container do to it.

use maxhq_protocol::conversations::{ConversationSearch, Fit, Speaker};

use super::fork::{fork, two_turns};
use super::restarts::server;
use super::*;

impl Harness {
    pub(super) async fn search(&mut self, query: &str) -> ConversationSearch {
        let query = query.to_owned();
        let found = self
            .act(|key| ClientMessage::SearchConversations { key, query })
            .await;
        match found {
            ActionOutcome::Conversations { search } => search,
            other => panic!("a search answers with what it found, got {other:?}"),
        }
    }

    /// The messages a search finds, once none is left to read.
    async fn searched(&mut self, query: &str) -> Vec<(AgentId, String)> {
        let deadline = tokio::time::Instant::now() + WAIT;
        loop {
            let found = self.search(query).await;
            if found.unread == 0 {
                let hits = found.hits.into_iter();
                return hits.map(|hit| (hit.agent, hit.item.0)).collect();
            }
            assert!(tokio::time::Instant::now() < deadline, "still reading");
        }
    }

    /// Searches until it finds just `items`.
    async fn finds(&mut self, query: &str, items: &[(AgentId, &str)]) {
        let items: Vec<(AgentId, String)> = (items.iter())
            .map(|(agent, item)| (*agent, (*item).to_owned()))
            .collect();
        let deadline = tokio::time::Instant::now() + WAIT;
        loop {
            let found = self.searched(query).await;
            if found == items || tokio::time::Instant::now() > deadline {
                assert_eq!(found, items);
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

/// A message you sent.
fn sent(agent: AgentId, id: &str, text: &str) -> TimelineItem {
    let body = ItemBody::UserMessage {
        text: text.into(),
        attachments: Vec::new(),
        refs: Vec::new(),
        delivery: Delivery::Sent,
    };
    item(agent, id, ItemStatus::Completed, body)
}

fn said(agent: AgentId, id: &str, text: &str) -> TimelineItem {
    reply(agent, id, text, ItemStatus::Completed)
}

#[tokio::test]
async fn a_search_finds_what_was_said_and_not_what_a_tool_printed() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let say = Say {
        timeline: vec![
            upsert(agent, sent(agent, "u1", "Why does the **login** fail?")),
            upsert(
                agent,
                command(agent, "c1", "cargo test login", ItemStatus::Completed),
            ),
        ],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.finds("login", &[(agent, "u1")]).await;
    let found = h.search("LOGIN").await;
    let hit = &found.hits[0];
    assert_eq!((hit.by, hit.fit), (Speaker::User, Fit::Phrase));
    assert_eq!((hit.text.as_str(), hit.position), ("login", 13));
    let shown: String = hit.excerpt.iter().map(|span| span.text.as_str()).collect();
    assert_eq!(shown, "Why does the login fail?");
    assert_eq!((found.left_out, found.more), (0, false));

    // An answer counts as soon as it's done, and a message that went doesn't.
    let more = Say {
        timeline: vec![
            upsert(agent, said(agent, "r1", "The login cookie expired.")),
            (
                agent,
                TimelineEvent::Remove {
                    id: ItemId("u1".into()),
                },
            ),
        ],
        ..Say::default()
    };
    h.say(session, &more).await;
    h.finds("login", &[(agent, "r1")]).await;
}

#[tokio::test]
async fn a_search_reads_an_outside_session_again_once_it_changed() {
    let mut h = Harness::new();
    let agent = h.outside("outside-1", Activity::Idle);
    let first = sent(agent, "o1", "Rework the API");
    h.vendors.set_history("outside-1", vec![first.clone()]);
    h.finds("rework", &[(agent, "o1")]).await;
    let reads = h.vendors.reads().len();
    tokio::time::sleep(Duration::from_millis(40)).await;
    h.finds("rework", &[(agent, "o1")]).await;
    assert_eq!(h.vendors.reads().len(), reads, "it read an unchanged file");
    // Nothing keeps the timeline of a session nobody opened.
    let more = said(agent, "o2", "The rework is done");
    h.vendors.set_history("outside-1", vec![first, more]);
    tokio::time::sleep(Duration::from_millis(40)).await;
    h.finds("rework done", &[(agent, "o2")]).await;
}

#[tokio::test]
async fn a_search_answers_while_a_long_history_is_read_and_says_so() {
    let mut h = Harness::new();
    let agent = h.outside("outside-1", Activity::Idle);
    h.vendors
        .set_history("outside-1", vec![sent(agent, "o1", "Rework the API")]);
    h.vendors.hold_reads("outside-1");
    let found = h.search("rework").await;
    assert_eq!((found.hits.len(), found.unread), (0, 1));
    h.vendors.release_reads("outside-1");
    h.finds("rework", &[(agent, "o1")]).await;
}

#[tokio::test]
async fn a_restart_searches_the_histories_it_read_back() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let vendor_session = h.agent(agent).vendor_session_id.unwrap();
    let say = Say {
        timeline: vec![upsert(agent, said(agent, "live", "Only said live: login"))],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.finds("login", &[(agent, "live")]).await;
    h.vendors.set_history(
        &vendor_session,
        vec![said(agent, "kept", "The login works")],
    );
    h.restart().await;
    h.finds("login", &[(agent, "kept")]).await;
}

#[tokio::test]
async fn a_deleted_agent_isnt_found() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let say = Say {
        timeline: vec![upsert(agent, said(agent, "r1", "The login works"))],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.finds("login", &[(agent, "r1")]).await;
    let gone = h
        .act(|key| ClientMessage::DeleteAgent {
            key,
            agent,
            worktree: false,
        })
        .await;
    assert_eq!(gone, ActionOutcome::Done);
    h.finds("login", &[]).await;
}

#[tokio::test]
async fn a_fork_is_found_by_what_it_copied() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    h.finds("docs", &[(agent, "claude:u2")]).await;
    let new = started(h.act(fork(agent, "claude:u1")).await);
    let mut found = h.searched("rework").await;
    found.sort();
    let mut both = vec![
        (agent, "claude:u1".to_owned()),
        (new, "claude:u1".to_owned()),
    ];
    both.sort();
    assert_eq!(found, both);
    // It stops at the turn it was forked after.
    h.finds("docs", &[(agent, "claude:u2")]).await;
}

#[tokio::test]
async fn an_agent_in_a_container_is_searched_without_asking_its_guest() {
    let mut h = Harness::on(server());
    h.container(None);
    let (agent, session) = h.start_boxed_claude(None).await;
    let say = Say {
        timeline: vec![upsert(agent, said(agent, "r1", "The login works"))],
        ..Say::default()
    };
    h.say_in(session, &say).await;
    h.finds("login", &[(agent, "r1")]).await;
    assert_eq!(h.search("login").await.left_out, 0);
}

#[tokio::test]
async fn a_newer_search_stops_the_one_before() {
    let mut h = Harness::new();
    let agent = h.outside("outside-1", Activity::Idle);
    h.vendors
        .set_history("outside-1", vec![sent(agent, "o1", "Rework the API")]);
    h.vendors.hold_reads("outside-1");
    let keys = [IdempotencyKey::generate(), IdempotencyKey::generate()];
    for (key, query) in keys.into_iter().zip(["rework", ""]) {
        h.phone.send(ClientMessage::SearchConversations {
            key,
            query: query.into(),
        });
    }
    let empty = ActionOutcome::Conversations {
        search: ConversationSearch::default(),
    };
    assert_eq!(h.phone.result(keys[1]).await, empty);
    h.vendors.release_reads("outside-1");
    match h.phone.result(keys[0]).await {
        ActionOutcome::Conversations { search } => assert!(search.replaced),
        other => panic!("a search answers with what it found, got {other:?}"),
    }
}

#[tokio::test]
async fn a_search_takes_at_most_200_characters() {
    let mut h = Harness::new();
    let query = "x".repeat(201);
    let found = h
        .act(|key| ClientMessage::SearchConversations { key, query })
        .await;
    assert_eq!(reason(&found), "Find looks for at most 200 characters.");
}
