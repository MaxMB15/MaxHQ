// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::collections::HashMap;
use std::fs;
use std::sync::{Mutex, PoisonError};

use maxhq_core::leases::LogRead;
use maxhq_protocol::ids::LeaseId;

use super::*;
use crate::agent_device::tests::{script, Fixture};
use crate::leases::detect::IosRuntime;
use crate::testing::TempDir;

const RUNTIME: &str = "com.apple.CoreSimulator.SimRuntime.iOS-26-4";
const IPHONE: &str = "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro";

/// What `simctl list runtimes --json` prints, cut down.
const RUNTIMES: &str = r#"{"runtimes": [
  {"identifier": "com.apple.CoreSimulator.SimRuntime.tvOS-26-4",
   "supportedDeviceTypes": [{"identifier": "tv", "productFamily": "Apple TV"}]},
  {"identifier": "com.apple.CoreSimulator.SimRuntime.iOS-26-4",
   "supportedDeviceTypes": [
     {"identifier": "ipad", "productFamily": "iPad"},
     {"identifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro", "productFamily": "iPhone"},
     {"identifier": "iphone-older", "productFamily": "iPhone"}]}
]}"#;

/// A fake `xcrun simctl` with a list of devices that `create` and
/// `delete` change. It logs each call.
#[derive(Default)]
struct FakeXcrun {
    log: Mutex<Vec<String>>,
    devices: Mutex<Vec<String>>,
    fails: Mutex<HashMap<&'static str, String>>,
    created: Mutex<u32>,
}

fn held<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl FakeXcrun {
    fn log(&self) -> Vec<String> {
        held(&self.log).clone()
    }

    fn fail(&self, verb: &'static str, error: &str) {
        held(&self.fails).insert(verb, error.to_owned());
    }

    fn answer(&self, args: &[&str]) -> Result<String, String> {
        if let Some(error) = held(&self.fails).get(args[0]) {
            return Err(error.clone());
        }
        Ok(match args {
            ["list", "runtimes", ..] => RUNTIMES.to_owned(),
            ["list", "devices", ..] => {
                let devices: Vec<_> = held(&self.devices)
                    .iter()
                    .map(|udid| serde_json::json!({ "udid": udid, "state": "Shutdown" }))
                    .collect();
                serde_json::json!({ "devices": { RUNTIME: devices } }).to_string()
            }
            ["create", ..] => {
                let mut created = held(&self.created);
                *created += 1;
                let udid = format!("NEW-{created}");
                held(&self.devices).push(udid.clone());
                format!("{udid}\n")
            }
            ["delete", udid] => {
                held(&self.devices).retain(|known| known != udid);
                String::new()
            }
            _ => String::new(),
        })
    }
}

impl Xcrun for FakeXcrun {
    fn simctl<'a>(
        &'a self,
        args: &'a [&'a str],
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<String, String>> {
        held(&self.log).push(args.join(" "));
        let answer = self.answer(args);
        async move { answer }.boxed()
    }
}

/// A keyboard that logs what it's asked to press.
#[derive(Default)]
struct FakeKeyboard {
    pressed: Mutex<Vec<String>>,
}

impl Keyboard for FakeKeyboard {
    fn press<'a>(
        &'a self,
        udid: &'a str,
        events: &'a [String],
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<(), String>> {
        held(&self.pressed).push(format!("{udid} {}", events.join(" ")));
        async { Ok(()) }.boxed()
    }
}

/// A Mac host on a fake `xcrun` and a fake agent-device, which detection
/// finds ready unless `setup` says what's missing.
struct Mac {
    fixture: Fixture,
    xcrun: Arc<FakeXcrun>,
    keyboard: Arc<FakeKeyboard>,
    host: MacHost,
}

