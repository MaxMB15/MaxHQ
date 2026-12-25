// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use maxhq_protocol::attention::AttentionKind;
use maxhq_protocol::ids::{ProjectId, WorkspaceId};
use maxhq_protocol::model::{Activity, Project, Tool, Workspace, WorkspaceLocation};

use super::*;
use crate::push::tests::{agent_id, agent_titled, prompt};

const TITLE: &str = "Fix the login";

/// The protocol a client of this build speaks.
const NOW: u32 = maxhq_protocol::PROTOCOL_VERSION;

fn device() -> DeviceId {
    DeviceId::derive("devbox")
}

fn workspace(device: DeviceId) -> Change {
    Change::Upsert {
        value: Entity::Workspace(Workspace {
            id: WorkspaceId::derive("w"),
            project: Some(ProjectId::derive("p")),
            device,
            location: WorkspaceLocation::Folder {
                path: "~/code/example-app".into(),
            },
            managed: None,
            clone: None,
            main: None,
        }),
    }
}

fn project() -> Entity {
    Entity::Project(Project {
        id: ProjectId::derive("p"),
        name: "example-app".into(),
        repo: None,
        default_vendor: None,
        default_account: None,
        default_workspace: None,
        forge: None,
        web_url: None,
    })
}

fn agent(activity: Activity) -> Change {
    agent_titled(activity, TITLE)
}

fn raised(agent: AgentId, at: u64, kind: NoticeKind) -> Raised {
    Raised {
        agent: Some(agent),
        at: Timestamp(at),
        record: Record {
            kind,
            title: TITLE.into(),
            project: None,
            summary: None,
            restart: None,
            cli_update: None,
            disk: None,
            merge_wait: None,
        },
    }
}

/// A log started on a device whose agent was already waiting.
fn started() -> Log {
    let mut log = Log::new(device());
    let mut entities = vec![project()];
    for change in [workspace(device())].into_iter().chain(prompt(
        AttentionKind::Question,
        "Which branch?",
        Vec::new(),
    )) {
        let Change::Upsert { value } = change else {
            unreachable!()
        };
        entities.push(value);
    }
    assert!(
        log.reset(entities, true) == Heard::default(),
        "already waiting at start"
    );
    log
}

#[test]
fn the_log_keeps_each_alert_with_its_kind_and_wording() {
    let mut log = started();
    let kinds = |raised: Vec<Raised>| -> Vec<(NoticeKind, Option<String>)> {
        raised
            .into_iter()
            .map(|raised| (raised.record.kind, raised.record.summary))
            .collect()
    };

    let finished = log.observe(vec![agent(Activity::DoneUnread)]).raised;
    assert_eq!(finished.len(), 1);
    assert_eq!(finished[0].agent, Some(agent_id()));
    assert_eq!(finished[0].record.title, TITLE);
    assert_eq!(finished[0].record.project.as_deref(), Some("example-app"));
    assert_eq!(kinds(finished), vec![(NoticeKind::Finished, None)]);

    log.observe(vec![agent(Activity::Busy)]);
    let asked = log
        .observe(prompt(
            AttentionKind::Permission,
            "  Run cargo test?  ",
            Vec::new(),
        ))
        .raised;
    assert_eq!(
        kinds(asked),
        vec![(NoticeKind::Permission, Some("Run cargo test?".into()))]
    );

    log.observe(vec![agent(Activity::Busy)]);
    let failed = log
        .observe(prompt(AttentionKind::Error, "", Vec::new()))
        .raised;
    assert_eq!(kinds(failed), vec![(NoticeKind::Error, None)]);
}

#[test]
fn the_log_leaves_a_peers_agents_to_the_peer() {
    let mut log = started();
    log.observe(vec![workspace(DeviceId::derive("elsewhere"))]);
    log.observe(vec![agent(Activity::Busy)]);
    let heard = log.observe(vec![agent(Activity::DoneUnread)]);
    assert_eq!(heard, Heard::default());
}

#[test]
fn a_page_is_the_newest_first_and_the_log_keeps_the_newest_500() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.lock();
    for at in 0..u64::from(NOTICES_KEPT) + 5 {
        record(&conn, &raised(agent_id(), at, NoticeKind::Finished)).unwrap();
    }
    let first = page(&conn, device(), 20, NOW).unwrap();
    assert_eq!(first.total, NOTICES_KEPT);
    assert_eq!(first.unread, NOTICES_KEPT);
    assert_eq!(first.notices.len(), 20);
    assert_eq!(first.notices[0].at, Timestamp(504));
    assert_eq!(first.notices[19].at, Timestamp(485));
    assert!(first.notices.iter().all(|notice| notice.device == device()));

    let all = page(&conn, device(), 10_000, NOW).unwrap();
    assert_eq!(all.notices.len(), NOTICES_KEPT as usize);
    assert_eq!(
        all.notices.last().unwrap().at,
        Timestamp(5),
        "oldest dropped"
    );
}

