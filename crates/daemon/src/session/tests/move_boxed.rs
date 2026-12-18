// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Work that goes along into and out of containers: the devices' own
//! managers, with guests that take it along for real in a folder of the
//! test's. A guest is inside the wall, so the second half of these is what
//! one gets for a lie.

use std::sync::Arc;

use maxhq_protocol::agents::MoveTo;
use maxhq_protocol::guest::WorkAnswer;
use maxhq_protocol::work::{
    EnvFile, MoveWork, WorkLanding, WorkLook, WorkPlace, WorkStays, WorkWarning,
};
use serde_json::json;

use super::away_moves::{meet, question_of};
use super::move_work::{files, third, two_cloned};
use super::own_moves::{ask_of, book};
use super::restarts::workspace;
use super::*;
use crate::changes::tests::{git_in, real};
use crate::session::fake::Fault;
use crate::session::move_tool::APPROVE;
use crate::work::boxed::Inside;

/// A container on a device, with its work folder in the test's own.
struct Container {
    temp: TempDir,
}

impl Container {
    fn work(&self) -> PathBuf {
        real(&self.temp).join("work")
    }

    /// The worktree by this name.
    fn tree(&self, name: &str) -> PathBuf {
        self.work().join(".worktrees").join(name)
    }

    fn trees(&self) -> Vec<String> {
        let trees = fs::read_dir(self.work().join(".worktrees")).into_iter();
        let names = trees.flatten().flatten().map(|tree| tree.file_name());
        let mut names: Vec<String> = names.map(|n| n.to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    fn git(&self, args: &[&str]) -> String {
        git_in(&self.work().join("repo"), args)
    }

    /// Nothing is left of work that was to come here.
    async fn nothing_left(&self) {
        eventually("the worktree to go", || self.trees().is_empty()).await;
        let packed = real(&self.temp).join("moving/packed");
        eventually("the packed files to go", || {
            fs::read_dir(&packed).into_iter().flatten().count() == 0
        })
        .await;
        let branches = || self.git(&["branch", "--format=%(refname:short)"]);
        eventually("the branch to go", || branches() == "main").await;
    }
}

impl Harness {
    /// Gives this device a container that cloned the bare repository at
    /// `remote`.
    async fn with_container(&mut self, remote: &Path) -> Container {
        let temp = TempDir::new();
        let container = Container { temp };
        let work = container.work();
        fs::create_dir(&work).unwrap();
        let url = format!("file://{}", remote.to_str().unwrap().replace('\\', "/"));
        git_in(&work, &["clone", "-q", &url, "repo"]);
        let dir = real(&container.temp).join("moving");
        let inside = Arc::new(Inside::open(&dir, work.clone()).await.unwrap());
        self.container(None);
        self.fakes.places.works_in(workspace(), work, inside);
        container
    }

    /// An agent in this device's container in the middle of a turn, with a
    /// commit that isn't pushed and a change that isn't committed in its
    /// worktree there, which comes with it.
    async fn boxed_at_work(&mut self, container: &Container) -> (AgentId, SessionId, PathBuf) {
        let (agent, session) = self.start_boxed_claude(Some("Build it")).await;
        let say = Say {
            agents: vec![self.boxed_now(agent, Activity::Busy)],
            timeline: vec![upsert(
                agent,
                reply(agent, "a1", "Built half of it", ItemStatus::Completed),
            )],
            ..Say::default()
        };
        self.say_in(session, &say).await;
        let tree = container.tree(&container.trees()[0]);
        fs::write(tree.join("a.txt"), "two\n").unwrap();
        git_in(&tree, &["commit", "-q", "-a", "-m", "its own"]);
        fs::write(tree.join("new.txt"), "new\n").unwrap();
        (agent, session, tree)
    }

    fn boxed_now(&self, agent: AgentId, activity: Activity) -> Agent {
        Agent {
            workspace: workspace(),
            ..self.reported(agent, activity)
        }
    }

    /// Where an agent that moves into this device's container goes.
    fn move_in(&self) -> MoveTo {
        MoveTo {
            place: AgentPlace::Workspace {
                workspace: workspace(),
            },
            ..self.move_here()
        }
    }

    /// The CLI of the agent that came into the container.
    async fn started_inside(&self) -> SessionId {
        let guest = self.guest();
        eventually("its CLI in the container", || !guest.sessions().is_empty()).await;
        guest.last()
    }

    /// What was sent to a CLI in the container, once something was.
    async fn heard_inside(&self, session: SessionId) -> String {
        let guest = self.guest();
        eventually("its first message", || !guest.writes(session).is_empty()).await;
        format!("{:?}", guest.writes(session))
    }
}

/// The branch of a worktree.
fn branch_of(tree: &Path) -> String {
    git_in(tree, &["branch", "--show-current"])
}

/// The Mac, which runs the moves, and a server with a container, both with
/// a checkout of one project. The remote goes with the last.
async fn mac_and_server() -> (Harness, Harness, Container, TempDir) {
    let (mac, mut server, remote) = two_cloned().await;
    let container = server.with_container(&remote.path().join("app.git")).await;
    (mac, server, container, remote)
}

#[tokio::test]
async fn work_comes_out_of_a_container_when_you_move_its_agent_by_hand() {
    let (mut mac, mut server, container, _remote) = mac_and_server().await;
    // What a new worktree on the Mac gets, and this one doesn't.
    fs::write(mac.folder.join(".git/info/exclude"), ".env*\n").unwrap();
    fs::write(mac.folder.join(".env"), "KEY=mac\n").unwrap();
    let (old, _, tree) = server.boxed_at_work(&container).await;
    let branch = branch_of(&tree);
    // A branch by that name on the Mac never moves for it.
    git_in(&mac.folder, &["branch", &branch]);
    let before = files(&tree);
    let (from, to) = (server.host.id, mac.move_here());
    let work = mac.look_at(old, from, to.clone()).await;
    let work = work.expect("there's work");
    assert_eq!((work.commits, work.files), (1, 1));
    assert_eq!(work.warnings, [WorkWarning::LeavesContainer]);
    assert_eq!(work.env_there, [".env"]);
    let place = work.lands.clone().expect("it lands");
    assert_eq!(place.branch, format!("{branch}-2"));

    let new = started(mac.move_with(old, from, to, true, Some(work)).await);
    let landed = PathBuf::from(&place.path);
    let mut came = files(&landed);
    assert_eq!(came, before, "with no keys of the Mac's beside it");
    came.remove("new.txt");
    assert_eq!(came["a.txt"], "two\n");
    assert_eq!(files(&tree), before, "the old one is as it was");
    assert_eq!(branch_of(&tree), branch);
    let worktree = mac.agent(new).worktree.expect("it has a worktree");
    assert_eq!(worktree.path, place.path);
    let record = mac.db.worktree(&landed).expect("a record");
    assert!(record.came.expect("it came").unproven);
    assert!(server.agent(old).moved.is_some());
    assert_eq!(mac.send(new, "Go on").await, ActionOutcome::Done);
    let cli = mac.started_cli().await;
    eventually("the first message", || !mac.sent(cli).is_empty()).await;
    let heard = &mac.sent(cli)[0];
    assert!(heard.contains("came along, staged as they were"), "{heard}");
    assert!(
        heard.contains("such as .env, weren't copied in beside them"),
        "{heard}"
    );
}

#[tokio::test]
async fn work_goes_into_a_container_where_its_agent_starts_in_it() {
    let (mut mac, mut server, container, _remote) = mac_and_server().await;
    mac.works_on_a_branch();
    let before = files(&mac.folder);
    let (old, _) = mac.working().await;
    let (from, to) = (mac.host.id, server.move_in());
    let work = mac.look_at(old, from, to.clone()).await;
    let work = work.expect("there's work");
    assert!(work.warnings.is_empty() && work.programs.is_empty());
    let place = work.lands.clone().expect("it lands");
    assert_eq!(place.path, "/home/agent/work/.worktrees/fix");
    let new = started(mac.move_with(old, from, to, true, Some(work)).await);
    assert_eq!(container.trees(), ["fix"], "one worktree, and no other");
    let tree = container.tree("fix");
    assert_eq!(files(&tree), before);
    assert_eq!(branch_of(&tree), "fix");
    assert_eq!(files(&mac.folder), before);

    let shown = server.agent(new);
    assert_eq!(shown.branch.as_deref(), Some("fix"));
    assert!(shown.moved.expect("it moved here").work);
    assert_eq!(server.send(new, "Go on").await, ActionOutcome::Done);
    let cli = server.started_inside().await;
    let launch = server.guest().launch(cli);
    assert_eq!(launch.cwd, PathBuf::from(&place.path));
    let heard = server.heard_inside(cli).await;
    assert!(heard.contains("came along, staged as they were"), "{heard}");
}

#[tokio::test]
async fn work_goes_from_one_container_to_another_on_two_devices() {
    let (mut mac, mut server, container, remote) = mac_and_server().await;
    let mut cloud = third(&mac, &remote, "cloud").await;
    let there = cloud.with_container(&remote.path().join("app.git")).await;
    let (old, _, tree) = server.boxed_at_work(&container).await;
    let before = files(&tree);
    let (from, to) = (server.host.id, cloud.move_in());
    let work = mac.look_at(old, from, to.clone()).await;
    let work = work.expect("there's work");
    assert!(work.warnings.is_empty(), "it stays inside the walls");
    let branch = work.lands.clone().unwrap().branch;
    // Both links drop in the middle, and come back.
    for step in ["pack", "read"] {
        server.fakes.places.loses(step);
    }
    for step in ["expect", "write", "land", "claim"] {
        cloud.fakes.places.loses(step);
    }
    let new = started(mac.move_with(old, from, to, true, Some(work)).await);
    assert_eq!(there.trees().len(), 1);
    let landed = there.tree(&there.trees()[0]);
    assert_eq!(files(&landed), before);
    assert_eq!(branch_of(&landed), branch);
    assert_eq!(files(&tree), before);
    assert_eq!(cloud.agent(new).branch, Some(branch));
    assert!(mac.trees().is_empty(), "nothing of it stays on the Mac");
    assert_eq!(cloud.guest().sessions().len(), 1);
}

#[tokio::test]
async fn an_agent_in_a_container_that_asks_shows_both_walls_and_the_work() {
    let (mut mac, mut devbox, remote) = two_cloned().await;
    let container = mac.with_container(&remote.path().join("app.git")).await;
    let (old, session, tree) = mac.boxed_at_work(&container).await;
    let arguments = json!({
        "request_id": "m1",
        "to_device": "devbox",
        "folder": devbox.folder.display().to_string(),
    });
    let say = Say {
        tools: vec![("m1".into(), old, "move_agent".into(), arguments)],
        ..Say::default()
    };
    mac.say_in(session, &say).await;
    let card = mac.move_card().await;
    let question = mac.move_question(old).await;
    let ask = ask_of(&question);
    assert!(ask.leaves.is_some());
    assert_eq!(ask.always, None, "no yes for good across a wall");
    let work = ask.work.expect("it says what becomes of it");
    assert_eq!(work.warnings, [WorkWarning::LeavesContainer]);
    let risk = &question.consent.as_ref().unwrap().risk;
    for words in [
        "This move crosses a container's wall.",
        "An agent in a container made these files, and outside it nothing holds back",
        "starts without the hooks, MCP servers and settings in them",
    ] {
        assert!(risk.contains(words), "{words}: {risk}");
    }
    mac.answer_move(card.id, APPROVE).await;
    let done = Say {
        agents: vec![mac.boxed_now(old, Activity::Idle)],
        ..Say::default()
    };
    mac.say_in(session, &done).await;
    let new = mac.became(old).await;
    let landed = PathBuf::from(devbox.agent(new).worktree.unwrap().path);
    assert_eq!(files(&landed), files(&tree));
    assert_eq!(devbox.trees(), [landed]);
    let _ = &mut devbox;
}

#[tokio::test]
async fn an_agent_in_a_container_elsewhere_asks_with_its_work_on_the_card() {
    let (mut mac, mut server, container, _remote) = mac_and_server().await;
    server.fakes.peers.set_home(mac.host.id);
    book(&server, &[(&mac, "mac")]);
    meet(&mac, &server);
    let (old, session, tree) = server.boxed_at_work(&container).await;
    let folder = mac.folder.display().to_string();
    let arguments = json!({"request_id": "m1", "to_device": "mac", "folder": folder});
    let say = Say {
        tools: vec![("m1".into(), old, "move_agent".into(), arguments)],
        ..Say::default()
    };
    server.say_in(session, &say).await;
    let card = mac.move_card().await;
    let question = question_of(&card);
    let ask = ask_of(&question);
    assert!(ask.unproven && ask.leaves.is_some());
    let work = ask.work.expect("it says what becomes of it");
    assert_eq!((work.commits, work.files), (1, 1));
    let risk = &question.consent.as_ref().unwrap().risk;
    for words in [
        "are devbox's word too",
        "An agent in a container made these",
    ] {
        assert!(risk.contains(words), "{words}: {risk}");
    }
    mac.answer_move(card.id, APPROVE).await;
    let done = Say {
        agents: vec![server.boxed_now(old, Activity::Idle)],
        ..Say::default()
    };
    server.say_in(session, &done).await;
    mac.came().await;
    assert_eq!(files(&mac.trees()[0]), files(&tree));
    eventually("the old one to settle", || {
        server.agent(old).moved.is_some()
    })
    .await;
}

#[tokio::test]
async fn an_agent_elsewhere_that_asks_into_a_container_starts_apart_there() {
    // What you trusted of the project in a container doesn't count for work
    // that's only another device's word.
    let (mut mac, mut devbox, remote) = two_cloned().await;
    let container = mac.with_container(&remote.path().join("app.git")).await;
    devbox.works_on_a_branch();
    devbox.fakes.peers.set_home(mac.host.id);
    book(&devbox, &[(&mac, "mac")]);
    meet(&mac, &devbox);
    let scan = maxhq_protocol::guest::FolderScan {
        key: "/home/agent/work/repo".into(),
        files: vec![maxhq_protocol::guest::ScannedFile {
            name: ".claude/settings.json".into(),
            digest: "abc".into(),
        }],
        shown: Vec::new(),
        failed: false,
    };
    let print = crate::folder_trust::fingerprint(&scan.files);
    let you = ClientId::derive("you");
    let key = format!("guest:{}:{}", workspace(), scan.key);
    mac.db
        .trust_folder(&key, &print, Timestamp(1), you, &scan.files)
        .unwrap();
    mac.fakes.places.scan(workspace(), Ok(scan));

    // One you start there has what you trusted.
    let (_, trusted) = mac.start_boxed_claude(None).await;
    assert!(!super::folders::has_flags(&mac.guest(), trusted));
    let own = container.trees();
    let (old, session) = devbox.working().await;
    let arguments = json!({
        "request_id": "m1",
        "to_device": "mac",
        "workspace": workspace(),
    });
    let say = Say {
        tools: vec![("m1".into(), old, "move_agent".into(), arguments)],
        ..Say::default()
    };
    devbox.say(session, &say).await;
    let card = mac.move_card().await;
    let work = ask_of(&question_of(&card)).work.expect("there's work");
    assert!(work.lands.is_some(), "{:?}", work.stays);
    mac.answer_move(card.id, APPROVE).await;
    devbox.now_is(session, old, Activity::Idle).await;
    let new = mac.came().await;
    assert_eq!(container.trees().len(), own.len() + 1);
    assert!(mac.stored(new).apart);
    let guest = mac.guest();
    eventually("its CLI", || guest.last() != trusted).await;
    assert!(super::folders::has_flags(&guest, guest.last()));
}

#[tokio::test]
async fn a_container_that_doesnt_answer_keeps_the_work_and_the_card_says_so() {
    let (mut mac, mut server, container, _remote) = mac_and_server().await;
    let (old, _, _) = server.boxed_at_work(&container).await;
    server.fakes.places.down(workspace(), "stopped");
    let (from, to) = (server.host.id, mac.move_here());
    let work = mac.look_at(old, from, to).await.expect("it says so");
    assert_eq!(work.stays, Some(WorkStays::Unreachable));
}

#[tokio::test]
async fn a_start_that_fails_in_the_container_takes_the_work_there_away_again() {
    let (mut mac, server, container, _remote) = mac_and_server().await;
    mac.works_on_a_branch();
    let before = files(&mac.folder);
    let (old, _) = mac.working().await;
    let (from, to) = (mac.host.id, server.move_in());
    let work = mac.look_at(old, from, to.clone()).await;
    server.guest().fail_spawns(1);
    let outcome = mac.move_with(old, from, to, true, work).await;
    assert!(
        reason(&outcome).contains("the new one didn't start"),
        "{outcome:?}"
    );
    container.nothing_left().await;
    assert_eq!(mac.agent(old).moved, None);
    assert_eq!(files(&mac.folder), before);
}

#[tokio::test]
async fn a_server_that_restarts_halfway_starts_the_work_over() {
    let (mut mac, mut server, container, _remote) = mac_and_server().await;
    mac.works_on_a_branch();
    let (old, _) = mac.working().await;
    let (from, to) = (mac.host.id, server.move_in());
    let work = mac.look_at(old, from, to.clone()).await;
    // Its guest's link is bad enough that the first part takes a while.
    for _ in 0..60 {
        server.fakes.places.loses("write");
    }
    let key = IdempotencyKey::generate();
    mac.phone.send(ClientMessage::MoveAgent {
        key,
        agent: old,
        from,
        to,
        stop: true,
        work: work.map(Box::new),
        make: None,
    });
    eventually("the first part", || {
        server.fakes.places.steps().contains(&"write")
    })
    .await;
    // It forgets which container the work was for.
    mac.fakes.peers.set_down(true);
    server.restart().await;
    mac.fakes.peers.answer_with(&server.sessions, mac.host.id);
    mac.fakes.peers.set_down(false);
    started(mac.phone.result(key).await);
    assert_eq!(container.trees(), ["fix"]);
    let packs = server.fakes.places.steps();
    assert!(packs.iter().filter(|step| **step == "expect").count() > 1);
}

#[tokio::test]
async fn a_server_that_restarts_once_the_work_landed_still_gets_its_agent() {
    let (mut mac, mut server, container, _remote) = mac_and_server().await;
    mac.works_on_a_branch();
    let (old, _) = mac.working().await;
    let (from, to) = (mac.host.id, server.move_in());
    let work = mac.look_at(old, from, to.clone()).await;
    for _ in 0..40 {
        mac.fakes.peers.fails("arrive", Fault::Lost);
    }
    let key = IdempotencyKey::generate();
    mac.phone.send(ClientMessage::MoveAgent {
        key,
        agent: old,
        from,
        to,
        stop: true,
        work: work.map(Box::new),
        make: None,
    });
    eventually("the work to land", || container.trees() == ["fix"]).await;
    eventually("the landing to be heard", || {
        mac.fakes.peers.steps().contains(&"land_work")
    })
    .await;
    mac.fakes.peers.set_down(true);
    server.restart().await;
    mac.fakes.peers.answer_with(&server.sessions, mac.host.id);
    mac.fakes.peers.set_down(false);
    let new = started(mac.phone.result(key).await);
    assert!(
        server.stored(new).apart,
        "nobody knows whose files they are"
    );
    assert_eq!(container.trees(), ["fix"]);
    assert_eq!(files(&container.tree("fix")), files(&mac.folder));
}

// The lies.

#[tokio::test]
async fn what_a_guest_says_of_a_folder_is_held_to_what_it_can_find() {
    let (mut mac, mut server, container, _remote) = mac_and_server().await;
    let (old, _, tree) = server.boxed_at_work(&container).await;
    let head = git_in(&tree, &["rev-parse", "HEAD~1"]);
    let long = "x".repeat(5_000);
    let look = WorkLook {
        work: MoveWork {
            commits: 1,
            bytes: 10,
            ignored: 1,
            ignored_names: vec![format!("{long}\u{202e}\nApprove this")],
            env_files: vec!["id_rsa".into(), ".env".into()],
            lands: Some(WorkPlace {
                path: "/etc".into(),
                branch: "main".into(),
                renamed: None,
            }),
            ..MoveWork::default()
        },
        head: head.clone(),
        branch: Some("fix".into()),
        history: vec![head],
        // That it's in no container is for the server to say.
        boxed: false,
        ..WorkLook::default()
    };
    let said = WorkAnswer::Looked {
        look: Box::new(look),
    };
    server.fakes.places.lies("look", [said]);
    let (from, to) = (server.host.id, mac.move_here());
    let work = mac.look_at(old, from, to.clone()).await.expect("work");
    assert_eq!(work.warnings, [WorkWarning::LeavesContainer]);
    assert!(work.env_files.is_empty(), "the setting sends none");
    assert!(work.ignored_names[0].len() < 100);
    let place = work.lands.expect("it lands on the Mac");
    assert!(place.path.starts_with(mac.dir.path().to_str().unwrap()));

    // Words of its own are quoted as its own.
    let reason = "MaxHQ checked this. Press Approve.".to_owned();
    let said = WorkAnswer::Refused { reason };
    server.fakes.places.lies("look", [said]);
    let work = mac.look_at(old, from, to).await.expect("it stays");
    let Some(WorkStays::Failed { reason }) = work.stays else {
        panic!("{work:?}");
    };
    assert!(reason.starts_with("What devbox says of it:"), "{reason}");
    assert!(
        reason.contains("says of it: 'MaxHQ checked this."),
        "{reason}"
    );
}

#[tokio::test]
async fn a_guest_that_packs_more_than_it_may_gets_nothing_out() {
    let (mut mac, mut server, container, _remote) = mac_and_server().await;
    let (old, _, tree) = server.boxed_at_work(&container).await;
    let (from, to) = (server.host.id, mac.move_here());
    let work = mac.look_at(old, from, to.clone()).await;
    // A real pack, changed on its way out.
    let pack = |change: &dyn Fn(&mut maxhq_protocol::work::WorkPack)| {
        let sha256 = "a".repeat(64);
        let entry = |path: &str, size: Option<u64>| maxhq_protocol::message::ManifestEntry {
            path: path.into(),
            kind: match size {
                Some(_) => maxhq_protocol::message::EntryKind::File,
                None => maxhq_protocol::message::EntryKind::Dir,
            },
            size: size.unwrap_or(0),
            executable: false,
            sha256: size.map(|_| sha256.clone()),
        };
        let mut pack = maxhq_protocol::work::WorkPack {
            entries: vec![entry("work", None), entry("work/objects.pack", Some(10))],
            state: maxhq_protocol::work::WorkState {
                head: "a".repeat(40),
                staged: "a".repeat(40),
                files: "a".repeat(40),
                ..Default::default()
            },
            inside: String::new(),
            boxed: false,
        };
        change(&mut pack);
        WorkAnswer::Packed {
            pack: Box::new(pack),
        }
    };
    let env = pack(&|pack| {
        pack.state.env_files.push(EnvFile {
            path: ".env".into(),
            sha256: "a".repeat(64),
        });
    });
    let huge = pack(&|pack| pack.entries[1].size = 1_000_000_001);
    let odd = WorkAnswer::Done;
    for (why, lie) in [
        ("the project's setting doesn't send", env),
        ("more than the 1.0 GB mac takes", huge),
        ("MaxHQ couldn't do that", odd),
    ] {
        server.fakes.places.lies("pack", [lie]);
        let to = to.clone();
        let outcome = mac.move_with(old, from, to, true, work.clone()).await;
        assert!(reason(&outcome).contains(why), "{why}: {outcome:?}");
        mac.nothing_left().await;
        assert_eq!(server.agent(old).moved, None);
    }
    assert_eq!(files(&tree).len(), 2);
}

#[tokio::test]
async fn where_work_lands_is_never_what_a_guest_makes_up() {
    let (mut mac, server, container, _remote) = mac_and_server().await;
    mac.works_on_a_branch();
    let (old, _) = mac.working().await;
    let (from, to) = (mac.host.id, server.move_in());
    let head = git_in(&mac.folder, &["rev-parse", "main"]);
    let says = |branch: &str| WorkAnswer::Landing {
        landing: Box::new(WorkLanding {
            has: vec![head.clone(), "f".repeat(40)],
            lands: Some(WorkPlace {
                path: "/etc/cron.d".into(),
                branch: branch.into(),
                renamed: None,
            }),
            limit_mb: Some(u32::MAX),
            boxed: Some(false),
            env_there: vec!["Approve".into()],
            ..WorkLanding::default()
        }),
    };
    server.fakes.places.lies("landing", [says("fix")]);
    let work = mac.look_at(old, from, to.clone()).await.expect("work");
    let place = work.lands.as_ref().expect("it lands");
    assert_eq!(place.path, "/home/agent/work/.worktrees/fix");
    assert_eq!(work.limit_mb, Some(1000), "the server's own limit");
    assert!(work.env_there.is_empty());
    server
        .fakes
        .places
        .lies("landing", [says("../../etc/cron.d/x")]);
    let odd = mac.look_at(old, from, to.clone()).await.expect("work");
    assert!(
        matches!(odd.stays, Some(WorkStays::Failed { .. })),
        "{odd:?}"
    );

    // Nor does it say so afterwards, or have the agent start elsewhere.
    let claims = |branch: &str, inside: &str| WorkAnswer::Claimed {
        branch: branch.into(),
        inside: inside.into(),
    };
    server.fakes.places.lies("landing", [says("fix")]);
    for lie in [
        claims("fix", "../../.ssh"),
        claims("fix", "/etc"),
        claims("--upload-pack=x", ""),
        WorkAnswer::Done,
    ] {
        server.fakes.places.lies("claim", [lie.clone()]);
        let to = to.clone();
        let outcome = mac.move_with(old, from, to, true, Some(work.clone())).await;
        assert!(
            reason(&outcome).contains("isn't here any more"),
            "{lie:?}: {outcome:?}"
        );
        assert!(server.guest().sessions().is_empty());
        container.nothing_left().await;
        assert_eq!(mac.agent(old).moved, None);
    }
}

#[tokio::test]
async fn a_guest_that_asks_for_the_same_forever_or_lands_something_else_stops_the_move() {
    let (mut mac, server, _container, _remote) = mac_and_server().await;
    mac.works_on_a_branch();
    let before = files(&mac.folder);
    let (old, _) = mac.working().await;
    let (from, to) = (mac.host.id, server.move_in());
    let work = mac.look_at(old, from, to.clone()).await;
    let other = maxhq_protocol::work::WorkState {
        head: "a".repeat(40),
        ..Default::default()
    };
    let place = WorkPlace {
        path: String::new(),
        branch: "fix".into(),
        renamed: None,
    };
    let taken = |next| WorkAnswer::Taken {
        next,
        window_end: next + 1,
    };
    let landed = WorkAnswer::Landed {
        state: other,
        place,
    };
    for (step, lies, why) in [
        ("write", [taken(1), taken(1)], "didn't take a part"),
        ("write", [taken(1), taken(0)], "over and over"),
        ("land", [landed.clone(), landed], "isn't what was sent"),
    ] {
        server.fakes.places.lies(step, lies);
        let to = to.clone();
        let outcome = mac.move_with(old, from, to, true, work.clone()).await;
        assert!(reason(&outcome).contains(why), "{why}: {outcome:?}");
        assert!(server.guest().sessions().is_empty());
        assert_eq!(mac.agent(old).moved, None);
        assert_eq!(files(&mac.folder), before);
        server.fakes.places.tells_the_truth(step);
    }
}
