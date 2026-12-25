// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which projects are yours: what makes one so, what an agent adds, and
//! what stays out once you took it out.

use std::fs;

use maxhq_protocol::agents::Actor;
use maxhq_protocol::model::OwnProject;

use super::*;
use crate::own_projects::{self, answer_remove};

impl Harness {
    /// The projects that are yours, as clients read them. None while the
    /// device lists every one.
    fn own(&self) -> Option<Vec<OwnProject>> {
        match self.hub.get(&EntityKey::HiddenProjects(self.host.id)) {
            Some(Entity::HiddenProjects(lists)) => lists.own,
            other => panic!("no lists: {other:?}"),
        }
    }

    /// The project of the folder every test agent runs in.
    fn project_here(&self) -> ProjectId {
        let workspace = self.hub.locate_folder(&self.folder);
        self.hub.project_of(workspace).unwrap()
    }

    fn is_own(&self, project: ProjectId) -> bool {
        self.own()
            .is_some_and(|own| own.iter().any(|one| one.project == project))
    }
}

#[tokio::test]
async fn an_agent_you_start_makes_its_project_yours_and_one_you_only_run_doesnt() {
    let mut h = Harness::new();
    let project = h.project_here();
    eventually("the first lists", || h.own() == Some(Vec::new())).await;
    // A session in your own terminal is seen, and adds nothing.
    h.outside(&Uuid::now_v7().to_string(), Activity::Busy);
    assert!(!h.is_own(project));

    h.start_claude(Some("Hello")).await;
    let own = h.own().unwrap();
    assert_eq!(own.len(), 1);
    assert_eq!((own[0].project, own[0].by), (project, None));
}

#[tokio::test]
async fn a_project_you_took_out_stays_out_until_you_start_an_agent_there() {
    let mut h = Harness::new();
    let project = h.project_here();
    h.start_claude(Some("Hello")).await;
    let gone = answer_remove(&h.hub, &h.db, h.host.id, project);
    assert_eq!(gone, ActionOutcome::Done);
    assert!(!h.is_own(project));

    // The agent MaxHQ still holds there doesn't bring it back.
    h.restart().await;
    eventually("the lists after a restart", || h.own().is_some()).await;
    assert!(!h.is_own(project));

    h.start_claude(Some("Again")).await;
    assert!(h.is_own(project));
}

#[tokio::test]
async fn the_first_run_fills_the_list_from_the_agents_already_here() {
    let mut h = Harness::new();
    let project = h.project_here();
    h.start_claude(Some("Hello")).await;
    // As a database from before the list has it.
    h.stop().await;
    h.db.forget_own_projects().unwrap();
    h.boot();
    eventually("the filled list", || h.is_own(project)).await;
}

#[tokio::test]
async fn an_agent_another_one_started_says_who_added_the_project() {
    let mut h = Harness::new();
    let project = h.project_here();
    let by = Actor::Agent {
        agent: AgentId::derive("lead"),
    };
    own_projects::note_used(&h.hub, &h.db, h.hub.locate_folder(&h.folder), Some(by));
    assert_eq!(h.own().unwrap()[0].by, Some(by));
    // Your own start makes it yours outright.
    h.start_claude(Some("Hello")).await;
    let own = h.own().unwrap();
    assert_eq!((own[0].project, own[0].by), (project, None));
}

#[tokio::test]
async fn a_repository_a_turn_made_next_to_your_projects_is_added_for_you() {
    let mut h = Harness::new();
    // The folder is a project of yours, so what's next to it is looked at.
    fs::create_dir_all(h.folder.join(".git")).unwrap();
    let (agent, _) = h.start_claude(Some("Make me orbit")).await;
    let root = h.folder.parent().unwrap().to_path_buf();
    let looks = super::super::new_repos::NewRepos::default();
    assert!(looks.look(std::slice::from_ref(&root), None).is_empty());
    let made = root.join("orbit");
    fs::create_dir_all(made.join(".git")).unwrap();
    assert_eq!(looks.look(&[root], None), std::slice::from_ref(&made));

    let by = Some(Actor::Agent { agent });
    let (workspace, name) = own_projects::add_folder(&h.hub, &h.db, &made, by).unwrap();
    assert_eq!(name, "orbit");
    let project = h.hub.project_of(workspace).unwrap();
    assert!(h.is_own(project));
    // It's still there after a restart, with no agent in it.
    assert!(h.db.folders().unwrap().contains(&made));
}

#[tokio::test]
async fn the_setting_lists_every_project() {
    let mut h = Harness::new();
    eventually("the first lists", || h.own().is_some()).await;
    let mut settings = hub::default_settings(&device());
    settings.every_project = true;
    let outcome = h
        .act(|key| ClientMessage::SetDeviceSettings {
            key,
            settings: Box::new(settings),
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.own(), None);
}
