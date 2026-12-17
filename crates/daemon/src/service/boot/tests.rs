// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::fs;

use super::super::tests::{setup as any_setup, Fake};
use super::super::uninstall::{Ending, Holders};
use super::super::{install, restart, status, stop, uninstall as uninstall_mine, Clis, Uninstall};
use super::*;
use crate::testing::TempDir;

/// launchd's name for the LaunchAgent, and for the LaunchDaemon.
#[cfg(unix)]
const AGENT: &str = "gui/501/com.maxagenthq.maxd";
const DAEMON: &str = "system/com.maxagenthq.maxd.501";

/// A Mac set up over SSH, with no app on it.
fn server(dir: &TempDir) -> Setup {
    let setup = any_setup(dir, Manager::Launchd);
    Setup {
        exe: setup.home.join(".local/bin/maxd"),
        ..setup
    }
}

fn owner(setup: &Setup) -> Owner {
    Owner {
        name: "dev".into(),
        uid: setup.uid,
        home: setup.home.clone(),
    }
}

/// A Mac whose `sudo -u … rm` removes the file for real.
struct Mac(Fake);

impl Runner for Mac {
    fn run(&mut self, program: &str, args: &[&str]) -> io::Result<Ran> {
        if let ("sudo", ["-u", "#501", "/bin/rm", "-f", file]) = (program, args) {
            fs::remove_file(file)?;
        }
        self.0.run(program, args)
    }
}

/// Makes the folder macOS always has.
fn daemons_folder(dir: &TempDir) {
    fs::create_dir_all(dir.path().join("Library/LaunchDaemons")).unwrap();
}

/// One with its LaunchAgent in place, as setup leaves it.
fn installed(dir: &TempDir) -> Setup {
    daemons_folder(dir);
    let setup = server(dir);
    install(&setup, &mut Fake::default()).unwrap();
    assert!(setup.file().exists());
    setup
}

/// One whose `maxd` starts with the Mac.
fn at_boot(dir: &TempDir) -> Setup {
    let setup = installed(dir);
    let mut mac = Mac(Fake::default());
    start_at(&setup, &owner(&setup), MacStart::Boot, &mut mac).unwrap();
    assert!(setup.at_boot());
    setup
}

/// No agents to end.
struct NoAgents;

impl Holders for NoAgents {
    fn end_all(&mut self) -> Ending {
        Ending::default()
    }
}

#[test]
fn the_launch_daemon_runs_maxd_as_you_with_what_launchd_leaves_out() {
    let dir = TempDir::new();
    let text = daemon_plist(&server(&dir), "dev & co");
    let home = dir.path().join("home");
    assert!(text.contains("<key>Label</key>\n\t<string>com.maxagenthq.maxd.501</string>"));
    assert!(text.contains("<key>UserName</key>\n\t<string>dev &amp; co</string>"));
    assert!(text.contains("<key>SessionCreate</key>\n\t<true/>"));
    assert!(text.contains(&format!(
        "<key>HOME</key>\n\t\t<string>{}</string>",
        home.display()
    )));
    assert!(text.contains("<key>USER</key>\n\t\t<string>dev &amp; co</string>"));
    assert!(text.contains("<key>PATH</key>\n\t\t<string>/usr/bin:/bin</string>"));
    // It keeps going and leaves the agents' holders alone, as at a login.
    for key in ["RunAtLoad", "KeepAlive", "AbandonProcessGroup"] {
        assert!(text.contains(&format!("<key>{key}</key>\n\t<true/>")));
    }
    // launchd might open a log as root, so maxd opens its own.
    assert!(!text.contains("StandardOutPath") && !text.contains("StandardErrorPath"));
    assert!(text.contains("<key>MAXD_OWN_LOG</key>\n\t\t<string>1</string>"));
    assert_eq!(program_in(&text), Some(home.join(".local/bin/maxd")));
    assert_eq!(path_in(&text).as_deref(), Some("/usr/bin:/bin"));
}

