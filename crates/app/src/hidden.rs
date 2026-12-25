// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which projects the sidebar lists. Each `maxd` keeps two lists: the
//! projects you hid, and the ones that are yours there. The sidebar hides a
//! project any device hid, on every device it's on. A hide goes to one
//! device that keeps it: a connected one first, then a Mac, since the
//! sidebar's state lives there, then this machine. It also goes to each
//! connected device that has the project, whose agents in a place you ignored
//! don't notify you. Showing a project again takes it off
//! every list that names it. A project any device names is yours, so one
//! device takes it in, one that holds it first, and every device that names
//! it takes it out.

use maxhq_protocol::ids::{DeviceId, IdempotencyKey, ProjectId};
use maxhq_protocol::message::{ActionOutcome, ProjectToAdd};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::ClientMessage;

use crate::devices::{device_connected, is_local, Connector, Devices};
use crate::merge::Merge;
use crate::request::CommandError;
use crate::view::View;

/// Hides `project` from the sidebar, or shows it again. The first device
/// that doesn't take the change answers for all of them.
pub async fn set_hidden<C: Connector>(
    devices: &Devices<C>,
    view: &View,
    project: ProjectId,
    hidden: bool,
) -> Result<ActionOutcome, CommandError> {
    let keepers = view.read(|merge| keepers(merge, project, hidden));
    if hidden && keepers.is_empty() {
        return Err(CommandError::Failed {
            message: "No device can hide projects. Update maxd first".to_owned(),
        });
    }
    for device in keepers {
        let action = ClientMessage::SetProjectHidden {
            key: IdempotencyKey::generate(),
            device,
            project,
            hidden,
        };
        let outcome = devices.act(action).await?;
        if outcome != ActionOutcome::Done {
            return Ok(outcome);
        }
    }
    Ok(ActionOutcome::Done)
}

/// Makes `project` yours, and shows it again if you hid it, or takes it out
/// of yours.
pub async fn set_own<C: Connector>(
    devices: &Devices<C>,
    view: &View,
    project: ProjectId,
    own: bool,
) -> Result<ActionOutcome, CommandError> {
    let keepers = view.read(|merge| own_keepers(merge, project, own));
    if own {
        if keepers.is_empty() {
            return Err(CommandError::Failed {
                message: "No device keeps your projects. Update maxd first".to_owned(),
            });
        }
        let shown = set_hidden(devices, view, project, false).await?;
        if shown != ActionOutcome::Done {
            return Ok(shown);
        }
    }
    for device in keepers {
        let key = IdempotencyKey::generate();
        let outcome = devices
            .act(if own {
                let what = ProjectToAdd::Known { project };
                ClientMessage::AddProject { key, device, what }
            } else {
                ClientMessage::RemoveProject {
                    key,
                    device,
                    project,
                }
            })
            .await?;
        if outcome != ActionOutcome::Done {
            return Ok(outcome);
        }
    }
    Ok(ActionOutcome::Done)
}

/// The devices a change to your projects goes to, of those that keep them:
/// to add one, the best one that holds it, and to take one out, each one
/// that names it.
fn own_keepers(merge: &Merge, project: ProjectId, own: bool) -> Vec<DeviceId> {
    let lists = merge.store().entities().filter_map(|entity| match entity {
        Entity::HiddenProjects(list) => Some((list.device, list.own.as_ref()?)),
        _ => None,
    });
    if !own {
        return lists
            .filter(|(_, own)| own.iter().any(|one| one.project == project))
            .map(|(device, _)| device)
            .collect();
    }
    lists
        .map(|(device, _)| device)
        .min_by_key(|&device| (!holds(merge, device, project), keeper_rank(merge, device)))
        .into_iter()
        .collect()
}

/// Whether the project has a folder or container on the device.
fn holds(merge: &Merge, device: DeviceId, project: ProjectId) -> bool {
    merge.store().entities().any(|entity| {
        matches!(entity, Entity::Workspace(place)
            if place.device == device && place.project == Some(project))
    })
}

/// Sorts the devices that could keep a change by which is best at it.
fn keeper_rank(merge: &Merge, device: DeviceId) -> (bool, bool, bool, DeviceId) {
    (
        !device_connected(merge, device),
        !is_mac(merge, device),
        !is_local(merge, device),
        device,
    )
}

