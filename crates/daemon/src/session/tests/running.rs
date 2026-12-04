// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a lead started that still runs, from the port poll, beside what
//! its driver says it waits on.

use maxhq_protocol::processes::{AgentRunning, AgentWait};

use super::*;

fn jobs(count: u32, names: &[&str], ports: &[u16]) -> AgentRunning {
    AgentRunning {
        count,
        names: names.iter().map(|name| (*name).to_owned()).collect(),
        waiting: None,
        ports: ports.to_vec(),
    }
}

#[tokio::test]
async fn an_agent_shows_its_holders_jobs_beside_what_it_waits_on() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        ..Say::default()
    };
    h.say(session, &say).await;
    assert_eq!(h.agent(agent).running, None);

    let two = jobs(2, &["pnpm dev", "cargo watch"], &[5173]);
    h.fakes
        .ports
        .set_jobs([(session, two.clone())].into_iter().collect());
    eventually("the jobs to show", || {
        h.agent(agent).running.as_ref() == Some(&two)
    })
    .await;

    // What the driver says it waits on shows in its activity, and the
    // jobs stay as the poll found them.
    let wait = Activity::Waiting {
        on: AgentWait::Task {
            name: "pnpm test".into(),
        },
    };
    h.moves(session, agent, wait.clone()).await;
    assert_eq!(h.agent(agent).running.as_ref(), Some(&two));

    // Jobs that end leave the wait.
    h.fakes.ports.set_jobs(crate::ports::Jobs::new());
    eventually("the jobs to go", || h.agent(agent).running.is_none()).await;
    assert_eq!(h.activity(agent), wait);
}
