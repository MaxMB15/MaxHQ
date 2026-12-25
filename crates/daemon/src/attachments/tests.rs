// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::collections::HashMap;

use maxhq_protocol::ids::{BootId, DeviceId, WorkspaceId};
use maxhq_protocol::model::{Agent, Device, DeviceSettings, Inbox, Settled, Settler};
use maxhq_protocol::state::Change;
use serde_json::json;

use super::*;
use crate::hub::default_settings;
use crate::testing::TempDir;

/// A device with agents, their folders and what's stored of them.
struct Rig {
    hub: Hub,
    db: Db,
    dir: TempDir,
}

impl Rig {
    fn new() -> Self {
        let device = Device {
            id: DeviceId::derive("test"),
            name: "mac".into(),
            os: "macos".into(),
            boot_id: BootId("boot-1".into()),
            maxd_version: "0.1.0".into(),
            winding_down_until: None,
            restart: None,
            workspace_host: None,
            build: None,
            target: None,
            wsl: None,
            mac_service: None,
            limits: None,
            low_disks: Vec::new(),
        };
        Self {
            hub: Hub::new(device, HashMap::new()),
            db: Db::open_in_memory().unwrap(),
            dir: TempDir::new(),
        }
    }

    fn root(&self) -> &Path {
        self.dir.path()
    }

    /// Gives `agent` a folder with a file in a folder of its own, as an
    /// attachment has.
    fn files(&self, agent: AgentId) {
        let folder = self.root().join(agent.to_string()).join("attachment");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("notes.txt"), "notes").unwrap();
    }

    fn has_files(&self, agent: AgentId) -> bool {
        self.root()
            .join(agent.to_string())
            .join("attachment/notes.txt")
            .exists()
    }

    /// Shows an agent, or the sub-agent of `parent`, with its files.
    fn agent(&self, name: &str, parent: Option<AgentId>) -> AgentId {
        let id = AgentId::derive(name);
        let agent: Agent = serde_json::from_value(json!({
            "id": id,
            "workspace": WorkspaceId::derive("w"),
            "branch": null,
            "parent": parent,
            "vendor": "claude",
            "account": null,
            "model": null,
            "permission": null,
            "session": null,
            "vendor_session_id": null,
            "control": "held",
            "pid": null,
            "link": { "state": "live" },
            "title": name,
            "activity": { "state": "idle" },
            "context": null,
            "started_at": 1,
            "last_activity_at": 1,
            "pulls": [],
        }))
        .unwrap();
        self.hub.apply([Change::Upsert {
            value: Entity::Agent(agent),
        }]);
        self.files(id);
        id
    }

    /// Settles an agent now.
    fn settle(&self, agent: AgentId) {
        let settled = Settled {
            at: Timestamp::now(),
            by: Settler::You,
        };
        self.hub.set_inbox(
            agent,
            Inbox {
                settled: Some(settled),
                ..Inbox::default()
            },
        );
    }

    fn settled(&self, name: &str) -> AgentId {
        let agent = self.agent(name, None);
        self.settle(agent);
        agent
    }

    fn keep_for(&self, days: u16) {
        self.db
            .set_device_settings(&DeviceSettings {
                attachment_days: days,
                ..default_settings(self.hub.device())
            })
            .unwrap();
    }

    fn store(&self, sql: &str, values: [&str; 2]) {
        self.db.lock().execute(sql, values).unwrap();
    }

    /// Whether the agent's files wait to go.
    fn aside(&self, agent: AgentId) -> bool {
        leaving(self.root(), agent)
            .join("attachment/notes.txt")
            .exists()
    }

    /// Looks at the folders `days` from now.
    fn tidy_after(&self, days: u32) {
        let now = SystemTime::now() + DAY * days;
        tidy(&self.hub, &self.db, self.root(), now);
    }
}

/// How a stored text names a file of `agent`'s.
fn path_of(agent: AgentId) -> String {
    format!("/home/dev/.local/share/maxhq/attachments/{agent}/attachment/notes.txt")
}