/// The devices a change goes to: for a hide, the one that keeps it and each
/// other connected one that has the project, and for a show, each one whose
/// list names it.
fn keepers(merge: &Merge, project: ProjectId, hidden: bool) -> Vec<DeviceId> {
    let lists = merge.store().entities().filter_map(|entity| match entity {
        Entity::HiddenProjects(list) => Some(list),
        _ => None,
    });
    if !hidden {
        return lists
            .filter(|list| list.projects.contains(&project))
            .map(|list| list.device)
            .collect();
    }
    let mut devices: Vec<DeviceId> = lists.map(|list| list.device).collect();
    devices.sort_by_key(|&device| keeper_rank(merge, device));
    let keeper = devices.first().copied();
    devices.retain(|&device| {
        Some(device) == keeper || (device_connected(merge, device) && holds(merge, device, project))
    });
    devices
}

/// Whether the view shows the device as a Mac.
fn is_mac(merge: &Merge, device: DeviceId) -> bool {
    matches!(
        merge.store().get(&EntityKey::Device(device)),
        Some(Entity::Device(found)) if found.os == "macos"
    )
}

#[cfg(test)]
pub(crate) mod tests {
    use maxhq_client::LinkEvent;
    use maxhq_protocol::ids::WorkspaceId;
    use maxhq_protocol::model::{Device, HiddenProjects, OwnProject, Workspace, WorkspaceLocation};
    use maxhq_protocol::state::Change;
    use maxhq_protocol::time::Timestamp;

    use super::*;
    use crate::devices::tests::{disconnect, two_devices, Call, Harness};
    use crate::tests::block_on;

    fn list(device: &str, projects: &[ProjectId]) -> Entity {
        Entity::HiddenProjects(HiddenProjects {
            device: DeviceId::derive(device),
            projects: projects.to_vec(),
            own: None,
        })
    }

    /// A device that runs `os`.
    pub(crate) fn device(id: &str, os: &str) -> Entity {
        Entity::Device(Device {
            id: DeviceId::derive(id),
            name: id.into(),
            os: os.into(),
            boot_id: maxhq_protocol::ids::BootId("b".into()),
            maxd_version: "0.1.0".into(),
            winding_down_until: None,
            restart: None,
            workspace_host: None,
            build: None,
            target: None,
            wsl: None,
            mac_service: None,
            low_disks: Vec::new(),
            limits: None,
        })
    }

    /// A folder of `project` on a device.
    fn folder(device: &str, project: ProjectId) -> Entity {
        Entity::Workspace(Workspace {
            id: WorkspaceId::derive(&project.to_string()),
            project: Some(project),
            device: DeviceId::derive(device),
            location: WorkspaceLocation::Folder {
                path: "/home/dev/code/orbit".into(),
            },
            managed: None,
            clone: None,
            main: None,
        })
    }

    fn upsert(entities: Vec<Entity>) -> LinkEvent {
        LinkEvent::Changed(
            entities
                .into_iter()
                .map(|value| Change::Upsert { value })
                .collect(),
        )
    }

