// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a picture for an agent is fitted to: its vendor's long edge and
//! size cap, as the device's settings set them (see
//! [`maxhq_protocol::pictures`]). A Claude Code agent on a model server
//! meets that server's limits rather than Anthropic's. Staging, uploads
//! and the copies out of an agent's folders all ask here.

use maxhq_protocol::ids::{AccountId, AgentId};
use maxhq_protocol::model::Vendor;
use maxhq_protocol::pictures::{PictureSettings, PictureVendor};
use maxhq_protocol::state::{Entity, EntityKey};

use crate::hub::Hub;
use crate::picture::Target;

/// The target for a picture staged for `agent`, or none when fitting is
/// off. One staged with no agent named, as an older app stages it, or for
/// an agent this device doesn't know, gets the shared limits.
pub(crate) fn target(hub: &Hub, agent: Option<AgentId>) -> Option<Target> {
    let agent = agent.and_then(|agent| match hub.get(&EntityKey::Agent(agent)) {
        Some(Entity::Agent(agent)) => Some(agent),
        _ => None,
    });
    match agent {
        Some(agent) => target_for(hub, agent.vendor, agent.account),
        None => settings(hub).target(PictureVendor::Other),
    }
}

/// The target for a picture for an agent of `vendor` that runs as
/// `account`, such as one about to start.
pub(crate) fn target_for(hub: &Hub, vendor: Vendor, account: Option<AccountId>) -> Option<Target> {
    let server = account.and_then(|account| hosted(hub, account));
    settings(hub).target(PictureVendor::of(vendor, server))
}

fn settings(hub: &Hub) -> PictureSettings {
    match hub.get(&EntityKey::DeviceSettings(hub.device().id)) {
        Some(Entity::DeviceSettings(settings)) => *settings.pictures,
        _ => PictureSettings::default(),
    }
}

/// Whether the account runs on a model server, and whether that one is
/// hosted. A server this device no longer lists counts as one you run.
fn hosted(hub: &Hub, account: AccountId) -> Option<bool> {
    let Some(Entity::Account(account)) = hub.get(&EntityKey::Account(account)) else {
        return None;
    };
    let server = account.model_server?;
    Some(matches!(
        hub.get(&EntityKey::ModelServer(server)),
        Some(Entity::ModelServer(server)) if server.cloud
    ))
}
