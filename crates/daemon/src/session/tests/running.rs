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
        tasks: Vec::new(),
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

#[tokio::test]
async fn a_finished_turn_carries_its_replys_first_line_and_the_clis_words_for_what_runs() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let say = Say {
        agents: vec![h.reported(agent, Activity::Busy)],
        timeline: vec![
            upsert(
                agent,
                reply(agent, "r0", "An older turn's reply.", ItemStatus::Completed),
            ),
            upsert(
                agent,
                item(
                    agent,
                    "u1",
                    ItemStatus::Completed,
                    ItemBody::UserMessage {
                        text: "Start the site".into(),
                        attachments: Vec::new(),
                        refs: Vec::new(),
                        delivery: Delivery::Sent,
                    },
                ),
            ),
            upsert(agent, reply(agent, "r1", "Looking.", ItemStatus::Completed)),
            upsert(
                agent,
                reply(
                    agent,
                    "r2",
                    "## Done\n\n**The site is up** on the usual port. Next I'd add tests.",
                    ItemStatus::Completed,
                ),
            ),
        ],
        ..Say::default()
    };
    h.say(session, &say).await;
    eventually("the turn", || h.activity(agent) == Activity::Busy).await;
    assert_eq!(h.agent(agent).ended_with, None, "none while a turn runs");

    // The driver names what it left running, and the poll finds it.
    let mut left = h.reported(agent, Activity::Idle);
    left.running = Some(AgentRunning {
        tasks: vec!["Dev server".into()],
        ..AgentRunning::default()
    });
    h.say(
        session,
        &Say {
            agents: vec![left],
            ..Say::default()
        },
    )
    .await;
    h.fakes.ports.set_jobs(
        [(session, jobs(1, &["sh -c pnpm dev"], &[5173]))]
            .into_iter()
            .collect(),
    );
    eventually("the line and the jobs", || {
        let shown = h.agent(agent);
        shown.ended_with.as_deref() == Some("The site is up on the usual port.")
            && shown.running.as_ref().is_some_and(|running| {
                running.count == 1 && running.ports == [5173] && running.tasks == ["Dev server"]
            })
    })
    .await;
}
