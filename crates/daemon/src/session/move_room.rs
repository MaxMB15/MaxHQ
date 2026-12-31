// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What this device says about itself for an agent that moves here: free
//! memory and disk, how busy its CPUs are, its system, and whether the
//! vendor's CLI, the login and the agent's project are here. A CLI or a
//! login that's missing refuses the move with what to do; too little room
//! is a warning the card shows, by this device's own limits.

use std::path::PathBuf;

use futures::future::BoxFuture;
use maxhq_core::moving;
use maxhq_protocol::agents::{MoveCheck, MoveRoom};
use maxhq_protocol::ids::{DeviceId, ProjectId, WorkspaceId};
use maxhq_protocol::message::{ActionOutcome, HostLoad};
use maxhq_protocol::model::{Account, LoginKind, Tool, Vendor};
use maxhq_protocol::state::{Entity, EntityKey, ToolInfo, ToolPlace};
use maxhq_protocol::work::WorkLanding;

use super::move_agent::Done;
use super::Manager;

/// Reads how much room this device has left.
pub trait Gauge: Send + Sync + 'static {
    /// Its free memory and how busy its CPUs are.
    fn load(&self) -> BoxFuture<'static, HostLoad>;
    /// The bytes free on the disk `folder` is on, or none when that can't
    /// be read.
    fn disk_free(&self, folder: PathBuf) -> BoxFuture<'static, Option<u64>>;
}

/// This device's own readings.
pub struct SystemGauge;

impl Gauge for SystemGauge {
    fn load(&self) -> BoxFuture<'static, HostLoad> {
        Box::pin(crate::diagnostics::load::read())
    }

    fn disk_free(&self, folder: PathBuf) -> BoxFuture<'static, Option<u64>> {
        Box::pin(async move {
            tokio::task::spawn_blocking(move || maxhq_os::disk::free_space(&folder).ok())
                .await
                .ok()
                .flatten()
        })
    }
}

/// What the manager knows of the tools an agent that moves here needs.
pub(super) struct Tools {
    /// Whether the vendor's CLI is here, or none when that isn't known.
    pub(super) cli: Option<bool>,
    /// Whether the account is signed in, or none when that isn't known.
    pub(super) signed_in: Option<bool>,
}

impl Manager {
    /// The tools an agent under `account` finds here, in the container
    /// `guest` or on the device itself, or why it can't run here and what
    /// to do about it.
    pub(super) fn tools_here(
        &self,
        account: &Account,
        guest: Option<WorkspaceId>,
    ) -> Result<Tools, String> {
        let cli = self.cli_here(account.vendor, guest);
        if cli == Some(false) {
            return Err(format!(
                "{}'s CLI isn't installed on that device. The user can install it in MaxHQ's \
                 Settings, on that device's page under Agent CLIs.",
                account.vendor.name()
            ));
        }
        let signed_in = still_signed_in(account)?;
        Ok(Tools { cli, signed_in })
    }

    /// The tools it finds in a container that's made for it, which comes with
    /// each vendor's CLI. An agent you added yourself brings its own.
    pub(super) fn tools_in_new(&self, account: &Account) -> Result<Tools, String> {
        Ok(Tools {
            cli: (account.vendor != Vendor::Acp).then_some(true),
            signed_in: still_signed_in(account)?,
        })
    }

    /// Whether the container `guest` is known to have no CLI of the
    /// vendor's: a look at it found others. One that's down lists nothing.
    pub(super) fn guest_lacks(&self, vendor: Vendor, guest: WorkspaceId) -> bool {
        let Some(Entity::DeviceTools(found)) = self.hub.get(&EntityKey::DeviceTools(self.device))
        else {
            return false;
        };
        let place = ToolPlace::Workspace { workspace: guest };
        let there: Vec<Tool> = (found.tools.iter())
            .filter(|info| info.place == place && info.version.is_some())
            .filter_map(ToolInfo::tool)
            .collect();
        let wanted = super::clis::tool_of(vendor);
        !there.is_empty() && wanted.is_some_and(|tool| !there.contains(&tool))
    }

    /// Whether the vendor's CLI is in the container `guest` or on this
    /// device. None before the first look at what's installed, and for one
    /// that look doesn't cover.
    fn cli_here(&self, vendor: Vendor, guest: Option<WorkspaceId>) -> Option<bool> {
        let tool = super::clis::tool_of(vendor)?;
        let Some(Entity::DeviceTools(found)) = self.hub.get(&EntityKey::DeviceTools(self.device))
        else {
            return None;
        };
        let place = guest.map_or(ToolPlace::Host, |workspace| ToolPlace::Workspace {
            workspace,
        });
        let found = found
            .tools
            .iter()
            .find(|info| info.tool() == Some(tool) && info.place == place);
        match (found, guest) {
            (Some(info), _) if info.version.is_some() => Some(true),
            // One that's there but didn't answer isn't known to run.
            (Some(info), _) if info.path.is_some() => None,
            // A container that's down lists nothing.
            (_, Some(_)) => None,
            _ => Some(false),
        }
    }

