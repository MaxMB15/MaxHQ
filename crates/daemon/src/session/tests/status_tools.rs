// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The status tools the session manager answers: an update marks its
//! agent, and a wait on a background command goes to the driver that sees
//! it.

use maxhq_core::tools::status;
use serde_json::json;

use super::*;

/// The message of the update that shows on `agent`, if any.
fn update(h: &Harness, agent: AgentId) -> Option<String> {
    h.agent(agent).update.map(|update| update.message)
}

#[tokio::test]
async fn an_update_marks_its_agent_and_brings_its_files() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    assert_eq!(update(&h, lead), None);
    let post = |key: &str, arguments: serde_json::Value| Say {
        tools: vec![(key.into(), lead, "post_update".into(), arguments)],
        ..Say::default()
    };

    h.say(session, &post("u1", json!({"message": "iOS passes"})))
        .await;
    h.logged("tool u1 posted iOS passes with 0 files").await;
    assert_eq!(update(&h, lead).as_deref(), Some("iOS passes"));

    // A newer one takes its place, with the files it names.
    let arguments = json!({"message": "Android passes", "paths": ["out/android.png"]});
    h.say(session, &post("u2", arguments)).await;
    h.logged("tool u2 posted Android passes with 1 files").await;
    assert_eq!(update(&h, lead).as_deref(), Some("Android passes"));
}

#[tokio::test]
async fn a_wait_on_goes_to_a_driver_that_sees_the_command() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    assert_eq!(
        h.call(session, lead, "w1", "wait_on", json!({"id": "b1"}))
            .await,
        Err(status::NO_BACKGROUND.to_owned())
    );
}