#[test]
fn reading_marks_one_agents_notices_or_all_and_clear_empties_the_log() {
    let db = Db::open_in_memory().unwrap();
    let other = AgentId::derive("other");
    {
        let conn = db.lock();
        record(&conn, &raised(agent_id(), 1, NoticeKind::Question)).unwrap();
        record(&conn, &raised(other, 2, NoticeKind::Finished)).unwrap();
        record(&conn, &raised(agent_id(), 3, NoticeKind::Finished)).unwrap();
        read(&conn, Some(agent_id()), Timestamp(10)).unwrap();
        let after = page(&conn, device(), 20, NOW).unwrap();
        assert_eq!(after.unread, 1);
        let unread: Vec<Option<AgentId>> = after
            .notices
            .iter()
            .filter(|notice| notice.read_at.is_none())
            .map(|notice| notice.agent)
            .collect();
        assert_eq!(unread, vec![Some(other)]);
        read(&conn, None, Timestamp(11)).unwrap();
        let all = page(&conn, device(), 20, NOW).unwrap();
        assert_eq!(all.unread, 0);
        assert_eq!(all.notices[2].read_at, Some(Timestamp(10)), "kept its time");
    }
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let cleared = answer(db.clone(), device(), device(), NoticeCall::Clear, NOW).await;
        assert_eq!(cleared, ActionOutcome::Done);
        let listed = answer(
            db.clone(),
            device(),
            device(),
            NoticeCall::List { limit: 20 },
            NOW,
        )
        .await;
        assert_eq!(
            listed,
            ActionOutcome::Notices {
                page: NoticePage::default()
            }
        );
        let elsewhere = DeviceId::derive("elsewhere");
        let refused = answer(db, device(), elsewhere, NoticeCall::Clear, NOW).await;
        assert!(matches!(refused, ActionOutcome::Refused { .. }));
    });
}

#[test]
fn a_reset_notice_has_no_agent_and_an_older_client_never_sees_one() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.lock();
    record(&conn, &raised(agent_id(), 1, NoticeKind::Finished)).unwrap();
    record(&conn, &Raised::reset_expiring("Work".into(), Timestamp(2))).unwrap();

    let page_now = page(&conn, device(), 20, NOW).unwrap();
    assert_eq!((page_now.total, page_now.unread), (2, 2));
    let reset = &page_now.notices[0];
    assert_eq!(reset.agent, None);
    assert_eq!(reset.kind, NoticeKind::ResetExpiring);
    assert_eq!(reset.title, "Work");

    let older = page(&conn, device(), 20, RESET_NOTICE_SINCE - 1).unwrap();
    assert_eq!((older.total, older.unread), (1, 1));
    assert_eq!(older.notices.len(), 1);
    assert_eq!(older.notices[0].agent, Some(agent_id()));
}

#[test]
fn an_update_notice_keeps_its_message_and_an_older_client_never_sees_one() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.lock();
    record(&conn, &raised(agent_id(), 1, NoticeKind::Finished)).unwrap();
    let mut update = raised(agent_id(), 2, NoticeKind::Update);
    update.record.summary = Some("iOS passes".into());
    record(&conn, &update).unwrap();

    let page_now = page(&conn, device(), 20, NOW).unwrap();
    assert_eq!((page_now.total, page_now.unread), (2, 2));
    assert_eq!(page_now.notices[0].kind, NoticeKind::Update);
    assert_eq!(page_now.notices[0].summary.as_deref(), Some("iOS passes"));

    let older = page(&conn, device(), 20, STATUSES_SINCE - 1).unwrap();
    assert_eq!((older.total, older.unread), (1, 1));
    assert_eq!(older.notices[0].kind, NoticeKind::Finished);
}

