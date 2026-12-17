// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use super::super::tests::{collect, temp_paths, Fake, PUBLIC_KEY};
use super::super::{Confirmations, SetupBinary, SetupPaths, PROBE};
use super::*;

const LINE: &str = "restrict,command=\"/Users/dev/.local/bin/maxd proxy\" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeFakeFakeFakeFakeFakeFakeFakeFakeFake maxhq";

/// A Mac whose probe prints `more` besides what each does.
fn mac(more: &str) -> Fake {
    let mut fake = Fake::new(true);
    fake.probe = format!(
        "uname=Darwin arm64\nhome=/Users/dev\nuser=dev\nsystemd=no\nlinger=unknown\n{more}"
    );
    fake
}

fn binary(paths: &SetupPaths) -> impl Fn(&str) -> Option<SetupBinary> {
    let path = paths.key.with_file_name("maxd-x86_64-unknown-linux-musl");
    move |target| {
        (target == "aarch64-apple-darwin").then(|| SetupBinary {
            path: path.clone(),
            sha256: "ab".repeat(32),
        })
    }
}

/// Sets `fake` up and gives what it learned and the steps it showed.
async fn set_up(fake: &Fake) -> (Result<Prepared, SetupError>, Vec<Step>) {
    let paths = temp_paths();
    let confirms = Confirmations::default();
    let (steps, step) = collect();
    let prepared = Setup::new(fake, &paths, "devbox")
        .unwrap()
        .with_app_key("B9sIh0gqNw8gm2y_XxV", "MaxHQ on studio-mac")
        .unwrap()
        .prepare(binary(&paths), &confirms, &step)
        .await;
    let _ = std::fs::remove_dir_all(paths.key.parent().unwrap());
    let steps = steps.lock().unwrap().clone();
    (prepared, steps)
}

fn start_at_boot(logged_in: bool) -> Step {
    Step::StartAtBoot {
        command: "sudo ~/.local/bin/maxd service start-at boot".into(),
        logged_in,
    }
}

#[tokio::test]
async fn a_mac_gets_maxd_its_service_and_the_key_as_linux_does() {
    let fake = mac("session=yes\n");
    let (prepared, steps) = set_up(&fake).await;
    let prepared = prepared.unwrap();
    assert_eq!(prepared.target, "aarch64-apple-darwin");
    assert_eq!(prepared.home, "/Users/dev");
    assert!(!prepared.linger && !prepared.waits_for_login);
    assert_eq!(
        steps,
        [
            Step::HostKey,
            Step::Probe,
            Step::Install,
            start_at_boot(true),
            Step::Key { line: LINE.into() },
        ]
    );
    let remote = fake.remote();
    assert_eq!(remote.len(), 4, "{remote:?}");
    assert!(remote[1].starts_with("sh -c 'set -eu\nv=\"$HOME/.local/lib/maxhq/versions/$2\""));
    assert_eq!(
        remote[2],
        "sh -c '\"$HOME/.local/bin/maxd\" service install' maxhq"
    );
    assert!(remote[3].contains("authorize-key \"$1\" --app"));
    // The admin's command is only shown, never run.
    assert!(!remote.iter().any(|command| command.contains("sudo")));
}

#[tokio::test]
async fn with_nobody_at_the_screen_setup_says_maxd_waits() {
    let (prepared, steps) = set_up(&mac("session=no\n")).await;
    assert!(prepared.unwrap().waits_for_login);
    assert!(steps.contains(&start_at_boot(false)), "{steps:?}");
}

#[tokio::test]
async fn a_mac_whose_maxd_starts_with_it_keeps_that() {
    // An app was put on it later, and its LaunchAgent is an old one.
    for more in ["session=no\nboot=yes\n", "session=yes\nboot=yes\napp=yes\n"] {
        let fake = mac(more);
        let (prepared, steps) = set_up(&fake).await;
        let prepared = prepared.unwrap();
        assert!(prepared.linger && !prepared.waits_for_login);
        assert!(
            !steps
                .iter()
                .any(|step| matches!(step, Step::StartAtBoot { .. } | Step::AppMaxd)),
            "{steps:?}"
        );
        assert_eq!(fake.remote().len(), 4);
    }
}

#[tokio::test]
async fn a_mac_with_the_app_gets_no_second_maxd() {
    let fake = mac("session=yes\napp=yes\n");
    let (prepared, steps) = set_up(&fake).await;
    assert!(!prepared.unwrap().waits_for_login);
    assert_eq!(
        steps,
        [
            Step::HostKey,
            Step::Probe,
            Step::AppMaxd,
            Step::Key { line: LINE.into() },
        ]
    );
    let remote = fake.remote();
    assert_eq!(remote.len(), 2, "{remote:?}");
    assert_eq!(
        remote[1],
        format!(
            "sh -c '{ADD_TO_APP}' maxhq '{MAXD_LINK_TEMP}' '{PUBLIC_KEY}' '--app' \
             'B9sIh0gqNw8gm2y_XxV' 'MaxHQ on studio-mac'"
        )
    );
    assert!(fake
        .ran()
        .iter()
        .all(|ran| ran.stdin.is_none() || ran.args.contains(&"sh -s".into())));
}