#[test]
fn the_files_of_agents_that_left_go_once_they_are_old() {
    let rig = Rig::new();
    let active = rig.agent("active", None);
    let settled = rig.settled("settled");
    // One no list has, such as a terminal session that's gone.
    let gone = AgentId::derive("gone");
    rig.files(gone);
    fs::create_dir_all(rig.root().join("staged")).unwrap();

    rig.tidy_after(89);
    assert!(rig.has_files(settled) && rig.has_files(gone));
    rig.tidy_after(91);
    assert!(!rig.has_files(settled) && !rig.has_files(gone));
    assert!(rig.has_files(active), "it's in the sidebar");
    assert!(rig.root().join("staged").exists());
    // They're out of the way at first, and gone two weeks later.
    assert!(rig.aside(settled) && rig.aside(gone));
    for day in 92..105 {
        rig.tidy_after(day);
        // Another look on the same day doesn't count.
        rig.tidy_after(day);
    }
    assert!(rig.aside(settled) && rig.aside(gone));
    rig.tidy_after(105);
    let left = fs::read_dir(rig.root()).unwrap().count();
    assert_eq!(left, 2, "nothing else is left behind");
    assert_eq!(waits(&rig.db.lock()).unwrap(), HashMap::new());
}

#[test]
fn a_clock_that_jumped_ahead_removes_nothing() {
    let rig = Rig::new();
    let settled = rig.settled("settled");
    for years in 1..10 {
        rig.tidy_after(years * 365);
        assert!(rig.aside(settled), "{years} years ahead");
    }
    // Right again, the files are back where they were.
    rig.tidy_after(1);
    assert!(rig.has_files(settled) && !rig.aside(settled));
    // And their wait starts over the next time.
    rig.tidy_after(91);
    rig.tidy_after(92);
    let waited = waits(&rig.db.lock()).unwrap();
    assert_eq!(waited[&settled].days, 1);
}

#[test]
fn files_set_aside_come_back_when_they_stay_after_all() {
    let rig = Rig::new();
    let names = ["longer", "back", "named", "sent"];
    let [longer, back, named, sent] = names.map(|name| rig.settled(name));
    let aside = || [longer, back, named, sent].map(|agent| rig.aside(agent));
    rig.tidy_after(100);
    assert_eq!(aside(), [true; 4]);

    // One is in the sidebar again, a task names another's file, and the
    // third got new files, among its tools' pictures too.
    rig.hub.set_inbox(back, Inbox::default());
    rig.store(
        "INSERT INTO tasks (id, record) VALUES (?1, ?2)",
        ["task", &path_of(named)],
    );
    let pictures = |folder: PathBuf| folder.join(crate::drive::pictures::FOLDER);
    let old = pictures(leaving(rig.root(), sent));
    let new = pictures(rig.root().join(sent.to_string()));
    for (folder, names) in [(&old, ["a.png", "b.png"]), (&new, ["b.png", "c.png"])] {
        fs::create_dir_all(folder).unwrap();
        for name in names {
            fs::write(folder.join(name), name).unwrap();
        }
    }
    rig.tidy_after(101);
    assert_eq!(aside(), [true, false, false, false]);
    assert!([back, named, sent]
        .iter()
        .all(|agent| rig.has_files(*agent)));
    assert!(["a.png", "b.png", "c.png"]
        .iter()
        .all(|name| new.join(name).exists()));

    // Forever holds for what's already aside.
    rig.keep_for(0);
    rig.tidy_after(102);
    assert!(rig.has_files(longer));
    let left = fs::read_dir(rig.root()).unwrap().count();
    assert_eq!(left, 4);
}

#[test]
fn a_file_that_came_later_keeps_the_whole_folder() {
    let rig = Rig::new();
    let settled = rig.settled("settled");
    let since = SystemTime::now() + DAY;
    let folder = rig.root().join(settled.to_string());
    assert_eq!(size_unless_changed(&folder, since), Some(5));
    // Copying a file in keeps the file's own date, not its folder's.
    let before = SystemTime::now() - DAY;
    assert_eq!(size_unless_changed(&folder, before), None);
    assert_eq!(size_unless_changed(&rig.root().join("none"), since), None);
}