#[test]
fn a_run_gate_notice_has_no_agent_and_an_older_client_never_sees_one() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.lock();
    record(&conn, &raised(agent_id(), 1, NoticeKind::Finished)).unwrap();
    let gate = Raised::run_gate(
        "app v0.1.12 waits for macos-signing".into(),
        "6 jobs · Release #58 · started by octo".into(),
        Timestamp(2),
    );
    record(&conn, &gate).unwrap();

    let page_now = page(&conn, device(), 20, NOW).unwrap();
    assert_eq!((page_now.total, page_now.unread), (2, 2));
    let notice = &page_now.notices[0];
    assert_eq!(notice.agent, None);
    assert_eq!(notice.kind, NoticeKind::RunGate);
    assert_eq!(notice.title, "app v0.1.12 waits for macos-signing");
    assert_eq!(
        notice.summary.as_deref(),
        Some("6 jobs · Release #58 · started by octo")
    );

    let older = page(&conn, device(), 20, RUN_GATES_SINCE - 1).unwrap();
    assert_eq!((older.total, older.unread), (1, 1));
    assert_eq!(older.notices[0].kind, NoticeKind::Finished);
}

#[test]
fn a_restart_notice_lists_its_agents_replaces_an_earlier_one_and_an_older_client_never_sees_one() {
    use maxhq_protocol::ids::BootId;

    let db = Db::open_in_memory().unwrap();
    let conn = db.lock();
    record(&conn, &raised(agent_id(), 1, NoticeKind::Finished)).unwrap();
    let report = |boot: &str, at: u64, stopped: Vec<AgentId>| DeviceRestart {
        boot_id: BootId(boot.into()),
        at: Timestamp(at),
        resumed: vec![agent_id()],
        stopped,
    };
    let first = report("b2", 2, Vec::new());
    record_restart(
        &conn,
        &Raised::restart(
            "studio-mac",
            "Restarted while an agent was busy. It carries on.".into(),
            first,
        ),
    )
    .unwrap();
    // Agents slow to come back make a later report for the same boot,
    // which takes the first one's place.
    let later = report("b2", 3, vec![AgentId::derive("slow")]);
    record_restart(
        &conn,
        &Raised::restart(
            "studio-mac",
            "Restarted while 2 agents were busy. 1 waits for you.".into(),
            later.clone(),
        ),
    )
    .unwrap();

    let now = page(&conn, device(), 20, NOW).unwrap();
    assert_eq!(now.total, 2);
    let notice = &now.notices[0];
    assert_eq!(notice.kind, NoticeKind::Restart);
    assert_eq!(notice.agent, None);
    assert_eq!(notice.title, "studio-mac");
    assert_eq!(notice.restart.as_ref(), Some(&later));
    assert_eq!(notice.at, Timestamp(3));
    assert_eq!(now.notices[1].restart, None);

    // A restart on another boot is a notice of its own.
    record_restart(
        &conn,
        &Raised::restart(
            "studio-mac",
            "Restarted while an agent was busy.".into(),
            report("b3", 4, Vec::new()),
        ),
    )
    .unwrap();
    assert_eq!(page(&conn, device(), 20, NOW).unwrap().total, 3);

    let older = page(&conn, device(), 20, RESTART_NOTICES_SINCE - 1).unwrap();
    assert_eq!(older.total, 1);
    assert_eq!(older.notices[0].kind, NoticeKind::Finished);
}

#[test]
fn an_update_of_a_cli_is_logged_and_older_clients_get_none() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.lock();
    record(&conn, &raised(agent_id(), 1, NoticeKind::Finished)).unwrap();
    let update = CliUpdateNotice {
        tool: Tool::Claude,
        version: "2.1.358".into(),
        new_models: vec!["Opus 5.6".into()],
        failed: None,
    };
    record(
        &conn,
        &Raised::cli_update(
            "Claude on studio-mac",
            "Updated to 2.1.358, with Opus 5.6.",
            update.clone(),
            Timestamp(2),
        ),
    )
    .unwrap();

    let now = page(&conn, device(), 20, NOW).unwrap();
    assert_eq!((now.total, now.unread), (2, 2));
    let notice = &now.notices[0];
    assert_eq!(notice.kind, NoticeKind::CliUpdate);
    assert_eq!(notice.agent, None);
    assert_eq!(notice.title, "Claude on studio-mac");
    assert_eq!(notice.cli_update.as_ref(), Some(&update));
    assert_eq!(now.notices[1].cli_update, None);

    let older = page(&conn, device(), 20, CLI_UPDATES_SINCE - 1).unwrap();
    assert_eq!((older.total, older.unread), (1, 1));
    assert_eq!(older.notices[0].kind, NoticeKind::Finished);
}
