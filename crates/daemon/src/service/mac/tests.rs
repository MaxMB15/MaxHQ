// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use maxhq_protocol::ids::{BootId, DeviceId};
use maxhq_protocol::model::Device;
use maxhq_protocol::state::{Entity, EntityKey};

use super::super::plist;
use super::super::tests::Fake;
use super::*;
use crate::testing::TempDir;

/// Makes a file under `dir` and gives its real path.
fn program(dir: &TempDir, at: &str) -> PathBuf {
    let exe = dir.path().join(at);
    fs::create_dir_all(exe.parent().unwrap()).unwrap();
    fs::write(&exe, "").unwrap();
    exe.canonicalize().unwrap()
}

/// Writes the service file `file` that runs `exe`.
fn runs(file: &Path, exe: &Path) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, plist(exe, "/usr/bin", Path::new("/tmp/log"))).unwrap();
}

#[cfg(unix)]
#[test]
fn it_says_which_service_runs_this_maxd() {
    let dir = TempDir::new();
    let (root, home) = (dir.path(), dir.path().join("home"));
    let build = "home/.local/lib/maxhq/versions/0123456789abcdef/maxd";
    let exe = program(&dir, build);
    let told = || service(root, &home, 501, &exe);
    assert_eq!(told(), None, "no service runs it");

    // The service runs the link setup makes, which leads to the build.
    let link = home.join(".local/bin/maxd");
    fs::create_dir_all(link.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&exe, &link).unwrap();
    runs(&launch_agent_file(&home), &link);
    let login = MacService {
        starts: MacStart::Login,
        desktop: false,
        filevault: None,
        macos: None,
    };
    assert_eq!(told(), Some(login.clone()));

    // Another user's is theirs.
    runs(&launch_daemon_file(root, 502), &link);
    assert_eq!(told(), Some(login.clone()));
    runs(&launch_daemon_file(root, 501), &link);
    assert_eq!(
        told(),
        Some(MacService {
            starts: MacStart::Boot,
            ..login
        })
    );
}

#[test]
fn the_apps_maxd_is_a_desktops() {
    let dir = TempDir::new();
    let home = dir.path().join("home");
    let exe = program(&dir, "Applications/MaxHQ.app/Contents/MacOS/maxd");
    runs(&launch_agent_file(&home), &exe);
    let told = service(dir.path(), &home, 501, &exe).unwrap();
    assert!(told.desktop);
    assert_eq!(told.starts, MacStart::Login);
    assert!(!standalone(&home, &exe));

    // A maxd run by hand beside it has no service.
    let by_hand = program(&dir, "target/debug/maxd");
    assert_eq!(service(dir.path(), &home, 501, &by_hand), None);
}

#[test]
fn it_reads_filevault_and_macos() {
    for (says, on) in [
        ("FileVault is On.\n", Some(true)),
        ("FileVault is Off.\n", Some(false)),
        (
            "FileVault is On.\nEncryption in progress: Percent completed = 12\n",
            Some(true),
        ),
        ("Error: something else\n", None),
    ] {
        let mut fake = Fake::default().answer("fdesetup status", says);
        assert_eq!(filevault(&mut fake), on, "{says}");
    }
    let mut fake = Fake::default().answer("sw_vers -productVersion", "26.5.1\n");
    assert_eq!(macos(&mut fake), Some(26));
    assert_eq!(macos(&mut Fake::default()), None);
}

#[test]
fn what_it_learns_goes_on_the_device() {
    let device = |mac_service| Device {
        id: DeviceId::derive("mac-mini"),
        name: "mac-mini".into(),
        os: "macos".into(),
        boot_id: BootId("test".into()),
        maxd_version: "0.0.0".into(),
        winding_down_until: None,
        restart: None,
        workspace_host: None,
        build: None,
        target: None,
        wsl: None,
        mac_service,
        low_disks: Vec::new(),
        limits: None,
    };
    let service = MacService {
        starts: MacStart::Boot,
        desktop: false,
        filevault: None,
        macos: None,
    };
    let hub = Hub::new(device(Some(service.clone())), HashMap::new());
    let told = |hub: &Hub| match hub.get(&EntityKey::Device(hub.device().id)) {
        Some(Entity::Device(device)) => device.mac_service,
        _ => None,
    };
    put(&hub, Some(true), Some(26));
    assert_eq!(
        told(&hub),
        Some(MacService {
            filevault: Some(true),
            macos: Some(26),
            ..service
        })
    );

    let none = Hub::new(device(None), HashMap::new());
    put(&none, Some(true), Some(26));
    assert_eq!(told(&none), None);
}