#[cfg(target_os = "macos")]
#[test]
fn plutil_accepts_the_launch_daemon() {
    let dir = TempDir::new();
    let file = dir.path().join("test.plist");
    fs::write(&file, daemon_plist(&server(&dir), "dev <odd> & co")).unwrap();
    let ran = RootSystem
        .run("plutil", &["-lint", &file.to_string_lossy()])
        .unwrap();
    assert!(ran.success, "{ran:?}");
}

#[test]
fn maxd_opens_its_own_log_as_you() {
    use std::io::Write;

    let dir = TempDir::new();
    let path = dir.path().join("Library/Logs/MaxHQ/maxd.log");
    writeln!(open_log(&path).unwrap(), "one").unwrap();
    writeln!(open_log(&path).unwrap(), "two").unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "one\ntwo\n");
    #[cfg(unix)]
    {
        let mode = |path: &Path| maxhq_os::fsmode::mode_of(&fs::metadata(path).unwrap()) & 0o777;
        assert_eq!(mode(&path), 0o600);
        assert_eq!(mode(path.parent().unwrap()), 0o700);
    }
}

// The paths are a Mac's, which Windows writes its own way.
#[cfg(unix)]
#[test]
fn starting_with_the_mac_takes_the_launch_agent_away() {
    let dir = TempDir::new();
    let setup = installed(&dir);
    let mut mac = Mac(Fake::default());
    let report = start_at(&setup, &owner(&setup), MacStart::Boot, &mut mac).unwrap();
    let fake = mac.0;

    let file = dir
        .path()
        .join("Library/LaunchDaemons/com.maxagenthq.maxd.501.plist");
    assert_eq!(setup.boot_file(), file);
    assert!(file.exists());
    assert!(!setup.file().exists(), "one service, never two");
    assert_eq!(
        fake.ran,
        [
            format!("launchctl bootout {AGENT}"),
            format!("launchctl print {AGENT}"),
            format!("launchctl bootout {DAEMON}"),
            format!("launchctl print {DAEMON}"),
            format!("launchctl enable {DAEMON}"),
            format!("launchctl bootstrap system {}", file.display()),
            // Root removes nothing in your home folder itself.
            format!("sudo -u #501 /bin/rm -f {}", setup.file().display()),
        ]
    );
    assert!(report[1].contains("before anyone logs in"), "{report:?}");
    assert!(
        report[2].contains("service start-at login"),
        "it says the way back: {report:?}"
    );

    // Only its owner may write it, or launchd won't load it.
    #[cfg(unix)]
    {
        let meta = fs::metadata(&file).unwrap();
        assert_eq!(maxhq_os::fsmode::mode_of(&meta) & 0o777, 0o644);
    }
}

#[test]
fn the_path_maxd_had_carries_over_either_way() {
    let dir = TempDir::new();
    daemons_folder(&dir);
    let yours = Setup {
        path: "/opt/tools/bin:/usr/bin".into(),
        ..server(&dir)
    };
    install(&yours, &mut Fake::default()).unwrap();
    // sudo's own PATH, which this runs with.
    let setup = server(&dir);
    let who = owner(&setup);
    start_at(&setup, &who, MacStart::Boot, &mut Mac(Fake::default())).unwrap();
    let text = fs::read_to_string(setup.boot_file()).unwrap();
    assert_eq!(path_in(&text).as_deref(), Some("/opt/tools/bin:/usr/bin"));

    let mut fake = Fake::default();
    start_at(&setup, &who, MacStart::Login, &mut fake).unwrap();
    assert!(
        fake.ran
            .last()
            .unwrap()
            .contains(" PATH=/opt/tools/bin:/usr/bin "),
        "{:?}",
        fake.ran
    );
}

#[test]
fn a_launch_daemon_that_wont_load_leaves_the_launch_agent() {
    let dir = TempDir::new();
    let setup = installed(&dir);
    let mut fake = Fake::default().fail(
        "launchctl bootstrap system",
        "Bootstrap failed: 5: Input/output error",
    );
    let err = start_at(&setup, &owner(&setup), MacStart::Boot, &mut fake).unwrap_err();
    assert!(err.to_string().contains("Input/output error"), "{err}");
    assert!(!setup.at_boot());
    assert!(setup.file().exists());
    assert_eq!(
        fake.ran.last().unwrap(),
        &format!("launchctl bootstrap gui/501 {}", setup.file().display()),
        "maxd runs again as it did"
    );
}

