// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Agents in worktrees of their own: what starts when, what waits for the
//! setup command, and when a worktree goes and comes back. The worktrees
//! are real ones, in a temp folder.

use maxhq_hold::TermExit;
use maxhq_protocol::ids::{ProjectId, TerminalId, WorkspaceId};
use maxhq_protocol::model::{InboxChange, ProjectSettings};
use maxhq_protocol::tasks::{TaskTarget, Trigger};
use maxhq_protocol::terminal::{Terminal, TerminalKind, TerminalStatus};
use maxhq_protocol::worktrees::{NewWorktree, ProjectWorktrees, WorktreeSettings, WorktreeSetup};

use super::fork::{fork, two_turns};
use super::*;
use crate::changes::tests::git_in;
use crate::clean_up::{hold, Folders};
use crate::session::holders::Checkout;
use crate::terminals::RunNote;

const SETUP: &str = "pnpm install";

impl Harness {
    /// A harness whose folder is a repository with one commit, and whose
    /// worktrees go in the test's own folder.
    async fn with_repo(remove_settled: bool) -> Self {
        let mut h = Self::new();
        git_in(&h.folder, &["init", "-q", "-b", "main"]);
        fs::write(h.folder.join("a.txt"), "one\n").unwrap();
        git_in(&h.folder, &["add", "-A"]);
        git_in(&h.folder, &["commit", "-q", "-m", "first"]);
        let settings = DeviceSettings {
            worktrees: WorktreeSettings {
                folder: h.dir.path().join("trees").display().to_string(),
                remove_settled,
            },
            ..hub::default_settings(&device())
        };
        let outcome = h
            .act(|key| ClientMessage::SetDeviceSettings {
                key,
                settings: Box::new(settings),
            })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
        h
    }

    /// Gives the folder's project a setup command.
    pub(super) fn set_up_with(&mut self, command: &str) {
        let workspace = self.hub.locate_folder(&self.folder);
        self.keep(Entity::ProjectSettings(ProjectSettings {
            project: self.project_in(workspace),
            device: self.host.id,
            resume_on_restart: true,
            ignored_ports: Vec::new(),
            git_author: None,
            auto_settle_days: None,
            settle_on_merge: true,
            workflow_env: true,
            memory_soft: None,
            workflow_env_allowed: None,
            worktrees: ProjectWorktrees {
                setup: Some(command.into()),
                ..ProjectWorktrees::default()
            },
            save_large: false,
            routing: None,
            commands: Vec::new(),
            notify: None,
        }));
    }

    fn project_in(&self, workspace: WorkspaceId) -> ProjectId {
        match self.hub.get(&EntityKey::Workspace(workspace)) {
            Some(Entity::Workspace(found)) => found.project.unwrap(),
            other => panic!("no workspace: {other:?}"),
        }
    }

    fn tree_spec(&self, vendor: Vendor, branch: &str, first: Option<&str>) -> AgentSpec {
        let mut spec = self.spec(vendor, first);
        spec.worktree = Some(Box::new(NewWorktree {
            branch: Some(branch.into()),
            base: None,
            trusted: None,
        }));
        spec
    }

    async fn start_in_tree(
        &mut self,
        vendor: Vendor,
        branch: &str,
        first: Option<&str>,
    ) -> AgentId {
        let spec = self.tree_spec(vendor, branch, first);
        started(
            self.act(|key| ClientMessage::StartAgent { key, spec })
                .await,
        )
    }

    fn tree(&self, branch: &str) -> PathBuf {
        let trees = self.dir.path().join("trees");
        trees.join("project").join(branch)
    }

    fn setup(&self, agent: AgentId) -> Option<WorktreeSetup> {
        self.agent(agent).worktree.expect("it has a worktree").setup
    }