    /// Where each change went, as (device, project, hidden).
    fn sent(h: &Harness) -> Vec<(DeviceId, ProjectId, bool)> {
        h.fake
            .calls()
            .into_iter()
            .filter_map(|(_, call)| match call {
                Call::Send(ClientMessage::SetProjectHidden {
                    device,
                    project,
                    hidden,
                    ..
                }) => Some((device, project, hidden)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_hide_goes_to_the_mac_and_a_show_to_every_list_that_names_it() {
        let (h, mac, nl) = two_devices();
        let project = ProjectId::derive("scratch");
        let set = |hidden| block_on(set_hidden(&h.devices, &h.view, project, hidden));

        // A fleet whose maxd keeps no lists can't hide.
        assert!(set(true).is_err());
        assert!(sent(&h).is_empty());

        h.report(
            nl.id,
            upsert(vec![device("nl", "linux"), list("nl", &[project])]),
        );
        h.report(
            mac.id,
            upsert(vec![device("mac", "macos"), list("mac", &[])]),
        );
        assert_eq!(set(true).unwrap(), ActionOutcome::Done);
        assert_eq!(sent(&h), [(DeviceId::derive("mac"), project, true)]);

        // A connected device that has the project hears of it too.
        h.report(nl.id, upsert(vec![folder("nl", project)]));
        assert_eq!(set(true).unwrap(), ActionOutcome::Done);
        assert_eq!(
            sent(&h),
            [
                (DeviceId::derive("mac"), project, true),
                (DeviceId::derive("nl"), project, true),
            ]
        );

        h.report(mac.id, upsert(vec![list("mac", &[project])]));
        assert_eq!(set(false).unwrap(), ActionOutcome::Done);
        let mut shown = sent(&h);
        shown.sort();
        let mut each = vec![
            (DeviceId::derive("mac"), project, false),
            (DeviceId::derive("nl"), project, false),
        ];
        each.sort();
        assert_eq!(shown, each);
    }

    /// A device's lists, with the projects that are yours there.
    fn lists(device: &str, hidden: &[ProjectId], own: &[ProjectId]) -> Entity {
        let own = own.iter().map(|&project| OwnProject {
            project,
            by: None,
            at: Timestamp(1),
        });
        Entity::HiddenProjects(HiddenProjects {
            device: DeviceId::derive(device),
            projects: hidden.to_vec(),
            own: Some(own.collect()),
        })
    }

    /// What went out since the last look: the devices told to show a hidden
    /// project again, to take one in and to take one out.
    fn told(h: &Harness) -> [Vec<DeviceId>; 3] {
        let mut told = [Vec::new(), Vec::new(), Vec::new()];
        for (_, call) in h.fake.calls() {
            match call {
                Call::Send(ClientMessage::SetProjectHidden {
                    device,
                    hidden: false,
                    ..
                }) => told[0].push(device),
                Call::Send(ClientMessage::AddProject { device, .. }) => told[1].push(device),
                Call::Send(ClientMessage::RemoveProject { device, .. }) => told[2].push(device),
                _ => {}
            }
        }
        for devices in &mut told {
            devices.sort();
        }
        told
    }

    #[test]
    fn a_project_becomes_yours_where_it_is_and_goes_out_everywhere() {
        let (h, mac, nl) = two_devices();
        let project = ProjectId::derive("orbit");
        let set = |own| block_on(set_own(&h.devices, &h.view, project, own));
        let (on_mac, on_nl) = (DeviceId::derive("mac"), DeviceId::derive("nl"));

        // Devices that keep no list of yours take none in.
        h.report(
            mac.id,
            upsert(vec![device("mac", "macos"), list("mac", &[])]),
        );
        assert!(set(true).is_err());

        let place = folder("nl", project);
        h.report(
            nl.id,
            upsert(vec![device("nl", "linux"), lists("nl", &[], &[]), place]),
        );
        h.report(mac.id, upsert(vec![lists("mac", &[project], &[])]));
        assert_eq!(set(true).unwrap(), ActionOutcome::Done);
        // The device that holds it keeps it, and the Mac shows it again.
        assert_eq!(told(&h), [vec![on_mac], vec![on_nl], vec![]]);

        h.report(nl.id, upsert(vec![lists("nl", &[], &[project])]));
        h.report(mac.id, upsert(vec![lists("mac", &[], &[project])]));
        assert_eq!(set(false).unwrap(), ActionOutcome::Done);
        let mut each = vec![on_mac, on_nl];
        each.sort();
        assert_eq!(told(&h), [vec![], vec![], each]);
    }

    #[test]
    fn a_hide_goes_to_a_connected_device_when_the_mac_is_down() {
        let (h, mac, nl) = two_devices();
        let project = ProjectId::derive("scratch");
        h.report(nl.id, upsert(vec![device("nl", "linux"), list("nl", &[])]));
        h.report(
            mac.id,
            upsert(vec![device("mac", "macos"), list("mac", &[])]),
        );
        disconnect(&h, &mac, "mac");
        let hidden = block_on(set_hidden(&h.devices, &h.view, project, true));
        assert_eq!(hidden.unwrap(), ActionOutcome::Done);
        assert_eq!(sent(&h), [(DeviceId::derive("nl"), project, true)]);
    }
}