#[tokio::test]
async fn an_intel_mac_needs_its_own_maxd() {
    let mut fake = mac("session=yes\n");
    fake.probe = fake.probe.replace("arm64", "x86_64");
    let (prepared, _) = set_up(&fake).await;
    assert_eq!(
        prepared.unwrap_err().0,
        "This app has no maxd for x86_64-apple-darwin"
    );
    assert_eq!(fake.remote().len(), 1, "nothing is installed");
}

#[tokio::test]
async fn a_home_folder_with_a_space_stops_it_before_anything_is_installed() {
    let mut fake = mac("session=yes\n");
    fake.probe = fake.probe.replace("/Users/dev", "/Volumes/My Disk/dev");
    let (prepared, _) = set_up(&fake).await;
    assert!(prepared.unwrap_err().0.contains("can't go in a key line"));
    assert_eq!(fake.remote().len(), 1);
}

/// The scripts name launchd's files as `maxd` does.
#[test]
fn the_scripts_look_where_maxd_puts_its_service() {
    use std::path::Path;

    let agent = maxhq_core::service::launch_agent_file(Path::new("$HOME"));
    let agent = agent.to_string_lossy().replace('\\', "/");
    assert!(PROBE.contains(&agent), "{agent}");
    assert!(ADD_TO_APP.contains(&agent), "{agent}");
    let label = maxhq_core::service::launch_daemon_label(501).replace("501", "$u");
    assert!(PROBE.contains(&format!("/Library/LaunchDaemons/{label}.plist")));
    assert!(!ADD_TO_APP.contains('\'') && !ADD_TO_APP.contains("sudo"));
}

/// Runs the scripts as written on this Mac, in a home folder of their own.
#[cfg(target_os = "macos")]
mod here {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;

    use super::*;

    struct Home(PathBuf);

    impl Home {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("maxhq-mac-{}", fastrand::u64(..)));
            fs::create_dir_all(dir.join("Library/LaunchAgents")).unwrap();
            Self(dir)
        }

        /// A program that prints its path and arguments.
        fn program(&self, at: &str) -> PathBuf {
            let path = self.0.join(at);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, "#!/bin/sh\necho \"$0\" \"$@\"\n").unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        /// The LaunchAgent, running `program`.
        fn agent(&self, program: &Path) {
            let file = maxhq_core::service::launch_agent_file(&self.0);
            let plist = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict><key>ProgramArguments</key><array><string>{}</string><string>run</string></array></dict></plist>\n",
                program.display()
            );
            fs::write(file, plist).unwrap();
        }

        fn sh(&self, script: &str, args: &[&str]) -> String {
            let out = Command::new("/bin/sh")
                .args(["-c", script, "maxhq"])
                .args(args)
                .env("HOME", &self.0)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8(out.stdout).unwrap()
        }

        fn probe(&self) -> BTreeMap<String, String> {
            super::super::super::parse_probe(&self.sh(PROBE, &[]))
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const APP: &str = "Applications/My Apps/MaxHQ.app/Contents/MacOS/maxd";

    #[test]
    fn the_probe_finds_the_apps_maxd_and_no_other() {
        let home = Home::new();
        let facts = home.probe();
        assert!(facts["uname"].starts_with("Darwin "), "{facts:?}");
        assert!(target_for(&facts["uname"]).is_some());
        assert!(matches!(facts["session"].as_str(), "yes" | "no"));
        assert_eq!(facts.get("app"), None, "there's no LaunchAgent");

        let app = home.0.join(APP);
        home.agent(&app);
        assert_eq!(home.probe().get("app"), None, "the app has gone");
        home.program(APP);
        assert_eq!(home.probe()["app"], "yes");

        // Through the link keys run, and a maxd of the Mac's own.
        let link = home.0.join("link");
        std::os::unix::fs::symlink(&app, &link).unwrap();
        home.agent(&link);
        assert_eq!(home.probe()["app"], "yes");
        home.agent(&home.program(".local/bin/maxd"));
        assert_eq!(home.probe().get("app"), None);
    }

    #[test]
    fn the_apps_maxd_takes_the_key_and_gets_the_link() {
        let home = Home::new();
        let app = home.program(APP);
        home.agent(&app);
        let args = [
            MAXD_LINK_TEMP,
            "ssh-ed25519 AAAA",
            "--app",
            "key",
            "a label",
        ];
        let ran = home.sh(ADD_TO_APP, &args);
        assert_eq!(
            ran.trim(),
            format!(
                "{} authorize-key ssh-ed25519 AAAA --app key a label",
                app.display()
            )
        );
        let link = home.0.join(".local/bin/maxd");
        assert_eq!(fs::read_link(&link).unwrap(), app);

        // A maxd that's there already stays.
        fs::remove_file(&link).unwrap();
        let own = home.program(".local/bin/maxd");
        home.sh(ADD_TO_APP, &args[..2]);
        assert!(!fs::symlink_metadata(own).unwrap().is_symlink());
        assert!(!home.0.join(".local/bin").join(MAXD_LINK_TEMP).exists());
    }
}
