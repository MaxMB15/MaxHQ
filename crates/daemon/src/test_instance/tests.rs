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

const WAIT: Duration = crate::testing::PROGRAM_WITHIN;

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

/// A stand-in for `maxd` that writes `code` as the pairing code once
/// started as a test instance, after `delay`, then waits to be stopped,
/// or does `instead` when it's given.
#[cfg(unix)]
fn fake_maxd(dir: &Path, instead: Option<&str>) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let body = instead.unwrap_or(
        r#"[ "$1 $2" = "run --test-instance" ] || exit 3
[ -z "$MAXD_SOCKET" ] || exit 4
echo "starting in $MAXD_DATA as $HOME" >&2
mkdir -p "$MAXD_DATA" && ls -A "$MAXD_DATA" >&2
echo $$ > "$MAXD_DATA/pid"
printf 'maxhq:fake-code' > "$MAXD_DATA/pair-code"
exec sleep 30"#,
    );
    let program = dir.join("fake-maxd");
    fs::write(&program, format!("#!/bin/sh\n{body}\n")).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    program
}

#[cfg(unix)]
fn command(program: &Path, home: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    command
        .env_clear()
        .env("HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .env(paths::SOCKET_ENV, "/tmp/the-devices-own.sock");
    command
}

#[cfg(unix)]
#[tokio::test]
async fn a_started_instance_answers_its_code_and_stopping_clears_it_away() {
    let temp = TempDir::new();
    let data = temp.path().join("test");
    let log = temp.path().join("test-maxd.log");
    // Whatever the folder held from before goes first.
    fs::create_dir_all(&data).unwrap();
    fs::write(data.join("maxd.db"), "an older instance's").unwrap();
    let program = fake_maxd(temp.path(), None);

    let (started, code) = start(command(&program, temp.path()), &data, &log, WAIT)
        .await
        .unwrap();
    assert_eq!(code.expose(), "maxhq:fake-code");
    assert!(!data.join("maxd.db").exists());
    let logged = fs::read_to_string(&log).unwrap();
    assert!(
        logged.starts_with(&format!(
            "starting in {} as {}",
            data.display(),
            temp.path().display()
        )),
        "{logged}"
    );
    let pid: i32 = fs::read_to_string(data.join("pid"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();

    started.stop().await;
    assert!(!data.exists());
    assert!(!alive(pid), "the instance still runs");
}

#[cfg(unix)]
#[tokio::test]
async fn dropping_an_instance_stops_it_too() {
    let temp = TempDir::new();
    let data = temp.path().join("test");
    let program = fake_maxd(temp.path(), None);
    let log = temp.path().join("log");
    let (started, _) = start(command(&program, temp.path()), &data, &log, WAIT)
        .await
        .unwrap();
    let pid: i32 = fs::read_to_string(data.join("pid"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    drop(started);
    for _ in 0..100 {
        if !alive(pid) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!alive(pid), "the instance still runs");
    assert!(!data.exists());
}

#[cfg(unix)]
#[tokio::test]
async fn one_that_stops_before_it_listens_says_why() {
    let temp = TempDir::new();
    let data = temp.path().join("test");
    let log = temp.path().join("log");
    let program = fake_maxd(
        temp.path(),
        Some("echo \"Port 7466 is in use on this device.\" >&2; exit 1"),
    );
    let err = start(command(&program, temp.path()), &data, &log, WAIT)
        .await
        .err()
        .unwrap();
    assert!(err.contains("stopped before it listened"), "{err}");
    assert!(err.contains("Port 7466 is in use"), "{err}");
}

#[cfg(unix)]
#[tokio::test]
async fn one_that_never_listens_is_stopped_at_the_timeout() {
    let temp = TempDir::new();
    let data = temp.path().join("test");
    let log = temp.path().join("log");
    let program = fake_maxd(
        temp.path(),
        Some("mkdir -p \"$MAXD_DATA\"; echo $$ > \"$MAXD_DATA/pid\"; exec sleep 30"),
    );
    let err = start(
        command(&program, temp.path()),
        &data,
        &log,
        Duration::from_millis(500),
    )
    .await
    .err()
    .unwrap();
    assert!(err.contains("didn't listen within"), "{err}");
    assert!(!data.exists(), "the folder stays behind");
}

#[cfg(unix)]
#[tokio::test]
async fn a_program_that_isnt_there_says_so() {
    let temp = TempDir::new();
    let err = start(
        command(&temp.path().join("missing"), temp.path()),
        &temp.path().join("test"),
        &temp.path().join("log"),
        WAIT,
    )
    .await
    .err()
    .unwrap();
    assert!(err.starts_with("couldn't start the test MaxHQ"), "{err}");
}

#[cfg(unix)]
#[test]
fn an_uploaded_maxd_is_copied_in_runnable() {
    use std::os::unix::fs::PermissionsExt;
    let temp = TempDir::new();
    let upload = temp.path().join("upload");
    fs::write(&upload, "a build").unwrap();
    fs::set_permissions(&upload, fs::Permissions::from_mode(0o644)).unwrap();
    let to = temp.path().join("home").join("test-maxd");
    fs::create_dir_all(to.parent().unwrap()).unwrap();
    fs::write(&to, "the build before").unwrap();
    take_program(&upload, &to).unwrap();
    assert_eq!(fs::read_to_string(&to).unwrap(), "a build");
    let mode = fs::metadata(&to).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o755);
    assert!(take_program(&temp.path().join("missing"), &to).is_err());
}

#[cfg(unix)]
fn alive(pid: i32) -> bool {
    maxhq_os::proc::alive(pid as u32)
}
