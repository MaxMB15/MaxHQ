// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The projects you hid from the sidebar, and the ones that are yours, as
//! the session manager loads and changes them. Clients hide a project on
//! the Mac's `maxd`, so the list lives with the rest of the sidebar's state.
//! Every `maxd` publishes its lists, even empty ones, which tells a client
//! the device takes `SetProjectHidden`. Clients decide when a hidden project
//! shows anyway, since that follows its agents on every device.

use maxhq_protocol::ids::{DeviceId, ProjectId};
use maxhq_protocol::message::ActionOutcome;
use tracing::warn;

use super::held::Held;
use super::{refused, Manager};
use crate::own_projects::{self, Because};

impl Manager {
    /// Shows the lists the previous run stored.
    pub(super) fn load_projects(&self) {
        let known = self.db.own_projects().is_ok_and(|rows| !rows.is_empty());
        if let Err(err) = own_projects::show(&self.hub, &self.db, known) {
            warn!(%err, "couldn't read the projects of the sidebar");
        }
    }

    /// Shows the lists as they're stored now.
    pub(super) fn show_projects(&self) {
        if let Err(err) = own_projects::show(&self.hub, &self.db, true) {
            warn!(%err, "couldn't read the projects of the sidebar");
        }
    }

    /// Keeps the projects of the agents MaxHQ holds, `held`, once their
    /// folders are back. The first run that has the list fills it from
    /// everything that's here.
    pub(super) fn fill_projects(&self, held: &[Held]) {
        let first = self.db.own_projects().is_ok_and(|rows| rows.is_empty());
        let filled = if first {
            let places: Vec<_> = held.iter().map(|held| held.agent.workspace).collect();
            own_projects::fill(&self.hub, &self.db, &places)
        } else {
            held.iter().try_for_each(|held| {
                let Some(project) = self.hub.project_of(held.agent.workspace) else {
                    return Ok(());
                };
                let by = held.origin.map(|origin| origin.by);
                own_projects::keep(&self.db, project, by, Because::Used).map(|_| ())
            })
        };
        if let Err(err) = filled {
            warn!(%err, "couldn't keep the projects of the agents here");
        }
        self.show_projects();
    }

    /// Answers `SetProjectHidden`: stores the change and shows the list.
    pub(super) fn set_project_hidden(
        &self,
        device: DeviceId,
        project: ProjectId,
        hidden: bool,
    ) -> ActionOutcome {
        if device != self.device {
            return refused("that list is on another device");
        }
        if let Err(err) = self.db.set_project_hidden(project, hidden) {
            return refused(format!("couldn't store the hidden projects: {err}"));
        }
        match own_projects::show(&self.hub, &self.db, true) {
            Ok(()) => ActionOutcome::Done,
            Err(err) => refused(format!("couldn't read the hidden projects: {err}")),
        }
    }
}