#[test]
fn starting_after_a_login_again_has_maxd_install_as_you() {
    let dir = TempDir::new();
    let setup = at_boot(&dir);
    let mut fake = Fake::default().answer("sudo", "Installed it.\nmaxd runs now.\n");
    let report = start_at(&setup, &owner(&setup), MacStart::Login, &mut fake).unwrap();
    assert!(
        !setup.at_boot(),
        "the LaunchDaemon goes before the agent comes"
    );
    assert_eq!(
        fake.ran,
        [
            format!("launchctl bootout {DAEMON}"),
            format!("launchctl print {DAEMON}"),
            format!(
                "sudo -u #501 -H /usr/bin/env PATH=/usr/bin:/bin {} service install",
                setup.exe.display()
            ),
        ]
    );
    assert_eq!(report, ["Installed it.", "maxd runs now."]);
}

#[test]
fn the_apps_maxd_doesnt_start_with_the_mac() {
    let dir = TempDir::new();
    daemons_folder(&dir);
    let setup = any_setup(&dir, Manager::Launchd);
    let mut fake = Fake::default();
    let err = start_at(&setup, &owner(&setup), MacStart::Boot, &mut fake).unwrap_err();
    assert!(matches!(err, ServiceError::OfTheApp), "{err}");
    assert!(fake.ran.is_empty());
    assert!(!setup.at_boot());
}

#[test]
fn installing_again_restarts_a_maxd_that_starts_with_the_mac() {
    let dir = TempDir::new();
    let setup = at_boot(&dir);
    let mut fake = Fake::default().answer(
        "launchctl print system/",
        "system/com.maxagenthq.maxd.501 = {\n\tstate = running\n\tpid = 77\n}\n",
    );
    install(&setup, &mut fake).unwrap();
    assert_eq!(
        fake.ran,
        [format!("launchctl print {DAEMON}"), "kill 77".to_owned()]
    );
    assert!(!setup.file().exists(), "no LaunchAgent beside it");

    // The app's maxd, on a Mac whose own starts with it.
    let app = any_setup(&dir, Manager::Launchd);
    let mut fake = Fake::default();
    let err = install(&app, &mut fake).unwrap_err();
    assert!(fake.ran.is_empty());
    assert_eq!(
        err.to_string(),
        format!(
            "another maxd starts with this Mac already, and there can be only one. To take it out, run `sudo {} service uninstall`, then try again",
            setup.exe.display()
        )
    );
}

#[test]
fn a_restart_ends_the_process_and_launchd_starts_it_again() {
    let dir = TempDir::new();
    let setup = at_boot(&dir);
    let mut fake = Fake::default().answer("launchctl print system/", "\tpid = 77\n");
    restart(&setup, &mut fake).unwrap();
    assert_eq!(fake.ran.last().unwrap(), "kill 77");

    // launchd knows it but runs nothing now, which only root changes.
    let mut fake = Fake::default().answer("launchctl print system/", "\tstate = waiting\n");
    let err = restart(&setup, &mut fake).unwrap_err();
    assert!(
        err.to_string()
            .ends_with(&format!("sudo launchctl kickstart {DAEMON}")),
        "{err}"
    );
}

#[test]
fn you_cant_stop_start_or_uninstall_it_without_an_admin() {
    let dir = TempDir::new();
    let setup = at_boot(&dir);

    let mut fake = Fake::default();
    let err = stop(&setup, &mut fake).unwrap_err();
    assert!(fake.ran.is_empty());
    assert_eq!(
        err.to_string(),
        format!("maxd starts with this Mac, so it needs an admin. Stopping it takes one command: sudo launchctl bootout {DAEMON}")
    );

    // Stopped by root, so launchd knows no such job.
    let err = super::super::start(&setup, &mut Fake::default()).unwrap_err();
    assert!(
        err.to_string().contains(&format!(
            "sudo launchctl bootstrap system {}",
            setup.boot_file().display()
        )),
        "{err}"
    );
    let mut running = Fake::default().answer("launchctl print system/", "\tpid = 77\n");
    assert_eq!(
        super::super::start(&setup, &mut running).unwrap(),
        ["maxd is running already."]
    );

    let mut fake = Fake::default();
    let err = uninstall_mine(
        &setup,
        Uninstall::new(true),
        &Clis::default(),
        &mut fake,
        &mut NoAgents,
        &mut |_| {},
    )
    .unwrap_err();
    assert!(fake.ran.is_empty(), "nothing is half done");
    assert!(
        err.to_string().ends_with(&format!(
            "sudo {} service uninstall --delete-data",
            setup.exe.display()
        )),
        "{err}"
    );
    assert!(setup.at_boot());
}

