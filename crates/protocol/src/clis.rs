// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Keeping the agent CLIs current, since
//! [`crate::message::CLI_UPDATES_SINCE`]: whether a device updates each by
//! itself, the versions you took back, which version an agent's CLI runs,
//! and what a notice about an update says.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::model::Tool;

/// An agent on an old CLI moves to the new one after 10 idle minutes unless
/// you pick otherwise.
pub const DEFAULT_RESTART_IDLE_MINUTES: u16 = 10;

fn default_restart_idle_minutes() -> u16 {
    DEFAULT_RESTART_IDLE_MINUTES
}

/// How a device keeps its agent CLIs current, on the device itself and in
/// the container workspaces MaxHQ made there. Cursor's has no mode, since
/// it updates itself.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CliUpdates {
    /// How Claude Code updates.
    #[serde(default)]
    pub claude: CliUpdateMode,
    /// How the Codex CLI updates.
    #[serde(default)]
    pub codex: CliUpdateMode,
    /// Minutes an agent whose CLI runs an older version than the device has
    /// sits idle before `maxd` stops that CLI, so its next message starts
    /// the new one, or 0 to leave it until you restart it. An agent with a
    /// turn, a prompt or a job of its own running keeps its CLI.
    #[serde(default = "default_restart_idle_minutes")]
    pub restart_idle_minutes: u16,
    /// The versions you rolled back from, at most one for each CLI, which
    /// automatic updates leave out. The next version installs as usual.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<SkippedVersion>,
}

impl Default for CliUpdates {
    fn default() -> Self {
        Self {
            claude: CliUpdateMode::default(),
            codex: CliUpdateMode::default(),
            restart_idle_minutes: DEFAULT_RESTART_IDLE_MINUTES,
            skipped: Vec::new(),
        }
    }
}

impl CliUpdates {
    /// The CLIs with a mode, in the order they're listed.
    const TOOLS: [Tool; 2] = [Tool::Claude, Tool::Codex];

    /// Whether they're the defaults, so they're left out on the wire.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// How `tool` updates, or none for Cursor's CLI, which has no mode.
    #[must_use]
    pub fn mode(&self, tool: Tool) -> Option<CliUpdateMode> {
        match tool {
            Tool::Claude => Some(self.claude),
            Tool::Codex => Some(self.codex),
            Tool::Cursor => None,
        }
    }

    /// Whether you rolled `tool` back from `version`, so it doesn't install
    /// by itself again.
    #[must_use]
    pub fn skips(&self, tool: Tool, version: &str) -> bool {
        self.skipped
            .iter()
            .any(|skipped| skipped.tool == tool && skipped.version == version)
    }

    /// Has automatic updates leave out `version` of `tool`, in place of the
    /// one they left out before: that one is older, so it never comes up
    /// again.
    pub fn skip(&mut self, tool: Tool, version: String) {
        self.skipped.retain(|skipped| skipped.tool != tool);
        self.skipped.push(SkippedVersion { tool, version });
    }

    /// The CLIs MaxHQ may update, as
    /// [`crate::model::DeviceSettings::tool_updates`] lists them for a
    /// client from before the modes: each whose mode isn't Off.
    #[must_use]
    pub fn ticked(&self) -> Vec<Tool> {
        Self::TOOLS
            .into_iter()
            .filter(|tool| {
                self.mode(*tool)
                    .is_some_and(|mode| mode != CliUpdateMode::Off)
            })
            .collect()
    }

    /// Takes the CLIs a client from before the modes ticked. Unticking one
    /// turns it off. Ticking one that was off has it ask, which is what a
    /// tick meant there. One that stays ticked keeps its mode.
    pub fn take_ticks(&mut self, ticked: &[Tool]) {
        for (tool, mode) in [
            (Tool::Claude, &mut self.claude),
            (Tool::Codex, &mut self.codex),
        ] {
            *mode = match (ticked.contains(&tool), *mode) {
                (false, _) => CliUpdateMode::Off,
                (true, CliUpdateMode::Off) => CliUpdateMode::Ask,
                (true, kept) => kept,
            };
        }
    }
}

/// How a device updates one agent CLI.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum CliUpdateMode {
    /// It installs each new version by itself.
    #[default]
    Automatic,
    /// It shows when a new version is out, and installs it when you press
    /// Update.
    Ask,
    /// MaxHQ doesn't update it.
    Off,
}

