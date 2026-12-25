// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The notification log, since [`crate::message::NOTICES_SINCE`]. Each
//! `maxd` keeps the alerts it raised about its own agents, the ones the
//! Mac shows and pushes to phones, the newest [`NOTICES_KEPT`]. A client
//! lists, marks read and clears them with [`crate::ClientMessage::Notices`],
//! and merges every device's list by time.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::clis::CliUpdateNotice;
use crate::disks::LowDisk;
use crate::ids::{AgentId, DeviceId};
use crate::model::DeviceRestart;
use crate::pulls::MergeWait;
use crate::time::Timestamp;

/// The most notices a device keeps. A new one past it drops the oldest.
pub const NOTICES_KEPT: u32 = 500;

/// What a notice was about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum NoticeKind {
    /// The agent asked you a question.
    Question,
    /// The agent asked for your permission.
    Permission,
    /// The agent needed some other input.
    Input,
    /// A prompt reported an error.
    Error,
    /// The agent finished a turn.
    Finished,
    /// The agent hit a usage limit.
    Limit,
    /// The usage limit reset and the agent went on.
    Resumed,
    /// A banked Codex reset expires soon. It's about an account, so the
    /// notice has no agent. Since [`crate::message::RESET_NOTICE_SINCE`].
    ResetExpiring,
    /// The agent posted an update while it keeps working, which the
    /// summary holds. Since [`crate::message::STATUSES_SINCE`]; an older
    /// client gets none from the log.
    Update,
    /// The agent asked you to do something, or an action it asked
    /// reminded you, which the summary names. Since
    /// [`crate::message::ACTIONS_SINCE`], as the two below; an older
    /// client gets none of them from the log.
    Action,
    /// A required action nobody did closed by itself.
    ActionExpired,
    /// An optional action nobody did ended, and its agent took its
    /// fallback.
    ActionFellBack,
    /// A forge's run waits on your review. It's about no agent: the title
    /// names the repository and the summary the run and its environment.
    /// Since [`crate::message::RUN_GATES_SINCE`]; an older client gets none
    /// from the log.
    RunGate,
    /// A restart of the device cut agents off: the ones that were working,
    /// or waiting on you, when it went down. It's about no agent: the title
    /// names the device, the summary says what became of them, and
    /// [`Notice::restart`] lists them. Since
    /// [`crate::message::RESTART_NOTICES_SINCE`]; an older client gets none
    /// from the log.
    Restart,
    /// An update of an agent CLI brought new models, or an automatic one
    /// failed. It's about no agent: the title names the CLI and the device,
    /// the summary says what happened, and [`Notice::cli_update`] holds the
    /// details. Since [`crate::message::CLI_UPDATES_SINCE`]; an older client
    /// gets none from the log.
    CliUpdate,
    /// The device cleaned up after finished work, or found enough of it to
    /// say so. It's about no agent: the title names the device and the
    /// summary says what. Since [`crate::message::CLEAN_UP_SINCE`]; an older
    /// client gets none from the log.
    CleanUp,
    /// A disk of the device runs short of room. It's about no agent: the
    /// title names the device, the summary says how much is left, and
    /// [`Notice::disk`] holds the details. A disk has one at a time, which
    /// goes once there's room again. Since
    /// [`crate::message::LOW_DISKS_SINCE`]; an older client gets none from
    /// the log.
    LowDisk,
    /// New commits arrived on a PR you had its forge merge by itself, so it
    /// waits for another yes. It's about no agent: the title names the PR,
    /// the summary says what happened, and [`Notice::merge_wait`] holds the
    /// details. Since [`crate::message::MERGE_WAIT_SINCE`]; an older client
    /// gets none from the log.
    MergeWait,
}