    /// Answers a check with `check`, once this device's load and disk are
    /// read and it's known where the agent's work would land. `folder` is
    /// where the agent would run, or none in a container, and `project` the
    /// one the agent works in.
    pub(super) fn add_room(
        &self,
        mut check: MoveCheck,
        tools: &Tools,
        folder: Option<PathBuf>,
        project: Option<ProjectId>,
        landing: impl Future<Output = Option<Box<WorkLanding>>> + Send + 'static,
        done: Done,
    ) {
        let gauge = self.gauge.clone();
        let limits = self.device_settings().move_limits.in_range();
        // A checkout of a project with no remote is another project here, so
        // what was made for this one counts as it.
        let there = project.map(|project| {
            self.project_in(check.workspace) == Some(project)
                || self.makes.made_for(check.workspace) == Some(project)
        });
        let (cli, signed_in) = (tools.cli, tools.signed_in);
        tokio::spawn(async move {
            let disk = async {
                match folder {
                    Some(folder) => gauge.disk_free(folder).await,
                    None => None,
                }
            };
            let (load, disk_free, landing) = tokio::join!(gauge.load(), disk, landing);
            let mut room = MoveRoom {
                mem_available: load.mem_available,
                mem_total: load.mem_total,
                cpu_percent: load.cpu_util.map(percent),
                cpu_count: load.cpu_count,
                disk_free,
                os: std::env::consts::OS.to_owned(),
                arch: std::env::consts::ARCH.to_owned(),
                cli,
                signed_in,
                project: there,
                short: Vec::new(),
                limits,
            };
            room.short = moving::shorts(&room);
            check.room = Some(room);
            check.work = landing;
            let _ = done.send(ActionOutcome::Checked {
                check: Box::new(check),
            });
        });
    }

    /// The devices this one links to, by the names you gave them.
    pub(super) fn linked_devices(&self) -> Vec<(DeviceId, String)> {
        let book = self.db.peer_book().ok().flatten().unwrap_or_default();
        book.peers
            .into_iter()
            .filter(|peer| peer.device != self.device)
            .map(|peer| (peer.device, peer.name))
            .collect()
    }
}

/// A share from 0 to 1 in whole percent.
pub(super) fn percent(share: f32) -> u8 {
    // The share is clamped, so the percent fits.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let percent = (share.clamp(0.0, 1.0) * 100.0).round() as u8;
    percent
}

/// Whether an account is signed in, or none when nothing looked yet. One
/// that's signed out can't run an agent, with what to do about it.
fn still_signed_in(account: &Account) -> Result<Option<bool>, String> {
    let signed_in = signed_in(account);
    if signed_in == Some(false) {
        return Err(format!(
            "{} \"{}\" is signed out on that device. The user can sign in again in MaxHQ's \
             Settings, under Accounts.",
            account.vendor.name(),
            account.label
        ));
    }
    Ok(signed_in)
}

/// Whether an account is signed in, as its last usage check found, or none
/// when nothing looked yet. A token or key MaxHQ stores counts as signed
/// in, since the start checked that it's there.
fn signed_in(account: &Account) -> Option<bool> {
    let failed = account.usage_failure.as_ref().filter(|failure| {
        let newer = |usage: &maxhq_protocol::model::Usage| failure.at > usage.checked_at;
        account.usage.as_ref().is_none_or(newer)
    });
    if failed.is_some_and(|failure| failure.reason.contains("logged out")) {
        return Some(false);
    }
    let known = account.login != LoginKind::ConfigDir
        || account.usage.is_some()
        || account.email.is_some()
        || !account.models.is_empty();
    (account.vendor != Vendor::Acp && known).then_some(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_share_reads_as_whole_percent() {
        assert_eq!(percent(0.0), 0);
        assert_eq!(percent(0.154), 15);
        assert_eq!(percent(1.5), 100);
    }

    #[tokio::test]
    async fn this_device_reads_its_own_load_and_disk() {
        let load = SystemGauge.load().await;
        assert!(load.mem_total > 0);
        let free = SystemGauge.disk_free(std::env::temp_dir()).await;
        assert!(free.is_some_and(|free| free > 0));
        let gone = std::env::temp_dir().join("maxhq-no-such-folder");
        assert_eq!(SystemGauge.disk_free(gone).await, None);
    }
}