impl Mac {
    async fn new(setup: Option<&str>) -> Self {
        let fixture = Fixture::new(&[]).await;
        // Beside the fake `npm`, as detection's `node` is beside the real one.
        let node = script(
            &fixture.dir.path().join("node"),
            "#!/bin/sh\nexec /bin/sh \"$@\"\n",
        );
        let found = match setup {
            Some(setup) => Err(setup.to_owned()),
            None => Ok(Ready::MacHost {
                runtime: IosRuntime {
                    identifier: RUNTIME.to_owned(),
                    name: "iOS 26.4".to_owned(),
                },
                node,
            }),
        };
        let find: Find = Arc::new(move || {
            let found = found.clone();
            async move { found }.boxed()
        });
        let xcrun = Arc::new(FakeXcrun::default());
        let keyboard = Arc::new(FakeKeyboard::default());
        let host = MacHost::new(
            xcrun.clone(),
            find,
            fixture.dir.path().join("host"),
            fixture.config.clone(),
            false,
            keyboard.clone(),
        );
        Self {
            fixture,
            xcrun,
            keyboard,
            host,
        }
    }

    fn kept(&self) -> Option<String> {
        self.host.udid()
    }

    /// A built host and a lease started on it.
    async fn leased(&self) -> LeaseTarget {
        self.host.build().await.unwrap();
        let lease = LeaseId(uuid::Uuid::nil());
        let target = self.host.start(lease).await.unwrap();
        LeaseTarget { lease, target }
    }
}