/// A version of a CLI that automatic updates leave out.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
pub struct SkippedVersion {
    /// The CLI.
    pub tool: Tool,
    /// The version, as [`crate::state::ToolInfo::version`] gives it.
    pub version: String,
}

/// Another copy of a CLI on a device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ToolCopy {
    /// The binary's path.
    pub path: String,
    /// Its version, when it answered.
    pub version: Option<String>,
}

/// The CLI an agent runs on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentCli {
    /// The version it reported when it started.
    pub version: String,
    /// The version installed where the agent runs, when that's newer. The
    /// agent moves to it once its CLI starts again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub newer: Option<String>,
    /// What keeps the CLI running though the agent sat idle past the time
    /// after which `maxd` stops it, to free its memory or to move the agent
    /// to `newer`. None while it isn't due.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_by: Option<CliKeeper>,
}

/// What keeps an idle agent's CLI running past its time.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CliKeeper {
    /// A turn that has gone on without a word for that long.
    Turn,
    /// A prompt or a card that waits on you.
    Prompt,
    /// A sub-agent that works.
    SubAgent,
    /// A command or monitor the agent left running in the background, such
    /// as a dev server, which would end with the CLI.
    Command,
    /// A wakeup or cron job the agent set, which only the running CLI
    /// starts.
    Schedule,
    /// A message or action on its way to the agent.
    Message,
    /// You look at the agent. It keeps a CLI only from the stop that frees
    /// memory.
    Viewer,
    /// Anything else, which `maxd`'s log names.
    Other,
}

