// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which version each agent's CLI runs, and moving agents on to a newer
//! one. An update never touches a CLI that runs: Claude Code keeps the
//! binary it started with, and so does a Codex app-server. So an agent says
//! which version it runs beside the one installed since, and an idle one
//! lets its old CLI go after the time the device's settings give. Its next
//! message starts the new one on the same session. Nothing in the middle of
//! something is let go, but a pane you look at doesn't hold it up. Restart
//! CLI now moves an agent at once.
//!
//! What's installed comes from [`crate::tools`], through the hub.

use std::collections::HashMap;

use maxhq_core::cli_versions;
use maxhq_protocol::clis::AgentCli;
use maxhq_protocol::ids::{AgentId, SessionId, WorkspaceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{DeviceSettingChange, Tool, Vendor};
use maxhq_protocol::state::{Entity, EntityKey, ToolPlace};
use maxhq_protocol::time::Timestamp;
use tracing::{info, warn};

use super::held::ServerKey;
use super::idle::past;
use super::{Input, Manager, Sessions};

/// The version of each CLI installed on this device, and in each container
/// workspace here.
pub(super) type Installed = HashMap<(Tool, Option<WorkspaceId>), String>;

/// The CLI a vendor's agents run on. An agent you added yourself brings its
/// own.
pub(super) fn tool_of(vendor: Vendor) -> Option<Tool> {
    match vendor {
        Vendor::Claude => Some(Tool::Claude),
        Vendor::Codex => Some(Tool::Codex),
        Vendor::Cursor => Some(Tool::Cursor),
        Vendor::Acp => None,
    }
}

impl crate::tools::Follower for Sessions {
    fn installed(&self) {
        let _ = self.tx.send(Input::ClisInstalled);
    }

    fn skip(&self, tool: Tool, version: String) {
        let _ = self.tx.send(Input::SkipCli { tool, version });
    }
}

impl Manager {
    /// Reads which CLI versions are installed now, and shows each agent
    /// whose own is older the newer one.
    pub(super) fn follow_clis(&mut self) {
        let Some(Entity::DeviceTools(found)) = self.hub.get(&EntityKey::DeviceTools(self.device))
        else {
            return;
        };
        self.installed = found
            .tools
            .into_iter()
            .filter_map(|info| {
                let place = match info.place {
                    ToolPlace::Host => None,
                    ToolPlace::Workspace { workspace } => Some(workspace),
                };
                Some(((info.tool()?, place), info.version?))
            })
            .collect();
        let leads: Vec<AgentId> = self.held.keys().copied().collect();
        for lead in leads {
            self.show_cli(lead);
        }
    }

    /// Takes the version a holder's CLI said it is. It's stored with the
    /// holder, since an app-server says it only to the first `maxd` that
    /// connects.
    pub(super) fn cli_up(&mut self, session: SessionId, version: String) {
        let Some(hold) = self.holds.get_mut(&session) else {
            return;
        };
        if hold.record.cli.as_ref() != Some(&version) {
            hold.record.cli = Some(version);
            let record = hold.record.clone();
            self.store_holder(session, &record);
        }
        for lead in self.leads_of(session) {
            self.show_cli(lead);
        }
    }

    /// Publishes an agent whose CLI's version, the newer one installed or
    /// what keeps it running changed.
    pub(super) fn show_cli(&mut self, lead: AgentId) {
        if self.note_cli(lead) {
            self.mark_dirty(lead);
            self.publish(lead);
        }
    }

    /// Puts what's known of an agent's CLI on the agent, and says whether
    /// that changed anything.
    pub(super) fn note_cli(&mut self, lead: AgentId) -> bool {
        let cli = self.cli_now(lead).map(Box::new);
        match self.held.get_mut(&lead) {
            Some(held) if held.agent.cli != cli => {
                held.agent.cli = cli;
                true
            }
            _ => false,
        }
    }

    /// The CLI that runs an agent, or none while none does or it hasn't said
    /// which version it is.
    fn cli_now(&self, lead: AgentId) -> Option<AgentCli> {
        let held = self.held.get(&lead).filter(|held| !held.released)?;
        let record = &self.holds.get(&self.session_of(held)?)?.record;
        let version = record.cli.clone()?;
        let newer = self
            .installed_for(record.vendor, record.workspace)
            .filter(|installed| cli_versions::is_newer(installed, &version))
            .cloned();
        Some(AgentCli {
            version,
            newer,
            kept_by: self.idle.keeper(lead),
        })
    }

    /// The version of a vendor's CLI installed in `workspace`, or on this
    /// device.
    fn installed_for(&self, vendor: Vendor, workspace: Option<WorkspaceId>) -> Option<&String> {
        self.installed.get(&(tool_of(vendor)?, workspace))
    }

    /// Whether a holder's CLI is older than the one installed where it runs.
    pub(super) fn runs_old_cli(&self, session: SessionId) -> bool {
        let Some(hold) = self.holds.get(&session) else {
            return false;
        };
        let record = &hold.record;
        let Some(installed) = self.installed_for(record.vendor, record.workspace) else {
            return false;
        };
        match &record.cli {
            Some(version) => cli_versions::is_newer(installed, version),
            // An app-server past its handshake that didn't say was started
            // by a `maxd` from before it stored the version, so it's older.
            None => record.vendor == Vendor::Codex && hold.handshake_by.is_none(),
        }
    }

    /// Stops each Codex app-server that's older than the Codex installed
    /// where it runs, once every thread on it has been idle for `after`
    /// milliseconds or was let go.
    pub(super) fn release_old_servers(&mut self, after: Option<u64>, now: Timestamp) {
        if after.is_none() {
            return;
        }
        let keys: Vec<ServerKey> = self.servers.keys().copied().collect();
        for key in keys {
            let Some(session) = self.old_server(key) else {
                continue;
            };
            let idle = self.codex_leads(key).iter().all(|lead| {
                self.held.get(lead).is_some_and(|held| {
                    let active = held.agent.last_activity_at;
                    self.rests(held)
                        || (self.running_hold(*lead) == Some(session)
                            && past(self.idle.used_at(*lead, active), after, now)
                            && !self.in_use(*lead, session))
                })
            });
            if idle {
                info!(%session, "an idle Codex app-server is older than the Codex installed");
                self.release_server(key, session);
            }
        }
    }

    /// The holder of an app-server that's older than the Codex installed and
    /// that could stop now, as far as the app-server itself goes.
    fn old_server(&self, key: ServerKey) -> Option<SessionId> {
        let session = self.servers.get(&key)?.session?;
        let reachable = key.workspace.is_none_or(|guest| self.link_up(guest));
        let stops = reachable
            && self.server_runs(session)
            && self.runs_old_cli(session)
            && !self.codex_leads(key).is_empty()
            && self.server_idle(key, session);
        stops.then_some(session)
    }

    /// Has automatic updates leave out `version` of `tool`, which you rolled
    /// back from.
    pub(super) fn skip_cli(&mut self, tool: Tool, version: String) {
        let mut value = self.device_settings().cli_updates;
        value.skip(tool, version);
        let changes = vec![DeviceSettingChange::CliUpdates { value }];
        if let ActionOutcome::Refused { reason } = self.update_settings(self.device, changes) {
            warn!(?tool, reason, "couldn't store the version to skip");
        }
    }
}