    /// Says the setup command's terminal opened, the `nth` the manager
    /// asked for.
    async fn setup_opens(&mut self, agent: AgentId, nth: usize) -> TerminalId {
        let terminals = self.fakes.terminals.clone();
        eventually("the setup command", || terminals.opens().len() > nth).await;
        let request = terminals.opens().remove(nth);
        assert_eq!(request.agent, agent);
        assert_eq!(
            request.kind,
            TerminalKind::Run {
                command: SETUP.into(),
                private: false
            }
        );
        let terminal = Terminal {
            id: TerminalId::generate(),
            agent,
            device: self.host.id,
            kind: request.kind,
            moved: false,
            title: SETUP.into(),
            cwd: request.cwd.display().to_string(),
            status: TerminalStatus::Running,
            busy: true,
            marks: false,
            password_prompt: false,
            reads_keys: false,
            full_screen: false,
            app_cursor: false,
            waiting: false,
            answers: false,
            choices: Vec::new(),
            started_at: Timestamp::now(),
            cols: request.cols,
            rows: request.rows,
        };
        let id = terminal.id;
        terminals.note(RunNote::Opened {
            key: request.key,
            agent,
            result: Ok(terminal),
        });
        let stored = || self.stored(agent).worktree.unwrap().terminal == Some(id);
        eventually("the terminal kept", stored).await;
        id
    }

    fn setup_ends(&self, agent: AgentId, terminal: TerminalId, code: Option<i32>) {
        self.fakes.terminals.note(RunNote::Ended {
            agent,
            terminal,
            exit: Some(TermExit {
                code,
                signal: None,
                at: Timestamp::now(),
                output: None,
            }),
            stopped: false,
        });
    }

    /// Settles an agent, which stops it.
    async fn settle(&mut self, agent: AgentId) {
        let outcome = self
            .act(|key| ClientMessage::SetInbox {
                key,
                agent,
                change: InboxChange::Settle,
            })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
    }

    async fn idle(&self, agent: AgentId) {
        let say = Say {
            agents: vec![self.reported(agent, Activity::Idle)],
            ..Say::default()
        };
        self.say(self.holders.last(), &say).await;
    }

    async fn delete(&mut self, agent: AgentId, worktree: bool) -> ActionOutcome {
        self.act(|key| ClientMessage::DeleteAgent {
            key,
            agent,
            worktree,
        })
        .await
    }

    fn saved(&self, branch: &str, unsaved: Option<bool>) {
        self.fakes
            .unsaved
            .answer(Checkout::Folder(self.tree(branch)), unsaved);
    }
}

#[tokio::test]
async fn an_agent_starts_in_a_worktree_of_its_own_in_the_same_project() {
    let mut h = Harness::with_repo(false).await;
    let agent = h
        .start_in_tree(Vendor::Claude, "fix", Some("Ship it"))
        .await;
    eventually("the first message", || {
        (h.holders.sessions().last())
            .is_some_and(|session| h.sent(*session).contains(&"Ship it".to_owned()))
    })
    .await;
    let launch = h.holders.launch(h.holders.last());
    assert_eq!(launch.cwd, h.tree("fix"));
    assert_eq!(
        launch.args[0], "--session-id",
        "there's no conversation to resume yet"
    );
    assert!(h.tree("fix").join("a.txt").exists());
    let shown = h.agent(agent);
    assert_eq!(shown.branch.as_deref(), Some("fix"));
    let worktree = shown.worktree.unwrap();
    assert_eq!(worktree.path, h.tree("fix").display().to_string());
    assert_eq!(worktree.setup, None);
    // With no remote to go by, the worktree still belongs to its checkout.
    let mine = h.hub.locate_folder(&h.folder);
    assert_eq!(h.project_in(shown.workspace), h.project_in(mine));
    let record = h.db.worktree(&h.tree("fix")).unwrap();
    assert!(!record.making);
    assert_eq!(record.project, h.folder.display().to_string());
    eventually("the start stored", || !h.stored(agent).unstarted).await;
}