/// What a [`crate::notices::NoticeKind::CliUpdate`] is about: an update
/// that brought new models, or an automatic one that failed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CliUpdateNotice {
    /// The CLI.
    pub tool: Tool,
    /// The version it updated to, or tried to.
    pub version: String,
    /// The names of the models the update brought, newest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub new_models: Vec<String>,
    /// Why the update failed, or none when it went through.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<String>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::ids::{DeviceId, IdempotencyKey, WorkspaceId};
    use crate::message::{ToolTarget, CLI_UPDATES_SINCE};
    use crate::model::{DeviceSettingChange, DeviceSettings};
    use crate::state::ToolPlace;
    use crate::ClientMessage;

    /// Settings as a `maxd` from before the modes stored them.
    fn old_settings(ticked: &[Tool]) -> DeviceSettings {
        serde_json::from_value(json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
            "tool_updates": ticked,
        }))
        .unwrap()
    }

    #[test]
    fn clis_update_by_themselves_until_you_pick_otherwise() {
        let mut settings = old_settings(&[]);
        assert_eq!(settings.cli_updates, CliUpdates::default());
        assert_eq!(settings.cli_updates.claude, CliUpdateMode::Automatic);
        assert_eq!(settings.cli_updates.codex, CliUpdateMode::Automatic);
        assert_eq!(settings.cli_updates.mode(Tool::Cursor), None);
        assert_eq!(settings.cli_updates.restart_idle_minutes, 10);
        assert!(serde_json::to_value(&settings)
            .unwrap()
            .get("cli_updates")
            .is_none());
        // Reading an older device's settings leaves its ticks as they are,
        // and `maxd` brings its own in line when it loads them.
        assert!(settings.tool_updates.is_empty());
        settings.normalize_tool_updates();
        assert_eq!(settings.tool_updates, [Tool::Claude, Tool::Codex]);
    }

    #[test]
    fn the_modes_read_back_and_wait_for_their_version() {
        let settings = old_settings(&[]);
        let change = DeviceSettingChange::CliUpdates {
            value: CliUpdates {
                claude: CliUpdateMode::Ask,
                codex: CliUpdateMode::Off,
                restart_idle_minutes: 0,
                skipped: vec![SkippedVersion {
                    tool: Tool::Claude,
                    version: "2.1.358".into(),
                }],
            },
        };
        let wire = json!({
            "field": "cli_updates",
            "value": {
                "claude": "ask",
                "codex": "off",
                "restart_idle_minutes": 0,
                "skipped": [{ "tool": "claude", "version": "2.1.358" }],
            },
        });
        assert_eq!(serde_json::to_value(&change).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<DeviceSettingChange>(wire).unwrap(),
            change
        );
        assert_eq!(change.since(), CLI_UPDATES_SINCE);
        let mut changed = settings.clone();
        changed.change(change.clone());
        assert_eq!(changed.tool_updates, [Tool::Claude]);
        let kept: DeviceSettings =
            serde_json::from_value(serde_json::to_value(&changed).unwrap()).unwrap();
        assert_eq!(kept, changed);
        // A client that saves both sends the modes last, so they win.
        assert_eq!(
            changed.changes_from(Some(&settings)),
            [
                DeviceSettingChange::ToolUpdates {
                    value: vec![Tool::Claude]
                },
                change
            ]
        );
    }

    #[test]
    fn a_client_that_changes_only_the_modes_sends_only_them() {
        let mut shown = old_settings(&[]);
        shown.normalize_tool_updates();
        let mut saved = shown.clone();
        saved.cli_updates.codex = CliUpdateMode::Off;
        let changes = saved.changes_from(Some(&shown));
        assert!(
            matches!(changes[..], [DeviceSettingChange::CliUpdates { .. }]),
            "{changes:?}"
        );
        for change in changes {
            shown.change(change);
        }
        assert_eq!(shown.tool_updates, [Tool::Claude]);
    }

    #[test]
    fn an_older_clients_ticks_map_to_modes() {
        let mut settings = old_settings(&[]);
        settings.normalize_tool_updates();
        let tick = |settings: &mut DeviceSettings, value: &[Tool]| {
            settings.change(DeviceSettingChange::ToolUpdates {
                value: value.to_vec(),
            });
        };
        // Unticking Codex turns it off, and leaves Claude Code as it was.
        tick(&mut settings, &[Tool::Claude]);
        assert_eq!(settings.cli_updates.claude, CliUpdateMode::Automatic);
        assert_eq!(settings.cli_updates.codex, CliUpdateMode::Off);
        assert_eq!(settings.tool_updates, [Tool::Claude]);
        // Ticking it again has it ask.
        tick(&mut settings, &[Tool::Codex, Tool::Claude]);
        assert_eq!(settings.cli_updates.claude, CliUpdateMode::Automatic);
        assert_eq!(settings.cli_updates.codex, CliUpdateMode::Ask);
        assert_eq!(settings.tool_updates, [Tool::Claude, Tool::Codex]);
        // Cursor's CLI has no mode, so its tick does nothing.
        tick(&mut settings, &[Tool::Cursor]);
        assert_eq!(settings.cli_updates.claude, CliUpdateMode::Off);
        assert!(settings.tool_updates.is_empty());
        assert_eq!(
            DeviceSettingChange::ToolUpdates { value: Vec::new() }.since(),
            26,
            "an older maxd still takes the ticks"
        );
    }

    #[test]
    fn rolling_back_again_skips_only_the_last_version() {
        let mut updates = CliUpdates::default();
        updates.skip(Tool::Claude, "2.1.357".into());
        updates.skip(Tool::Codex, "0.180.0".into());
        updates.skip(Tool::Claude, "2.1.358".into());
        assert!(updates.skips(Tool::Claude, "2.1.358"));
        assert!(!updates.skips(Tool::Claude, "2.1.357"));
        assert!(!updates.skips(Tool::Codex, "2.1.358"));
        assert!(updates.skips(Tool::Codex, "0.180.0"));
        assert_eq!(updates.skipped.len(), 2);
    }

    #[test]
    fn checking_and_rolling_back_wait_for_their_version() {
        let key: IdempotencyKey = "0199a7c2-0000-7000-8000-00000000000a".parse().unwrap();
        let workspace = WorkspaceId::derive("ws");
        for (message, wire) in [
            (
                ClientMessage::CheckTools { key },
                json!({ "type": "check_tools", "key": key }),
            ),
            (
                ClientMessage::RollBackTool {
                    key,
                    target: ToolTarget {
                        tool: Tool::Codex,
                        place: ToolPlace::Workspace { workspace },
                    },
                },
                json!({
                    "type": "roll_back_tool",
                    "key": key,
                    "target": {
                        "tool": "codex",
                        "place": { "type": "workspace", "workspace": workspace },
                    },
                }),
            ),
        ] {
            assert_eq!(serde_json::to_value(&message).unwrap(), wire);
            assert_eq!(
                serde_json::from_value::<ClientMessage>(wire).unwrap(),
                message
            );
            assert_eq!(message.since(), CLI_UPDATES_SINCE);
            assert!(!message.reaches(Some(CLI_UPDATES_SINCE - 1)));
            assert!(message.reaches(Some(CLI_UPDATES_SINCE)));
            assert_eq!(message.action_key(), Some(key));
        }
        const { assert!(CLI_UPDATES_SINCE <= crate::PROTOCOL_VERSION) };
    }
}