#[test]
fn an_uninstall_through_sudo_takes_either_kind_away() {
    let dir = TempDir::new();
    let setup = at_boot(&dir);
    let mut fake = Fake::default().answer("sudo", "maxd isn't installed.\n");
    let report = uninstall(&setup, true, &mut fake).unwrap();
    assert!(!setup.at_boot());
    assert_eq!(
        fake.ran,
        [
            format!("launchctl bootout {DAEMON}"),
            format!("launchctl print {DAEMON}"),
            format!(
                "sudo -u #501 -H /usr/bin/env PATH=/usr/bin:/bin {} service uninstall --delete-data",
                setup.exe.display()
            ),
        ]
    );
    assert_eq!(report.len(), 2, "{report:?}");

    // One that starts after a login is all yours to uninstall.
    let mut fake = Fake::default();
    uninstall(&setup, false, &mut fake).unwrap();
    assert_eq!(fake.ran.len(), 1, "{:?}", fake.ran);
}

#[test]
fn the_status_is_the_launch_daemons() {
    let dir = TempDir::new();
    let setup = at_boot(&dir);
    let mut fake =
        Fake::default().answer("launchctl print system/", "\tstate = running\n\tpid = 77\n");
    let status = status(&setup, &mut fake).unwrap();
    assert_eq!(status.file, setup.boot_file());
    assert!(status.installed);
    assert_eq!(status.pid, Some(77));
}

#[test]
fn with_nobody_logged_in_install_leaves_the_launch_agent_for_the_next_login() {
    let dir = TempDir::new();
    let setup = server(&dir);
    let mut fake = Fake::default().fail(
        "launchctl print gui/501",
        "Could not find domain for user gui: 501",
    );
    let report = install(&setup, &mut fake).unwrap();
    assert!(setup.file().exists());
    assert_eq!(fake.ran, ["launchctl print gui/501"]);
    assert!(
        report[1].contains("starts when you next log in")
            && report[1].contains("sudo ~/.local/bin/maxd service start-at boot"),
        "{report:?}"
    );
}

// The paths are a Mac's, which Windows writes its own way.
#[cfg(unix)]
#[test]
fn the_owner_is_who_ran_sudo() {
    let line = "dev:********:501:20::0:0:Dev Person:/Users/dev:/bin/zsh\n";
    let mut fake = Fake::default().answer("id -P 501", line);
    assert_eq!(
        Owner::of(Some("501"), &mut fake).unwrap(),
        Owner {
            name: "dev".into(),
            uid: 501,
            home: "/Users/dev".into(),
        }
    );
    // Root itself, or no sudo at all.
    for uid in [None, Some("0"), Some("dev"), Some("")] {
        let mut fake = Fake::default();
        assert!(matches!(Owner::of(uid, &mut fake), Err(ServiceError::Root)));
        assert!(fake.ran.is_empty());
    }
    for odd in [
        "",
        "dev:********:502:20::0:0:Dev:/Users/dev:/bin/zsh",
        "dev:********:501:20::0:0:Dev:relative:/bin/zsh",
        "id: 501: no such user",
    ] {
        assert_eq!(Owner::in_passwd(odd, 501), None, "{odd}");
    }
}

#[cfg(target_os = "macos")]
#[test]
fn this_macs_own_user_reads() {
    let (uid, _) = maxhq_os::proc::own_ids().unwrap();
    if uid == 0 {
        return;
    }
    let owner = Owner::of(Some(&uid.to_string()), &mut RootSystem).unwrap();
    assert!(owner.home.is_dir(), "{owner:?}");
}