/// One alert a device raised.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Notice {
    /// Its number on its device, newer ones higher.
    pub id: u32,
    /// The device that raised it.
    pub device: DeviceId,
    /// The agent it was about, which may be gone since, or none for a
    /// notice about an account or a run, which only a client from
    /// [`crate::message::RESET_NOTICE_SINCE`] gets.
    pub agent: Option<AgentId>,
    /// What it was about.
    pub kind: NoticeKind,
    /// The agent's title then, or the account's name.
    pub title: String,
    /// The agent's project then, if it had one.
    pub project: Option<String>,
    /// What the prompt said, for a prompt that said something.
    pub summary: Option<String>,
    /// When it was raised.
    pub at: Timestamp,
    /// When you read it, or none while it's unread.
    pub read_at: Option<Timestamp>,
    /// The agents a restart cut off, for a [`NoticeKind::Restart`], so its
    /// row opens the list of them. None for any other notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub restart: Option<DeviceRestart>,
    /// Which CLI updated to what, for a [`NoticeKind::CliUpdate`], so its
    /// row can say it in your language. None for any other notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub cli_update: Option<CliUpdateNotice>,
    /// The disk and how short of room it was then, for a
    /// [`NoticeKind::LowDisk`], so its row can say it in your language.
    /// None for any other notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub disk: Option<LowDisk>,
    /// The PR that waits for another yes, for a [`NoticeKind::MergeWait`],
    /// so its row can say it in your language and open the PR. None for any
    /// other notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub merge_wait: Option<MergeWait>,
}

/// What [`crate::ClientMessage::Notices`] asks of a device's log.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NoticeCall {
    /// The newest notices, at most `limit`. The outcome is
    /// [`crate::message::ActionOutcome::Notices`].
    List {
        /// How many to send.
        limit: u32,
    },
    /// Marks the agent's notices read, or every notice when there's no
    /// agent.
    Read {
        /// The agent you opened.
        agent: Option<AgentId>,
    },
    /// Forgets every notice.
    Clear,
}

