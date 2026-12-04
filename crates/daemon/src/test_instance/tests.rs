// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::ffi::OsString;
use std::sync::Arc;
use std::time::Duration;

use tokio::time::timeout;

use super::*;
use crate::secrets::files::Folder;
use crate::secrets::testing::hub_for;
use crate::session::clock::FakeClock;
use crate::testing::TempDir;

const WAIT: Duration = Duration::from_secs(10);

/// A made-up certificate pin.
fn pin() -> String {
    "A".repeat(43)
}

fn phones(temp: &TempDir, hub: &Hub) -> Phones {
    Phones::open(
        hub.clone(),
        Folder::open(temp.path().join(crate::phones::DIR)).unwrap(),
        Db::open_in_memory().unwrap(),
        temp.path().join(KEYS_FILE),
        Arc::new(FakeClock::new()),
    )
    .first_gets_everything()
}

fn listening_on(hub: &Hub, hosts: Vec<String>, problem: Option<String>) {
    hub.apply([Change::Upsert {
        value: Entity::NetworkAccess(NetworkAccess {
            device: hub.device().id,
            on: true,
            port: 7466,
            pin: (!hosts.is_empty()).then(pin),
            hosts,
            problem,
        }),
    }]);
}

#[test]
fn the_data_folder_has_to_be_named_and_new_or_empty() {
    let named = |dir: Option<PathBuf>| data_dir_from(dir, None);
    assert!(named(None).unwrap_err().contains(paths::DATA_ENV));
    assert!(named(Some(PathBuf::new())).is_err());

    let temp = TempDir::new();
    let missing = temp.path().join("fresh");
    assert_eq!(named(Some(missing.clone())).unwrap(), missing);
    fs::create_dir(&missing).unwrap();
    assert_eq!(named(Some(missing.clone())).unwrap(), missing);

    // One that holds anything, such as a device's own data, is refused.
    fs::write(missing.join("maxd.db"), "").unwrap();
    assert!(named(Some(missing.clone()))
        .unwrap_err()
        .contains("isn't empty"));
    // And so is a file.
    assert!(named(Some(missing.join("maxd.db"))).is_err());
}

#[test]
fn its_socket_stays_in_its_folder() {
    // A socket set elsewhere could be the device's own maxd's, or put the
    // holders' sockets beside it.
    let temp = TempDir::new();
    let socket = Some(OsString::from("/tmp/elsewhere.sock"));
    let refused = data_dir_from(Some(temp.path().join("fresh")), socket).unwrap_err();
    assert!(refused.contains(paths::SOCKET_ENV), "{refused}");
    // Set but empty is not set.
    assert!(data_dir_from(Some(temp.path().join("fresh")), Some(OsString::new())).is_ok());
}

#[test]
fn it_listens_on_loopback_with_network_access_on_and_sleep_left_alone() {
    assert_eq!(loopback(), vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]);
    assert!(loopback().iter().all(IpAddr::is_loopback));
    let port = free_port().unwrap();
    assert_ne!(port, 0);

    let hub = hub_for("devbox");
    let settings = settings(hub.device(), port);
    assert!(settings.network.on);
    assert_eq!(settings.network.port, port);
    assert_eq!(settings.keep_awake, KeepAwake::Off);

    let db = Db::open_in_memory().unwrap();
    keep_settings(&hub, &db, settings.clone()).unwrap();
    assert_eq!(
        db.device_settings(hub.device().id).unwrap(),
        Some(settings.clone())
    );
    assert_eq!(
        hub.get(&EntityKey::DeviceSettings(hub.device().id)),
        Some(Entity::DeviceSettings(settings))
    );
}

#[tokio::test]
async fn the_code_waits_for_the_listener_and_pairs_with_it_alone() {
    let temp = TempDir::new();
    let hub = hub_for("devbox");
    let phones = phones(&temp, &hub);
    let writing = tokio::spawn(write_code_when_listening(
        hub.clone(),
        phones.clone(),
        temp.path().to_owned(),
    ));
    // Nothing until network access listens.
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!temp.path().join(CODE_FILE).exists());
    listening_on(&hub, Vec::new(), None);
    listening_on(&hub, vec!["127.0.0.1".into()], None);
    timeout(WAIT, writing).await.unwrap().unwrap().unwrap();

    let file = temp.path().join(CODE_FILE);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
    let code = PairCode::decode(&fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(code.device, hub.device().id);
    assert!(code.routes.is_empty());
    assert_eq!(code.host_key, "");
    let network = code.network.unwrap();
    assert_eq!(network.hosts, vec!["127.0.0.1".to_owned()]);
    assert_eq!(network.port, 7466);
    assert_eq!(network.pin, pin());
    // The seed is the pairing's one-time key, as `POST /pair` checks.
    let seed = maxhq_protocol::Secret::new(STANDARD.encode(code.seed.as_ref()));
    assert!(phones.seed_fits(code.pair, &seed));
    // Nothing went into the user's own keys: the pairing key is in the
    // instance's file.
    let keys = fs::read_to_string(temp.path().join(KEYS_FILE)).unwrap();
    assert!(keys.contains(&code.pair.to_string()), "{keys}");
}

#[tokio::test]
async fn a_listener_that_cant_listen_writes_no_code() {
    let temp = TempDir::new();
    let hub = hub_for("devbox");
    let phones = phones(&temp, &hub);
    let writing = tokio::spawn(write_code_when_listening(
        hub.clone(),
        phones,
        temp.path().to_owned(),
    ));
    listening_on(
        &hub,
        Vec::new(),
        Some("Port 7466 is in use on this device.".into()),
    );
    let err = timeout(WAIT, writing).await.unwrap().unwrap().unwrap_err();
    assert!(err.contains("in use"), "{err}");
    assert!(!temp.path().join(CODE_FILE).exists());
}