#[tokio::test]
async fn the_agent_shows_and_its_messages_wait_while_its_setup_runs() {
    let mut h = Harness::with_repo(false).await;
    h.set_up_with(SETUP);
    let agent = h
        .start_in_tree(Vendor::Claude, "fix", Some("Ship it"))
        .await;
    let terminal = h.setup_opens(agent, 0).await;
    assert_eq!(h.fakes.terminals.opens()[0].cwd, h.tree("fix"));
    assert_eq!(h.activity(agent), Activity::Starting);
    assert_eq!(h.setup(agent), Some(WorktreeSetup::Running));
    assert_eq!(h.send(agent, "And this").await, ActionOutcome::Done);
    assert!(h.holders.sessions().is_empty(), "its CLI waits");

    h.setup_ends(agent, terminal, Some(0));
    eventually("both messages", || {
        (h.holders.sessions().last())
            .is_some_and(|session| h.sent(*session) == ["Ship it", "And this"])
    })
    .await;
    assert_eq!(h.setup(agent), Some(WorktreeSetup::Done));
    assert_eq!(h.holders.sessions().len(), 1);
}

#[tokio::test]
async fn a_failed_setup_says_so_and_the_agent_starts_all_the_same() {
    let mut h = Harness::with_repo(false).await;
    h.set_up_with(SETUP);
    let agent = h
        .start_in_tree(Vendor::Claude, "fix", Some("Ship it"))
        .await;
    let terminal = h.setup_opens(agent, 0).await;
    h.setup_ends(agent, terminal, Some(1));
    eventually("the first message", || {
        (h.holders.sessions().last())
            .is_some_and(|session| h.sent(*session).contains(&"Ship it".to_owned()))
    })
    .await;
    assert_eq!(h.setup(agent), Some(WorktreeSetup::Failed));
    let (_, items, _) = reset(h.open(agent, None, 50).await);
    assert!(
        items.iter().any(|item| is_notice(item, "exit code 1")),
        "{items:?}"
    );
}