/// A page of a log, newest first.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct NoticePage {
    /// The newest notices.
    pub notices: Vec<Notice>,
    /// How many the log holds, these included.
    pub total: u32,
    /// How many of those are unread.
    pub unread: u32,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::ids::IdempotencyKey;
    use crate::message::{ActionOutcome, NOTICES_SINCE};
    use crate::ClientMessage;

    const KEY: &str = "0199a7c2-0000-7000-8000-00000000000a";
    const DEVICE: &str = "0199a7c2-0000-7000-8000-000000000007";
    const AGENT: &str = "0199a7c2-0000-7000-8000-0000000000a1";

    #[test]
    fn notice_calls_read_back_and_wait_for_their_version() {
        let key: IdempotencyKey = KEY.parse().unwrap();
        let device: DeviceId = DEVICE.parse().unwrap();
        let calls = [
            (
                NoticeCall::List { limit: 20 },
                json!({"kind": "list", "limit": 20}),
            ),
            (
                NoticeCall::Read {
                    agent: Some(AGENT.parse().unwrap()),
                },
                json!({"kind": "read", "agent": AGENT}),
            ),
            (
                NoticeCall::Read { agent: None },
                json!({"kind": "read", "agent": null}),
            ),
            (NoticeCall::Clear, json!({"kind": "clear"})),
        ];
        for (call, wire) in calls {
            let message = ClientMessage::Notices { key, device, call };
            let mut whole = json!({"type": "notices", "key": KEY, "device": DEVICE});
            whole.as_object_mut().unwrap().insert("call".into(), wire);
            assert_eq!(serde_json::to_value(&message).unwrap(), whole);
            assert_eq!(
                serde_json::from_value::<ClientMessage>(whole).unwrap(),
                message
            );
            assert_eq!(message.since(), NOTICES_SINCE);
            assert!(!message.reaches(Some(48)), "an older maxd never gets it");
            assert!(message.reaches(Some(49)));
            assert_eq!(message.action_key(), Some(key));
        }
    }

    #[test]
    fn a_page_reads_back() {
        let outcome = ActionOutcome::Notices {
            page: NoticePage {
                notices: vec![Notice {
                    id: 7,
                    device: DEVICE.parse().unwrap(),
                    agent: Some(AGENT.parse().unwrap()),
                    kind: NoticeKind::Question,
                    title: "Fix the login".into(),
                    project: Some("example-app".into()),
                    summary: Some("Which branch?".into()),
                    at: Timestamp(1_000),
                    read_at: None,
                    restart: None,
                    cli_update: None,
                    disk: None,
                    merge_wait: None,
                }],
                total: 3,
                unread: 1,
            },
        };
        let wire = json!({
            "status": "notices",
            "page": {
                "notices": [{
                    "id": 7,
                    "device": DEVICE,
                    "agent": AGENT,
                    "kind": "question",
                    "title": "Fix the login",
                    "project": "example-app",
                    "summary": "Which branch?",
                    "at": 1000,
                    "read_at": null,
                }],
                "total": 3,
                "unread": 1,
            },
        });
        assert_eq!(serde_json::to_value(&outcome).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<ActionOutcome>(wire).unwrap(),
            outcome
        );
    }

    #[test]
    fn a_notice_about_an_account_has_no_agent() {
        let notice = Notice {
            id: 8,
            device: DEVICE.parse().unwrap(),
            agent: None,
            kind: NoticeKind::ResetExpiring,
            title: "Personal".into(),
            project: None,
            summary: None,
            at: Timestamp(2_000),
            read_at: None,
            restart: None,
            cli_update: None,
            disk: None,
            merge_wait: None,
        };
        let wire = serde_json::to_value(&notice).unwrap();
        assert_eq!(wire["agent"], json!(null));
        assert_eq!(wire["kind"], json!("reset_expiring"));
        assert!(wire.get("restart").is_none());
        assert_eq!(serde_json::from_value::<Notice>(wire).unwrap(), notice);
    }

    #[test]
    fn a_restart_notice_lists_the_agents_it_cut_off() {
        let restart = DeviceRestart {
            boot_id: crate::ids::BootId("b2".into()),
            at: Timestamp(3_000),
            resumed: vec![AGENT.parse().unwrap()],
            stopped: Vec::new(),
        };
        let notice = Notice {
            id: 9,
            device: DEVICE.parse().unwrap(),
            agent: None,
            kind: NoticeKind::Restart,
            title: "studio-mac".into(),
            project: None,
            summary: Some("Restarted while an agent was busy. It carries on.".into()),
            at: Timestamp(3_000),
            read_at: None,
            restart: Some(restart),
            cli_update: None,
            disk: None,
            merge_wait: None,
        };
        let wire = serde_json::to_value(&notice).unwrap();
        assert_eq!(wire["kind"], json!("restart"));
        assert_eq!(wire["restart"]["resumed"], json!([AGENT]));
        assert_eq!(serde_json::from_value::<Notice>(wire).unwrap(), notice);
    }
    #[test]
    fn a_cli_update_notice_names_the_version_and_its_models() {
        let mut notice = Notice {
            id: 10,
            device: DEVICE.parse().unwrap(),
            agent: None,
            kind: NoticeKind::CliUpdate,
            title: "Claude on studio-mac".into(),
            project: None,
            summary: Some("Updated to 2.1.358, with Opus 5.6.".into()),
            at: Timestamp(4_000),
            read_at: None,
            restart: None,
            cli_update: Some(CliUpdateNotice {
                tool: crate::model::Tool::Claude,
                version: "2.1.358".into(),
                new_models: vec!["Opus 5.6".into()],
                failed: None,
            }),
            disk: None,
            merge_wait: None,
        };
        let wire = serde_json::to_value(&notice).unwrap();
        assert_eq!(wire["kind"], json!("cli_update"));
        assert_eq!(
            wire["cli_update"],
            json!({ "tool": "claude", "version": "2.1.358", "new_models": ["Opus 5.6"] })
        );
        assert_eq!(serde_json::from_value::<Notice>(wire).unwrap(), notice);

        notice.cli_update = Some(CliUpdateNotice {
            tool: crate::model::Tool::Codex,
            version: "0.180.0".into(),
            new_models: Vec::new(),
            failed: Some("The download didn't match its checksum".into()),
        });
        let wire = serde_json::to_value(&notice).unwrap();
        assert_eq!(
            wire["cli_update"],
            json!({
                "tool": "codex",
                "version": "0.180.0",
                "failed": "The download didn't match its checksum",
            })
        );
        assert_eq!(serde_json::from_value::<Notice>(wire).unwrap(), notice);
    }
}
