// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files in a request to the dispatcher: it gets them itself, and a
//! marker it copies hands that agent a copy of its own, whether it starts
//! the agent, messages one, or moves the request to another chat.

use maxhq_protocol::dispatch::{PlanOutcome, PlanStep};
use serde_json::{json, Value};

use super::*;

impl Harness {
    /// Asks the dispatcher `text`, whose marks stand for `files` in order.
    /// Gives its agent and holder once the request reached the CLI.
    async fn dispatch_files(
        &mut self,
        text: &str,
        files: &[&AttachmentRef],
    ) -> (AgentId, SessionId) {
        let account = self.claude;
        let asked = text.to_owned();
        let attachments: Vec<AttachmentId> = files.iter().map(|file| file.id).collect();
        let refs = attachments
            .iter()
            .map(|id| InlineRef::Attachment { id: *id })
            .collect();
        let agent = started(
            self.act(|key| ClientMessage::AskDispatcher {
                key,
                text: asked,
                account,
                new: false,
                refs,
                attachments,
            })
            .await,
        );
        let session = self.holders.last();
        eventually("the request", || {
            self.sent(session).iter().any(|sent| sent == text)
        })
        .await;
        (agent, session)
    }

    /// Whether `path` is `file`'s copy in `agent`'s own folder, and not the
    /// file itself.
    fn is_copy(&self, path: &Path, file: &AttachmentRef, agent: AgentId) -> bool {
        let folder = self.dir.path().join("attachments").join(agent.to_string());
        path.starts_with(folder)
            && path.file_name().and_then(|name| name.to_str()) == Some(file.name.as_str())
            && !path.to_string_lossy().contains(&file.id.to_string())
    }
}

/// A start of a Claude agent in `folder` for `task`, as the user asked.
fn start(folder: &Path, task: &str) -> Value {
    json!({"request_id": "r1", "vendor": "claude", "asked": true, "task": task,
           "folder": folder.display().to_string()})
}

#[tokio::test]
async fn an_agent_the_dispatcher_starts_gets_a_copy_of_each_file_it_names() {
    let mut h = Harness::with_dispatcher().await;
    let shot = h.stage_bytes("shot.png", b"png!").await;
    let log = h.stage_bytes("build.log", b"error: no such file").await;
    let (dispatcher, session) = h
        .dispatch_files("Fix what \u{FFFC} shows, not \u{FFFC}", &[&shot, &log])
        .await;
    // It gets both itself.
    let own = h.attached(session);
    assert_eq!(own.len(), 2);
    assert_eq!(fs::read(&own[0]).unwrap(), b"png!");

    let task = "Fix what [Image 1: shot.png] shows";
    let folder = h.folder.clone();
    let answer = h
        .call(
            session,
            dispatcher,
            "a1",
            "start_agent",
            start(&folder, task),
        )
        .await
        .expect("started");
    assert!(answer.starts_with("Started agent "), "{answer}");
    let holder = h.holders.last();
    eventually("the first message", || !h.sent(holder).is_empty()).await;
    assert_eq!(h.sent(holder), ["Fix what \u{FFFC} shows"]);
    let agent = h
        .agents_now()
        .into_iter()
        .find(|agent| *agent != dispatcher)
        .expect("the new agent");
    let [copy] = &h.attached(holder)[..] else {
        panic!("not one file: {:?}", h.attached(holder));
    };
    assert!(h.is_copy(copy, &shot, agent), "{copy:?}");
    assert_eq!(fs::read(copy).unwrap(), b"png!");
    assert!(own[0].exists(), "the dispatcher keeps its own");

    // Its card names the file that went along.
    let (_, items, _) = reset(h.open(dispatcher, None, 50).await);
    let step = items.into_iter().find_map(|item| match item.body {
        ItemBody::DispatcherStep { step, .. } => Some(*step),
        _ => None,
    });
    let Some(PlanStep::StartAgent { files, .. }) = step else {
        panic!("no card for the start: {step:?}");
    };
    assert_eq!(files.len(), 1);
    assert_eq!((files[0].id, files[0].name.as_str()), (shot.id, "shot.png"));
}

#[tokio::test]
async fn a_plan_shows_the_files_a_message_carries_and_sends_them_once_confirmed() {
    let mut h = Harness::with_dispatcher().await;
    let (worker, holder) = h.start_claude(None).await;
    let shot = h.stage_bytes("shot.png", b"png!").await;
    let (dispatcher, session) = h.dispatch_files("Show it \u{FFFC}", &[&shot]).await;
    let text = "The user sent [Image 1: shot.png]";
    let plan = json!({"items": [{"type": "send_message", "reason": "Shows it",
        "agent": worker.to_string(), "text": text}]});
    h.call(session, dispatcher, "p1", "submit_plan", plan)
        .await
        .expect("the plan is shown");
    let plan = h.dispatcher().plan.expect("the plan");
    let PlanStep::SendMessage {
        text: shown,
        files,
        input: Some(input),
        ..
    } = &plan.items[0].step
    else {
        panic!("a message with a file: {:?}", plan.items[0].step);
    };
    // An app from before files shows the marker as text.
    assert_eq!(shown, text);
    assert_eq!(files[0].name, "shot.png");
    assert_eq!(input.attachments, vec![shot.id]);

    let outcome = h
        .act(|key| ClientMessage::ConfirmPlan { key, plan: plan.id })
        .await;
    assert_eq!(
        outcome,
        ActionOutcome::PlanRan {
            results: vec![PlanOutcome::Sent { agent: worker }]
        }
    );
    eventually("the message", || {
        h.sent(holder)
            .iter()
            .any(|sent| sent.ends_with("The user sent \u{FFFC}"))
    })
    .await;
    let [copy] = &h.attached(holder)[..] else {
        panic!("not one file: {:?}", h.attached(holder));
    };
    assert!(h.is_copy(copy, &shot, worker), "{copy:?}");
}