#[test]
fn the_setting_says_how_long_and_zero_keeps_them_forever() {
    let rig = Rig::new();
    let settled = rig.settled("settled");
    rig.keep_for(0);
    rig.tidy_after(5000);
    assert!(rig.has_files(settled));
    rig.keep_for(7);
    rig.tidy_after(6);
    assert!(rig.has_files(settled));
    rig.tidy_after(8);
    assert!(!rig.has_files(settled));
}

#[test]
fn an_agent_you_settled_today_keeps_its_old_files() {
    let rig = Rig::new();
    let agent = rig.agent("agent", None);
    let now = SystemTime::now() + DAY * 100;
    rig.hub.set_inbox(
        agent,
        Inbox {
            settled: Some(Settled {
                at: Timestamp::from(now - DAY / 2),
                by: Settler::You,
            }),
            ..Inbox::default()
        },
    );
    tidy(&rig.hub, &rig.db, rig.root(), now);
    assert!(rig.has_files(agent));
}

#[test]
fn a_sub_agent_stays_as_long_as_the_one_that_started_it() {
    let rig = Rig::new();
    let lead = rig.agent("lead", None);
    let sub = rig.agent("sub", Some(lead));
    rig.tidy_after(100);
    assert!(rig.has_files(sub));
    rig.settle(lead);
    rig.tidy_after(100);
    assert!(!rig.has_files(sub));
}

#[test]
fn files_something_still_names_stay() {
    let rig = Rig::new();
    let names = ["queued", "forked", "task", "note", "old-note", "unread"];
    let [queued, forked, task, note, old_note, unread] = names.map(|name| rig.settled(name));
    let put_held = "INSERT INTO held (agent, record) VALUES (?1, ?2)";
    let put_earlier = "INSERT INTO earlier (agent, items) VALUES (?1, ?2)";

    // A message still queued for the agent itself.
    rig.store(put_held, [&queued.to_string(), &path_of(queued)]);
    // A fork that's in the sidebar, whose conversation came from it.
    let fork = rig.agent("fork", None);
    rig.store(put_held, [&fork.to_string(), "{}"]);
    rig.store(put_earlier, [&fork.to_string(), &path_of(forked)]);
    // Windows paths are escaped in JSON.
    rig.store(
        "INSERT INTO tasks (id, record) VALUES (?1, ?2)",
        ["task", &path_of(task).replace('/', r"\\")],
    );
    let put_note =
        "INSERT INTO note_versions (hash, project, note, record) VALUES (?1, 'p', 'n', ?2)";
    rig.store(put_note, ["first", &path_of(old_note)]);
    rig.store(put_note, ["second", &path_of(note)]);
    rig.store(
        "INSERT INTO note_heads (project, note, hash) VALUES ('p', ?1, ?2)",
        ["n", "second"],
    );
    // An agent that's held but shows nowhere, since its record is broken.
    rig.hub.apply([Change::Remove {
        key: EntityKey::Agent(unread),
    }]);
    rig.store(put_held, [&unread.to_string(), "{"]);

    rig.tidy_after(100);
    for (name, agent) in names
        .iter()
        .zip([queued, forked, task, note, old_note, unread])
    {
        // Only the note as it is now counts.
        assert_eq!(rig.has_files(agent), *name != "old-note", "{name}");
    }

    // Once the fork is gone from the sidebar too, both go.
    rig.settle(fork);
    rig.tidy_after(100);
    assert!(!rig.has_files(forked) && !rig.has_files(fork));
}

#[test]
fn an_agents_own_earlier_conversation_keeps_nothing() {
    let rig = Rig::new();
    let agent = rig.settled("agent");
    rig.store(
        "INSERT INTO earlier (agent, items) VALUES (?1, ?2)",
        [&format!("{agent}/left"), &path_of(agent)],
    );
    rig.tidy_after(100);
    assert!(!rig.has_files(agent));
}

#[test]
fn a_removal_that_a_stop_cut_short_goes_on_the_next_time() {
    let rig = Rig::new();
    let halfway = rig
        .root()
        .join(format!("{REMOVING}{}", AgentId::derive("a")));
    fs::create_dir_all(halfway.join("attachment")).unwrap();
    rig.keep_for(0);
    rig.tidy_after(0);
    assert!(!halfway.exists());
}
