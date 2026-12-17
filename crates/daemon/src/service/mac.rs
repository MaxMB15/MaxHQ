// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What this device says about the service that runs `maxd` on a Mac: when
//! it starts, whether it's the MaxHQ app's, and whether FileVault keeps
//! anything from starting until someone unlocks the disk. Elsewhere it
//! says nothing.

use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use maxhq_core::paths::MaxdLayout;
use maxhq_core::service::{launch_agent_file, launch_daemon_file, program_in};
use maxhq_protocol::model::{MacService, MacStart};
use maxhq_protocol::state::{Change, Entity, EntityKey};

use super::{app_watch, Runner, System};
use crate::hub::Hub;

/// How often it looks again. A change of when `maxd` starts restarts it,
/// which looks at once, so this is for FileVault and a macOS update.
const EVERY: Duration = Duration::from_secs(60 * 60);

/// The service that runs this `maxd`, before FileVault was asked about.
/// `None` off macOS, and for a `maxd` no service runs.
pub fn here() -> Option<MacService> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let home = maxhq_os::home::home_dir()?;
    let (uid, _) = maxhq_os::proc::own_ids()?;
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    service(Path::new("/"), &home, uid, &exe)
}

/// Whether this is the `maxd` of a Mac set up as a server, with no MaxHQ
/// app to run it: one of the builds setup and updates put under the home
/// folder. Nobody need be sitting at such a Mac.
pub fn server() -> bool {
    static SERVER: OnceLock<bool> = OnceLock::new();
    *SERVER.get_or_init(|| {
        cfg!(target_os = "macos")
            && maxhq_os::home::home_dir()
                .zip(std::env::current_exe().ok())
                .is_some_and(|(home, exe)| standalone(&home, &exe))
    })
}

/// Whether `exe` is a build setup or an update put under `home`.
fn standalone(home: &Path, exe: &Path) -> bool {
    let versions = MaxdLayout::new(home).versions();
    match (versions.canonicalize(), exe.canonicalize()) {
        (Ok(versions), Ok(exe)) => exe.starts_with(versions),
        _ => false,
    }
}

/// The service of the user `uid` that runs `exe`, which is canonical, from
/// the launchd files under `root` and `home`.
fn service(root: &Path, home: &Path, uid: u32, exe: &Path) -> Option<MacService> {
    let runs = |file: &Path| {
        std::fs::read_to_string(file)
            .ok()
            .and_then(|plist| program_in(&plist))
            .is_some_and(|program| app_watch::runs(&program, exe))
    };
    let starts = if runs(&launch_daemon_file(root, uid)) {
        MacStart::Boot
    } else if runs(&launch_agent_file(home)) {
        MacStart::Login
    } else {
        return None;
    };
    Some(MacService {
        starts,
        desktop: !standalone(home, exe),
        filevault: None,
        macos: None,
    })
}

/// Asks about FileVault and macOS now and every hour after, on a Mac only.
pub async fn publish(hub: Hub) {
    if hub.device().mac_service.is_none() {
        return;
    }
    loop {
        let asked = tokio::task::spawn_blocking(|| {
            let mut runner = System;
            (filevault(&mut runner), macos(&mut runner))
        });
        if let Ok((filevault, macos)) = asked.await {
            put(&hub, filevault, macos);
        }
        tokio::time::sleep(EVERY).await;
    }
}

/// Puts what it learned on this device, unless the device says so already.
fn put(hub: &Hub, filevault: Option<bool>, macos: Option<u32>) {
    let mut device = match hub.get(&EntityKey::Device(hub.device().id)) {
        Some(Entity::Device(device)) => device,
        _ => hub.device().clone(),
    };
    let Some(service) = &mut device.mac_service else {
        return;
    };
    if (service.filevault, service.macos) == (filevault, macos) {
        return;
    }
    (service.filevault, service.macos) = (filevault, macos);
    hub.apply([Change::Upsert {
        value: Entity::Device(device),
    }]);
}

/// Whether FileVault is on, as `fdesetup status` says, which needs no
/// admin. A disk still being encrypted counts as on.
fn filevault(runner: &mut dyn Runner) -> Option<bool> {
    let ran = runner.run("fdesetup", &["status"]).ok()?;
    if ran.stdout.contains("FileVault is On") {
        Some(true)
    } else if ran.stdout.contains("FileVault is Off") {
        Some(false)
    } else {
        None
    }
}

/// The macOS version's first number.
fn macos(runner: &mut dyn Runner) -> Option<u32> {
    let ran = runner.run("sw_vers", &["-productVersion"]).ok()?;
    ran.stdout.trim().split('.').next()?.parse().ok()
}

#[cfg(test)]
mod tests;