#[tokio::test]
async fn a_request_moves_to_another_chat_with_its_files() {
    let mut h = Harness::with_dispatcher().await;
    let shot = h.stage_bytes("shot.png", b"png!").await;
    let (first, session) = h.dispatch_files("Why \u{FFFC}?", &[&shot]).await;
    h.call(
        session,
        first,
        "w1",
        "switch_chat",
        json!({"new": true, "title": "Login page"}),
    )
    .await
    .expect("moved");
    let second = h.dispatcher().agent.expect("a chat now");
    assert_ne!(second, first);
    let holder = h.holders.last();
    eventually("the request", || !h.sent(holder).is_empty()).await;
    let [copy] = &h.attached(holder)[..] else {
        panic!("not one file: {:?}", h.attached(holder));
    };
    assert!(h.is_copy(copy, &shot, second), "{copy:?}");

    // It hands the file on from there, once the first chat is gone too.
    let outcome = h
        .act(|key| ClientMessage::DeleteAgent {
            key,
            agent: first,
            worktree: false,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    let folder = h.folder.clone();
    let task = start(&folder, "Look at [Image 1]");
    h.call(holder, second, "a1", "start_agent", task)
        .await
        .expect("started");
    let started = h.holders.last();
    eventually("the first message", || !h.sent(started).is_empty()).await;
    assert_eq!(h.attached(started).len(), 1);
}

#[tokio::test]
async fn the_dispatcher_still_hands_a_file_on_after_a_restart() {
    let mut h = Harness::with_dispatcher().await;
    let shot = h.stage_bytes("shot.png", b"png!").await;
    let (dispatcher, _) = h.dispatch_files("Keep \u{FFFC}", &[&shot]).await;
    h.restart().await;
    let key = EntityKey::Dispatcher(h.host.id);
    eventually("the chat comes back", || {
        matches!(h.hub.get(&key), Some(Entity::Dispatcher(now)) if now.agent == Some(dispatcher))
    })
    .await;
    let account = h.claude;
    let outcome = h
        .act(|key| ClientMessage::AskDispatcher {
            key,
            text: "Now start one".into(),
            account,
            new: false,
            refs: Vec::new(),
            attachments: Vec::new(),
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    let mut resumed = None;
    eventually("the second request", || {
        resumed = h.stored(dispatcher).session;
        resumed.is_some_and(|session| {
            h.holders.sessions().contains(&session)
                && h.sent(session).iter().any(|sent| sent == "Now start one")
        })
    })
    .await;
    let folder = h.folder.clone();
    let task = start(&folder, "Look at [Image 1: shot.png]");
    h.call(resumed.unwrap(), dispatcher, "a1", "start_agent", task)
        .await
        .expect("started");
    let started = h.holders.last();
    eventually("the first message", || !h.sent(started).is_empty()).await;
    assert_eq!(h.attached(started).len(), 1);
}

#[tokio::test]
async fn a_file_with_nowhere_to_go_is_refused_with_why() {
    let mut h = Harness::with_dispatcher().await;
    let shot = h.stage_bytes("shot.png", b"png!").await;
    let (dispatcher, session) = h.dispatch_files("Check \u{FFFC} daily", &[&shot]).await;
    // Each run of a task sends only its prompt.
    let task = json!({"request_id": "t1", "asked": true, "name": "Daily",
        "prompt": "Check [Image 1: shot.png]",
        "schedule": {"type": "interval", "everyMs": 86_400_000},
        "target": {"type": "new_agent", "vendor": "claude",
                   "folder": h.folder.display().to_string()}});
    let refused = h
        .call(session, dispatcher, "t1", "schedule_task", task)
        .await
        .expect_err("refused");
    assert!(
        refused.starts_with("A scheduled task's prompt can't carry a file"),
        "{refused}"
    );

    // A file that went before it could be sent keeps the conversation.
    let account = h.claude;
    let gone = AttachmentId::generate();
    let outcome = h
        .act(|key| ClientMessage::AskDispatcher {
            key,
            text: "And \u{FFFC}".into(),
            account,
            new: true,
            refs: vec![InlineRef::Attachment { id: gone }],
            attachments: vec![gone],
        })
        .await;
    assert_eq!(reason(&outcome), super::super::attach::GONE);
    assert_eq!(h.dispatcher().agent, Some(dispatcher));
}