#[test]
fn the_profile_closes_the_home_folder_but_what_agent_device_needs() {
    let lines: Vec<&str> = SEATBELT_PROFILE.lines().map(str::trim).collect();
    let at = |line: &str| {
        lines
            .iter()
            .position(|found| *found == line)
            .unwrap_or_else(|| panic!("no {line} in the profile"))
    };
    let deny = at(r#"(deny file-read* file-write* (subpath (param "HOME")))"#);
    assert_eq!(at("(allow default)"), 1);
    // Seatbelt takes the last rule that matches, so the openings come after.
    assert!(at(r#"(allow file-read-metadata (subpath (param "HOME")))"#) > deny);
    let writes = at("(allow file-read* file-write*");
    let reads = at("(allow file-read*");
    assert!(writes > deny && reads > writes);
    let opened: Vec<&str> = lines[writes + 1..]
        .iter()
        .copied()
        .filter(|line| line.starts_with("(subpath"))
        .collect();
    assert_eq!(
        opened,
        [
            r#"(subpath (param "STATE"))"#,
            r#"(subpath (string-append (param "HOME") "/.agent-device"))"#,
            r#"(subpath (string-append (param "HOME") "/Library/Developer"))"#,
            r#"(subpath (string-append (param "HOME") "/Library/Caches/com.apple.dt.xcodebuild"))"#,
            r#"(subpath (string-append (param "HOME") "/Library/Logs/CoreSimulator")))"#,
            r#"(subpath (param "TOOLS"))"#,
            r#"(subpath (param "NODE")))"#,
        ]
    );
    for private in [
        ".ssh",
        "Documents",
        "Desktop",
        "Keychains",
        "Mail",
        ".claude",
        ".codex",
        "Code",
    ] {
        assert!(!SEATBELT_PROFILE.contains(private), "{private}");
    }
    assert!(!SEATBELT_PROFILE.contains("(deny default)"));
    // Only `/bin/ps` leaves the sandbox, and only to run.
    let unsandboxed: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|line| line.contains("no-sandbox"))
        .collect();
    assert_eq!(
        unsandboxed,
        [r#"(allow process-exec (literal "/bin/ps") (with no-sandbox))"#]
    );
}

/// agent-device's `logs` marks the log stream it starts with what
/// `/bin/ps` says about it, and `ps` is setuid, which a sandbox can't
/// start. The real profile lets it run, and still closes the home folder.
#[cfg(target_os = "macos")]
#[test]
fn ps_runs_in_the_profile() {
    let fixture = TempDir::new();
    let home = fs::canonicalize(fixture.path()).unwrap();
    fs::write(home.join("secret"), "closed").unwrap();
    let state = home.join("state");
    fs::create_dir(&state).unwrap();
    let sandboxed = |program: &str, args: &[&str]| {
        let words = seatbelt(&[
            ("HOME", &home),
            ("STATE", &state),
            ("TOOLS", &state),
            ("NODE", &state),
        ]);
        std::process::Command::new(&words[0])
            .args(&words[1..])
            .arg(program)
            .args(args)
            .output()
            .unwrap()
    };
    let pid = std::process::id().to_string();
    let ps = sandboxed("/bin/ps", &["-p", &pid, "-o", "lstart="]);
    assert!(
        ps.status.success(),
        "{}",
        String::from_utf8_lossy(&ps.stderr)
    );
    assert!(!String::from_utf8_lossy(&ps.stdout).trim().is_empty());
    let secret = home.join("secret");
    let cat = sandboxed("/bin/cat", &[secret.to_str().unwrap()]);
    assert!(!cat.status.success());
}

#[test]
fn sandbox_exec_gets_the_profile_and_each_real_path() {
    let fixture = TempDir::new();
    let real = fs::canonicalize(fixture.path()).unwrap();
    let words = seatbelt(&[("HOME", fixture.path()), ("STATE", Path::new("/no/such"))]);
    assert_eq!(
        words,
        [
            "/usr/bin/sandbox-exec".to_owned(),
            "-D".to_owned(),
            format!("HOME={}", real.display()),
            "-D".to_owned(),
            "STATE=/no/such".to_owned(),
            "-p".to_owned(),
            SEATBELT_PROFILE.to_owned(),
        ]
    );
}

#[cfg(unix)]
#[test]
fn only_a_build_gets_its_own_home() {
    let fixture = TempDir::new();
    // It prints its home folder and its words, one a line.
    let fake = script(
        &fixture.path().join("fake xcodebuild"),
        "#!/bin/sh\necho \"home=${CFFIXED_USER_HOME-unset}\"\nprintf '%s\\n' \"$@\"\n",
    );
    let home = fixture.path().join("it's home");
    let wrapper = script(
        &fixture.path().join("xcodebuild"),
        &xcodebuild_script(fake.to_str().unwrap(), &home),
    );
    let ran = |args: &[&str]| {
        let out = std::process::Command::new(&wrapper)
            .args(args)
            .env_remove("CFFIXED_USER_HOME")
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    let built = ran(&["build-for-testing", "-project", "a b.xcodeproj"]);
    assert_eq!(
        built,
        format!(
            "home={}\nbuild-for-testing\n-project\na b.xcodeproj\n",
            home.display()
        )
    );
    assert!(home.is_dir());
    let tested = ran(&["test-without-building", "-xctestrun", "x.xctestrun"]);
    assert_eq!(
        tested,
        "home=unset\ntest-without-building\n-xctestrun\nx.xctestrun\n"
    );
}

#[cfg(unix)]
#[test]
fn agent_devices_path_starts_with_maxds_xcodebuild() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = TempDir::new();
    let state = fixture.path().join("state");
    let dir = state.join(XCODEBUILD_DIR);
    let path = xcodebuild_first(&state, Some("/opt/bin::/usr/bin".as_ref())).unwrap();
    assert_eq!(path, format!("{}:/opt/bin:/usr/bin", dir.display()));
    let wrapper = dir.join("xcodebuild");
    assert_eq!(
        fs::read_to_string(&wrapper).unwrap(),
        xcodebuild_script(XCODEBUILD, &state.join(XCODE_HOME_DIR))
    );
    let mode = fs::metadata(&wrapper).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o755);
    assert!(!dir.join("xcodebuild.next").exists());
    // With no PATH, the system's folders follow.
    let path = xcodebuild_first(&state, None).unwrap();
    assert_eq!(
        path,
        format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", dir.display())
    );
}

#[cfg(unix)]
#[tokio::test]
async fn only_the_profile_puts_maxds_xcodebuild_first() {
    let fixture = Fixture::new(&[]).await;
    let find: Find = Arc::new(|| async { Err(String::new()) }.boxed());
    let host = |sandbox| {
        MacHost::new(
            Arc::new(FakeXcrun::default()),
            find.clone(),
            fixture.dir.path().join("host"),
            fixture.config.clone(),
            sandbox,
            Arc::new(FakeKeyboard::default()),
        )
    };
    let node = fixture.dir.path().join("node");
    let config = host(true).config(node.clone()).unwrap();
    assert_eq!(config.wrap[0], "/usr/bin/sandbox-exec");
    let path = config
        .env
        .iter()
        .find_map(|(name, value)| (name == "PATH").then_some(value))
        .unwrap();
    let first = std::env::split_paths(path).next().unwrap();
    assert_eq!(first, fixture.config.state.join(XCODEBUILD_DIR));
    assert!(first.join("xcodebuild").is_file());
    let config = host(false).config(node).unwrap();
    assert!(config.wrap.is_empty());
    assert!(config.env.iter().all(|(name, _)| name != "PATH"));
}

#[tokio::test]
async fn create_makes_the_newest_iphone_on_the_runtime() {
    let xcrun = FakeXcrun::default();
    assert_eq!(iphone_for(&xcrun, RUNTIME).await.unwrap(), IPHONE);
    let udid = create(&xcrun, SIMULATOR_NAME, RUNTIME).await.unwrap();
    assert_eq!(udid, "NEW-1");
    assert_eq!(
        xcrun.log().last().unwrap(),
        &format!("create {SIMULATOR_NAME} {IPHONE} {RUNTIME}")
    );
    let tv = "com.apple.CoreSimulator.SimRuntime.tvOS-26-4";
    assert!(iphone_for(&xcrun, tv)
        .await
        .unwrap_err()
        .contains("no iPhone"));
    assert!(iphone_for(&xcrun, "gone").await.is_err());
}

#[tokio::test]
async fn shutting_down_one_thats_shut_down_counts() {
    let xcrun = FakeXcrun::default();
    xcrun.fail(
        "shutdown",
        "simctl shutdown failed: Unable to shutdown device in current state: Shutdown",
    );
    shutdown(&xcrun, "SIM-1").await.unwrap();
    xcrun.fail("shutdown", "simctl shutdown failed: Invalid device: SIM-1");
    assert!(shutdown(&xcrun, "SIM-1").await.is_err());
}

#[tokio::test]
async fn detection_answers_for_the_host() {
    let mac = Mac::new(Some("Xcode command line tools were not found.")).await;
    assert_eq!(
        mac.host.detect().await.as_deref(),
        Some("Xcode command line tools were not found.")
    );
    assert!(mac.host.build().await.is_err());
    assert_eq!(Mac::new(None).await.host.detect().await, None);
}

#[tokio::test]
async fn a_build_installs_agent_device_and_creates_its_own_simulator() {
    let mac = Mac::new(None).await;
    held(&mac.xcrun.devices).push("YOURS".to_owned());
    let built = mac.host.build().await.unwrap();
    assert_eq!(built.agent_device.as_deref(), Some(VERSION));
    assert_eq!(mac.kept().as_deref(), Some("NEW-1"));
    assert_eq!(
        mac.xcrun.log(),
        [
            "list runtimes --json".to_owned(),
            format!("create {SIMULATOR_NAME} {IPHONE} {RUNTIME}"),
        ]
    );
    assert_eq!(mac.fixture.npm_runs(), 1);
}

#[tokio::test]
async fn a_rebuild_deletes_only_the_simulator_it_made() {
    let mac = Mac::new(None).await;
    held(&mac.xcrun.devices).push("YOURS".to_owned());
    mac.host.build().await.unwrap();
    mac.host.build().await.unwrap();
    assert_eq!(mac.kept().as_deref(), Some("NEW-2"));
    assert_eq!(*held(&mac.xcrun.devices), ["YOURS", "NEW-2"]);
    let log = mac.xcrun.log();
    assert!(log.contains(&"delete NEW-1".to_owned()), "{log:?}");
    assert!(!log.iter().any(|call| call.contains("YOURS")), "{log:?}");
}

#[tokio::test]
async fn a_rebuild_skips_a_simulator_thats_gone() {
    let mac = Mac::new(None).await;
    mac.host.build().await.unwrap();
    held(&mac.xcrun.devices).clear();
    mac.host.build().await.unwrap();
    assert!(!mac
        .xcrun
        .log()
        .iter()
        .any(|call| call.starts_with("delete")));
}

#[tokio::test]
async fn a_lease_boots_the_simulator_and_drives_it() {
    let mac = Mac::new(None).await;
    let lease = LeaseId(uuid::Uuid::nil());
    assert!(mac
        .host
        .start(lease)
        .await
        .unwrap_err()
        .contains("isn't built"));
    let on = mac.leased().await;
    assert_eq!(on.target, "NEW-1");
    assert_eq!(mac.xcrun.log().last().unwrap(), "bootstatus NEW-1 -b");
    let command = ["snapshot".to_owned(), "-i".to_owned()];
    let ran = mac
        .host
        .run(&on, &command, Duration::from_secs(30))
        .await
        .unwrap();
    assert_eq!(ran.exit_code, Some(0));
    let session = agent_device::session(on.lease);
    let ran = mac.fixture.log().pop().unwrap();
    assert!(
        ran.starts_with("snapshot -i --platform ios --udid NEW-1 --config"),
        "{ran}"
    );
    assert!(ran.ends_with(&format!("--session {session}")), "{ran}");
    assert_eq!(mac.host.screenshot(&on).await.unwrap(), b"PNG");
}

#[tokio::test]
async fn the_app_log_reads_from_the_leases_own_session_folder() {
    let mac = Mac::new(None).await;
    let on = mac.leased().await;
    assert!(mac.host.reads_logs());
    let read = LogRead {
        lines: 1,
        matching: None,
        since_mark: None,
    };
    let none = mac.host.read_logs(&on, &read).await.unwrap_err();
    assert_eq!(none, agent_device::logs::NO_LOG);
    let dir = mac
        .fixture
        .config
        .state
        .join("sessions")
        .join(agent_device::session(on.lease));
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("app.log"), "one\ntwo\n").unwrap();
    let got = mac.host.read_logs(&on, &read).await.unwrap();
    assert_eq!(got.lines, ["two"]);
}

#[tokio::test]
async fn an_install_copies_the_app_where_agent_device_may_read_it() {
    let mac = Mac::new(None).await;
    let on = mac.leased().await;
    let app = mac.fixture.dir.path().join("build").join("Sample.app");
    fs::create_dir_all(&app).unwrap();
    fs::write(app.join("Info.plist"), "plist").unwrap();
    let said = mac.host.install(&on, app.clone()).await.unwrap();
    assert_eq!(said, "Installed Sample.app on the Simulator.");
    let apps = mac.fixture.config.state.join(APPS_DIR);
    let copy = apps
        .join(agent_device::session(on.lease))
        .join("Sample.app");
    let ran = mac.fixture.log().pop().unwrap();
    assert!(
        ran.starts_with(&format!("install Sample {} --platform ios", copy.display())),
        "{ran}"
    );
    assert!(!copy.exists() && app.join("Info.plist").exists());
}

#[tokio::test]
async fn the_macs_own_simulator_pairs_with_no_test_maxd() {
    // A test maxd here would run beside the device's own, as its user,
    // with its files in reach.
    let mac = Mac::new(None).await;
    let on = mac.leased().await;
    let calls = mac.fixture.log().len();
    let refused = mac.host.pair(&on, None).await.unwrap_err();
    assert_eq!(refused, NO_PAIR_HERE);
    assert!(
        refused.contains("Use this Mac's own Simulator"),
        "{refused}"
    );
    assert_eq!(mac.fixture.log().len(), calls, "nothing ran");
}

#[tokio::test]
async fn closing_ends_the_session_then_erases_the_simulator() {
    let mac = Mac::new(None).await;
    let on = mac.leased().await;
    mac.host.close(&on).await.unwrap();
    assert!(mac
        .fixture
        .log()
        .pop()
        .unwrap()
        .starts_with("close --platform ios --udid NEW-1"));
    let log = mac.xcrun.log();
    assert_eq!(log[log.len() - 2..], ["shutdown NEW-1", "erase NEW-1"]);
}

fn presses(texts: &[&str]) -> Vec<KeyPress> {
    texts
        .iter()
        .map(|text| KeyPress::parse(text).unwrap())
        .collect()
}

#[tokio::test]
async fn keys_go_to_the_simulator_as_hid_events() {
    let mac = Mac::new(None).await;
    let on = mac.leased().await;
    let wait = Duration::from_secs(30);
    mac.host
        .keys(&on, &presses(&["Cmd+A", "Backspace"]), 1, wait)
        .await
        .unwrap();
    mac.host
        .keys(&on, &presses(&["Left"]), 2, wait)
        .await
        .unwrap();
    assert_eq!(
        *held(&mac.keyboard.pressed),
        ["NEW-1 de3 d4 u4 ue3 d2a u2a", "NEW-1 d50 u50 d50 u50"]
    );
    let hash = KeyPress {
        cmd: true,
        ..KeyPress::plain(maxhq_protocol::leases::Key::Char('#'))
    };
    let refused = mac.host.keys(&on, &[hash], 1, wait).await;
    // A character with no key never reaches the Simulator.
    assert!(refused.is_err());
    assert_eq!(held(&mac.keyboard.pressed).len(), 2);
}

#[tokio::test]
async fn a_turn_goes_through_agent_device_and_the_lease_remembers_it() {
    let mac = Mac::new(None).await;
    let on = mac.leased().await;
    let wait = Duration::from_secs(30);
    assert_eq!(
        mac.host.rotate(&on, None, wait).await,
        Ok(Orientation::Portrait)
    );
    assert_eq!(
        mac.host
            .rotate(&on, Some(Orientation::LandscapeRight), wait)
            .await,
        Ok(Orientation::LandscapeRight)
    );
    let turned = mac.fixture.log().pop().unwrap();
    assert!(
        turned.starts_with("orientation landscape-right --platform ios --udid NEW-1"),
        "{turned}"
    );
    assert_eq!(
        mac.host.rotate(&on, None, wait).await,
        Ok(Orientation::LandscapeRight)
    );

    // The lease's end turns the screen upright before the session ends.
    mac.host.close(&on).await.unwrap();
    let log = mac.fixture.log();
    assert!(
        log[log.len() - 2].starts_with("orientation portrait --platform ios"),
        "{log:?}"
    );
    assert!(log[log.len() - 1].starts_with("close --platform ios"));
    let again = LeaseTarget {
        lease: on.lease,
        target: on.target.clone(),
    };
    assert_eq!(
        mac.host.rotate(&again, None, wait).await,
        Ok(Orientation::Portrait)
    );
}

#[tokio::test]
async fn closing_says_when_the_simulator_wont_erase() {
    let mac = Mac::new(None).await;
    let on = mac.leased().await;
    mac.xcrun.fail("erase", "simctl erase failed: busy");
    assert_eq!(
        mac.host.close(&on).await.unwrap_err(),
        "simctl erase failed: busy"
    );
    assert!(mac.xcrun.log().contains(&"erase NEW-1".to_owned()));
}

#[tokio::test]
async fn a_reset_erases_the_simulator_or_says_its_gone() {
    let mac = Mac::new(None).await;
    assert!(mac.host.reset().await.unwrap_err().contains("isn't built"));
    mac.host.build().await.unwrap();
    mac.host.reset().await.unwrap();
    let log = mac.xcrun.log();
    assert_eq!(log[log.len() - 2..], ["shutdown NEW-1", "erase NEW-1"]);
    assert!(mac
        .fixture
        .log()
        .iter()
        .any(|ran| ran.starts_with("daemon stop")));
    held(&mac.xcrun.devices).clear();
    assert!(mac.host.reset().await.unwrap_err().contains("gone"));
}