#[tokio::test]
async fn a_start_that_couldnt_fetch_says_so_unless_the_setting_is_off() {
    let mut h = Harness::with_repo(false).await;
    let remote = h.dir.path().join("remote.git");
    let url = remote.to_str().unwrap();
    git_in(&h.folder, &["init", "-q", "--bare", url]);
    git_in(&h.folder, &["remote", "add", "origin", url]);
    git_in(&h.folder, &["push", "-q", "-u", "origin", "main"]);
    fs::remove_dir_all(&remote).unwrap();

    let agent = h.start_in_tree(Vendor::Claude, "one", Some("Go")).await;
    let (_, items, _) = reset(h.open(agent, None, 50).await);
    let said = "This worktree starts from origin/main as it was last fetched here.";
    assert!(items.iter().any(|item| is_notice(item, said)), "{items:?}");

    let settings = DeviceSettings {
        fetch_worktrees: false,
        routing: Default::default(),
        ..match h.hub.get(&EntityKey::DeviceSettings(h.host.id)) {
            Some(Entity::DeviceSettings(settings)) => settings,
            other => panic!("no settings: {other:?}"),
        }
    };
    let outcome = h
        .act(|key| ClientMessage::SetDeviceSettings {
            key,
            settings: Box::new(settings),
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    let agent = h.start_in_tree(Vendor::Claude, "two", Some("Go")).await;
    let (_, items, _) = reset(h.open(agent, None, 50).await);
    assert!(
        !items.iter().any(|item| is_notice(item, "last fetched")),
        "{items:?}"
    );
}

#[tokio::test]
async fn start_now_lets_an_agent_go_ahead_of_its_setup() {
    let mut h = Harness::with_repo(false).await;
    h.set_up_with(SETUP);
    let agent = h
        .start_in_tree(Vendor::Claude, "fix", Some("Ship it"))
        .await;
    let terminal = h.setup_opens(agent, 0).await;
    let outcome = h.act(|key| ClientMessage::StartNow { key, agent }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    eventually("the CLI", || h.holders.sessions().len() == 1).await;
    h.setup_ends(agent, terminal, Some(1));
    let again = h.act(|key| ClientMessage::StartNow { key, agent }).await;
    assert!(reason(&again).contains("isn't waiting"));
    assert_eq!(h.setup(agent), Some(WorktreeSetup::Skipped));
}

#[tokio::test]
async fn a_setup_outlives_a_restart_and_one_you_stopped_starts_nothing() {
    let mut h = Harness::with_repo(false).await;
    h.set_up_with(SETUP);
    let agent = h
        .start_in_tree(Vendor::Claude, "fix", Some("Ship it"))
        .await;
    let terminal = h.setup_opens(agent, 0).await;
    h.restart().await;
    eventually("the agent back", || {
        h.hub.get(&EntityKey::Agent(agent)).is_some()
    })
    .await;
    assert_eq!(h.activity(agent), Activity::Starting);
    assert!(h.holders.sessions().is_empty());
    h.setup_ends(agent, terminal, Some(0));
    eventually("the first message", || {
        (h.holders.sessions().last())
            .is_some_and(|session| h.sent(*session).contains(&"Ship it".to_owned()))
    })
    .await;
    let launch = h.holders.launch(h.holders.last());
    assert_eq!(launch.args[0], "--session-id");

    let stopped = h.start_in_tree(Vendor::Claude, "other", Some("Wait")).await;
    let terminal = h.setup_opens(stopped, 1).await;
    let outcome = h
        .act(|key| ClientMessage::StopAgent {
            key,
            agent: stopped,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.setup_ends(stopped, terminal, Some(0));
    eventually("the end of it", || {
        h.setup(stopped) == Some(WorktreeSetup::Done)
    })
    .await;
    assert_eq!(h.holders.sessions().len(), 1, "a stopped agent stays so");
}

#[tokio::test]
async fn a_codex_agents_thread_starts_once_its_worktree_is_set_up() {
    let mut h = Harness::with_repo(false).await;
    h.set_up_with(SETUP);
    let agent = h.start_in_tree(Vendor::Codex, "fix", Some("Ship it")).await;
    let terminal = h.setup_opens(agent, 0).await;
    assert!(h.holders.sessions().is_empty());
    h.setup_ends(agent, terminal, Some(0));
    eventually("the thread's start", || {
        (h.vendors.log().iter()).any(|logged| logged.starts_with("start "))
    })
    .await;
    assert_eq!(h.agent(agent).branch.as_deref(), Some("fix"));
}

#[tokio::test]
async fn a_start_that_cant_have_a_worktree_is_refused_and_holds_nothing() {
    let mut h = Harness::with_repo(false).await;
    let spec = h.tree_spec(Vendor::Claude, "main", None);
    let outcome = h.act(|key| ClientMessage::StartAgent { key, spec }).await;
    assert!(
        reason(&outcome).starts_with("Couldn't make the agent's worktree"),
        "{outcome:?}"
    );
    git_in(&h.folder, &["config", "filter.x.smudge", "true"]);
    let spec = h.tree_spec(Vendor::Claude, "fix", None);
    let outcome = h.act(|key| ClientMessage::StartAgent { key, spec }).await;
    let ActionOutcome::WorktreeNeedsTrust { settings, token } = outcome else {
        panic!("it didn't ask: {outcome:?}");
    };
    assert_eq!(settings, ["filter.x.smudge = true"]);
    assert!(h.db.held::<Held>().unwrap().is_empty());
    assert!(h.db.worktrees().unwrap().is_empty());

    let mut spec = h.tree_spec(Vendor::Claude, "fix", None);
    spec.worktree.as_mut().unwrap().trusted = Some(token);
    started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    assert!(h.tree("fix").exists());
}

#[tokio::test]
async fn deleting_an_agent_takes_its_worktree_only_when_asked_and_saved() {
    let mut h = Harness::with_repo(false).await;
    let left = h.start_in_tree(Vendor::Claude, "left", None).await;
    assert_eq!(h.delete(left, false).await, ActionOutcome::Done);
    assert!(h.tree("left").exists());
    // You were told that it stays, so nothing takes it by itself.
    let left = |h: &Harness| -> Vec<String> {
        let db = h.db.lock();
        let list = "SELECT id FROM clean_up WHERE kind = 'left'";
        let mut query = db.prepare(list).unwrap();
        let rows = query.query_map([], |row| row.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    };
    assert_eq!(left(&h).len(), 1);
    assert!(Path::new(&left(&h)[0]).ends_with("left"));

    let unsaved = h.start_in_tree(Vendor::Claude, "unsaved", None).await;
    h.saved("unsaved", Some(true));
    let ActionOutcome::WorktreeKept { path, reason } = h.delete(unsaved, true).await else {
        panic!("unsaved work went");
    };
    assert_eq!(path, h.tree("unsaved").display().to_string());
    assert!(reason.contains("aren't pushed"));
    assert!(h.hub.get(&EntityKey::Agent(unsaved)).is_none());
    assert!(h.tree("unsaved").exists());

    let unknown = h.start_in_tree(Vendor::Claude, "unknown", None).await;
    let outcome = h.delete(unknown, true).await;
    assert!(matches!(outcome, ActionOutcome::WorktreeKept { .. }));
    assert!(h.tree("unknown").exists());

    let saved = h.start_in_tree(Vendor::Claude, "saved", None).await;
    h.saved("saved", Some(false));
    assert_eq!(h.delete(saved, true).await, ActionOutcome::Done);
    assert!(!h.tree("saved").exists());
    assert!(h.db.worktree(&h.tree("saved")).is_none());
    assert_ne!(git_in(&h.folder, &["branch", "--list", "saved"]), "");
    assert_eq!(left(&h).len(), 1, "you asked for the others to go");
}

#[tokio::test]
async fn a_worktree_another_agent_is_in_or_you_made_stays() {
    let mut h = Harness::with_repo(false).await;
    let first = h.start_in_tree(Vendor::Claude, "shared", None).await;
    h.saved("shared", Some(false));
    let mut spec = h.spec(Vendor::Claude, None);
    spec.place = AgentPlace::Folder {
        path: h.tree("shared").display().to_string(),
    };
    let second = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let ActionOutcome::WorktreeKept { reason, .. } = h.delete(first, true).await else {
        panic!("a shared worktree went");
    };
    assert_eq!(reason, "Another agent uses it.");
    // The last one there can take it along, whoever it was made for.
    assert_eq!(h.delete(second, true).await, ActionOutcome::Done);
    assert!(!h.tree("shared").exists());

    let (agent, _) = h.start_claude(None).await;
    assert_eq!(h.delete(agent, true).await, ActionOutcome::Done);
    assert!(h.folder.join("a.txt").exists(), "your checkout stays");
}

#[tokio::test]
async fn a_fork_shares_the_worktree_and_needs_it_there() {
    let mut h = Harness::with_repo(true).await;
    let agent = h
        .start_in_tree(Vendor::Claude, "fix", Some("Ship it"))
        .await;
    h.saved("fix", Some(false));
    eventually("its CLI", || h.holders.sessions().len() == 1).await;
    let session = h.holders.last();
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;

    let new = started(h.act(fork(agent, "claude:u1")).await);
    assert_eq!(h.agent(new).worktree, h.agent(agent).worktree);
    let ActionOutcome::WorktreeKept { reason, .. } = h.delete(new, true).await else {
        panic!("the original's worktree went with its fork");
    };
    assert_eq!(reason, "Another agent uses it.");

    h.settle(agent).await;
    eventually("the worktree going", || !h.tree("fix").exists()).await;
    let outcome = h.act(fork(agent, "claude:u1")).await;
    let ActionOutcome::Refused { reason } = outcome else {
        panic!("forked with no folder: {outcome:?}");
    };
    assert!(reason.contains("worktree isn't there"), "{reason}");
    assert_eq!(h.vendors.forks().len(), 1);
}

#[tokio::test]
async fn settling_leaves_the_worktree_unless_the_setting_says_otherwise() {
    let mut h = Harness::with_repo(false).await;
    let agent = h.start_in_tree(Vendor::Claude, "fix", None).await;
    h.saved("fix", Some(false));
    eventually("its CLI", || h.holders.sessions().len() == 1).await;
    h.idle(agent).await;
    h.settle(agent).await;
    eventually("the stop", || h.holders.exited(h.holders.last())).await;
    tokio::time::sleep(QUIET).await;
    assert!(h.tree("fix").exists());
}

#[tokio::test]
async fn a_settled_agents_worktree_goes_and_a_message_brings_it_back() {
    let mut h = Harness::with_repo(true).await;
    h.set_up_with(SETUP);
    let agent = h
        .start_in_tree(Vendor::Claude, "fix", Some("Ship it"))
        .await;
    h.saved("fix", Some(false));
    let terminal = h.setup_opens(agent, 0).await;
    h.setup_ends(agent, terminal, Some(0));
    eventually("its CLI", || h.holders.sessions().len() == 1).await;
    let session = h.holders.last();
    eventually("the first message", || !h.sent(session).is_empty()).await;
    h.idle(agent).await;
    h.settle(agent).await;
    eventually("the worktree going", || !h.tree("fix").exists()).await;
    assert!(h.db.worktree(&h.tree("fix")).is_some());
    assert!(h.agent(agent).inbox.settled.is_some());

    // It's whole, so the setup command would only undo the agent's changes.
    assert_eq!(h.send(agent, "One more").await, ActionOutcome::Done);
    eventually("the new CLI", || h.holders.sessions().len() == 2).await;
    assert!(h.tree("fix").join("a.txt").exists());
    assert!(h.agent(agent).inbox.settled.is_none());
    let session = h.holders.last();
    eventually("the message", || h.sent(session) == ["One more"]).await;
    let launch = h.holders.launch(session);
    assert_eq!(launch.args[0], "--resume");
    assert_eq!(launch.cwd, h.tree("fix"));

    // Once it's deleted for good, it's made again with its setup.
    h.idle(agent).await;
    h.settle(agent).await;
    eventually("the worktree going again", || !h.tree("fix").exists()).await;
    for id in hold::all(&h.db) {
        hold::let_go(&h.db, &id).await.unwrap();
    }
    assert_eq!(h.send(agent, "And more").await, ActionOutcome::Done);
    let terminal = h.setup_opens(agent, 1).await;
    assert!(h.tree("fix").join("a.txt").exists());
    h.setup_ends(agent, terminal, Some(0));
    eventually("another CLI", || h.holders.sessions().len() == 3).await;
}

#[tokio::test]
async fn settling_leaves_a_worktree_you_were_told_would_stay() {
    let mut h = Harness::with_repo(true).await;
    let first = h.start_in_tree(Vendor::Claude, "shared", None).await;
    h.saved("shared", Some(false));
    let mut spec = h.spec(Vendor::Claude, None);
    spec.place = AgentPlace::Folder {
        path: h.tree("shared").display().to_string(),
    };
    let second = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    eventually("its CLI", || h.holders.sessions().len() == 2).await;
    h.idle(second).await;
    assert_eq!(h.delete(first, false).await, ActionOutcome::Done);
    h.settle(second).await;
    eventually("the stop", || h.holders.exited(h.holders.last())).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(h.tree("shared").join("a.txt").exists());
    assert!(hold::all(&h.db).is_empty());
}

#[tokio::test]
async fn an_agent_gets_a_worktree_back_that_a_cli_made() {
    let mut h = Harness::with_repo(true).await;
    // You started it in one that some CLI had made.
    let tree = h.folder.join(".claude/worktrees/feature");
    let add = ["worktree", "add", "-q", "-b", "feature"];
    git_in(&h.folder, &[&add[..], &[tree.to_str().unwrap()]].concat());
    let mut spec = h.spec(Vendor::Claude, None);
    spec.place = AgentPlace::Folder {
        path: tree.display().to_string(),
    };
    let start = h.act(|key| ClientMessage::StartAgent { key, spec }).await;
    let ActionOutcome::Started { agent } = start else {
        panic!("it didn't start: {start:?}");
    };
    eventually("its CLI", || h.holders.sessions().len() == 1).await;
    h.idle(agent).await;
    h.settle(agent).await;
    eventually("the stop", || h.holders.exited(h.holders.last())).await;
    let mut taken = Err(String::new());
    for _ in 0..100 {
        taken = h.sessions.take(&tree).await;
        if taken.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(taken, Ok(()));
    let ask = hold::Ask {
        repo: &h.folder,
        path: &tree,
        bytes: None,
        by_itself: false,
        half_made: false,
        agents: vec![agent],
        session: None,
    };
    hold::hold(&h.db, ask).await.unwrap();
    h.sessions.give(&tree);

    assert_eq!(h.send(agent, "One more").await, ActionOutcome::Done);
    eventually("the new CLI", || h.holders.sessions().len() == 2).await;
    assert_eq!(h.holders.launch(h.holders.last()).cwd, tree);
    assert!(tree.join("a.txt").exists() && hold::all(&h.db).is_empty());
    // It's still no worktree of MaxHQ's.
    assert!(h.agent(agent).worktree.is_none());
    assert!(h.db.worktrees().unwrap().is_empty());
}

#[tokio::test]
async fn a_worktree_you_brought_back_yourself_is_the_agents_again() {
    let mut h = Harness::with_repo(true).await;
    let agent = h.start_in_tree(Vendor::Claude, "fix", None).await;
    h.saved("fix", Some(false));
    eventually("its CLI", || h.holders.sessions().len() == 1).await;
    h.idle(agent).await;
    h.settle(agent).await;
    eventually("the worktree going", || !h.tree("fix").exists()).await;
    let held = hold::all(&h.db).remove(0);
    hold::put_back(&h.db, &held, &h.tree("fix")).await.unwrap();
    // Nothing has to be made again, so a message starts it there at once.
    assert_eq!(h.send(agent, "One more").await, ActionOutcome::Done);
    eventually("the new CLI", || h.holders.sessions().len() == 2).await;
    assert_eq!(h.holders.launch(h.holders.last()).cwd, h.tree("fix"));
    assert!(hold::all(&h.db).is_empty());
}

#[tokio::test]
async fn a_settled_agents_unsaved_worktree_stays() {
    let mut h = Harness::with_repo(true).await;
    let agent = h.start_in_tree(Vendor::Claude, "fix", None).await;
    eventually("its CLI", || h.holders.sessions().len() == 1).await;
    h.idle(agent).await;
    h.settle(agent).await;
    let checkout = Checkout::Folder(h.tree("fix"));
    eventually("the check", || h.fakes.unsaved.asked().contains(&checkout)).await;
    tokio::time::sleep(QUIET).await;
    assert!(h.tree("fix").exists(), "unknown counts as unsaved");
}

#[tokio::test]
async fn a_worktree_that_cant_come_back_says_why_and_keeps_the_message() {
    let mut h = Harness::with_repo(false).await;
    let agent = h.start_in_tree(Vendor::Claude, "fix", None).await;
    eventually("its CLI", || h.holders.sessions().len() == 1).await;
    let outcome = h.act(|key| ClientMessage::StopAgent { key, agent }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    git_in(
        &h.folder,
        &["worktree", "remove", h.tree("fix").to_str().unwrap()],
    );
    git_in(&h.folder, &["switch", "-q", "fix"]);
    let key = IdempotencyKey::generate();
    h.phone.client.open_terminal(
        ClientMessage::TerminalOpen {
            key,
            agent,
            kind: TerminalKind::Shell,
            cols: 80,
            rows: 24,
        },
        crate::terminals::access::Opener::App,
    );
    assert!(reason(&h.phone.result(key).await).contains("was removed"));

    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    eventually(
        "why it can't",
        || matches!(h.activity(agent), Activity::Error { reason } if reason.contains("fix")),
    )
    .await;
    assert_eq!(h.holders.sessions().len(), 1);

    git_in(&h.folder, &["switch", "-q", "main"]);
    assert_eq!(h.send(agent, "Now").await, ActionOutcome::Done);
    eventually("the new CLI", || h.holders.sessions().len() == 2).await;
    let session = h.holders.last();
    eventually("both messages", || h.sent(session) == ["Go on", "Now"]).await;
}

/// A run goes through the agent tools, which can't carry the worktree, so
/// it would start in the shared checkout.
#[tokio::test]
async fn a_task_that_starts_agents_in_worktrees_is_refused() {
    let mut h = Harness::with_repo(false).await;
    let target = TaskTarget::New {
        device: h.host.id,
        spec: Box::new(h.tree_spec(Vendor::Claude, "nightly", None)),
    };
    let task = Box::new(tasks::task(
        "Nightly",
        Trigger::Every { minutes: 60 },
        target,
    ));
    let outcome = h.act(|key| ClientMessage::SaveTask { key, task }).await;
    assert!(reason(&outcome).contains("worktree of its own"));
}

#[tokio::test]
async fn a_clean_up_gets_a_worktree_only_when_no_agent_could_start_in_it() {
    let mut h = Harness::with_repo(false).await;
    let agent = h.start_in_tree(Vendor::Claude, "fix", None).await;
    eventually("its CLI", || h.holders.sessions().len() == 1).await;
    h.idle(agent).await;
    let tree = h.tree("fix");
    assert!(h.sessions.take(&tree).await.is_err(), "it isn't settled");
    h.settle(agent).await;
    eventually("the stop", || h.holders.exited(h.holders.last())).await;
    let mut taken = h.sessions.take(&tree).await;
    for _ in 0..100 {
        if taken.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
        taken = h.sessions.take(&tree).await;
    }
    assert_eq!(taken, Ok(()));
    assert!(h.sessions.take(&tree).await.is_err(), "it has it already");
    assert!(h.sessions.take(&tree.join("web")).await.is_err());

    // No terminal opens in it, and neither does one for a `!` command.
    let key = IdempotencyKey::generate();
    h.phone.client.open_terminal(
        ClientMessage::TerminalOpen {
            key,
            agent,
            kind: TerminalKind::Shell,
            cols: 80,
            rows: 24,
        },
        crate::terminals::access::Opener::App,
    );
    assert!(reason(&h.phone.result(key).await).contains("being removed"));

    // A message waits for it, and a new agent can't start there.
    assert_eq!(h.send(agent, "One more").await, ActionOutcome::Done);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.holders.sessions().len(), 1, "it started while it went");
    let mut spec = h.spec(Vendor::Claude, None);
    spec.place = AgentPlace::Folder {
        path: tree.display().to_string(),
    };
    let start = h.act(|key| ClientMessage::StartAgent { key, spec }).await;
    assert!(matches!(start, ActionOutcome::Refused { .. }), "{start:?}");

    // It goes, as git takes it, and the agent comes back to a new one.
    git_in(&h.folder, &["worktree", "remove", tree.to_str().unwrap()]);
    h.sessions.give(&tree);
    eventually("the new CLI", || h.holders.sessions().len() == 2).await;
    assert!(tree.join("a.txt").exists());
}
