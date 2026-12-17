// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `maxd service start-at boot` and `start-at login`, for a Mac set up as
//! a server, where nobody may be logged in.
//!
//! The LaunchAgent that `maxd service install` writes runs only while
//! you're logged in at the Mac's screen. A LaunchDaemon with a `UserName`
//! runs `maxd` as you from when the Mac starts. Only root may write one,
//! so you run the change yourself through `sudo`, which asks for the
//! password. `maxd` never asks for it. Each change takes the other kind
//! away first, so there's one service and never two.
//!
//! As root this writes and removes one file, the LaunchDaemon, and runs
//! only the system's own programs, found in the system's own folders
//! ([`RootSystem`]). What's in your home folder changes as you: anything
//! you run could have put a link there for root to follow.
//!
//! For the same reason the LaunchDaemon names no log. Apple says who owns
//! a log launchd makes, not whether launchd opens it as you or as root, so
//! `maxd` opens its own ([`open_log`]).
//!
//! The `maxd` of the MaxHQ app stays a LaunchAgent: the app starts it,
//! updates it and takes it away.

use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use maxhq_core::fs::{write_atomic, Atomic};
use maxhq_core::service::{
    in_app, launch_daemon_file, launch_daemon_label, program_in, start_at_command,
};
use maxhq_protocol::model::MacStart;

use super::{
    kick, must, remove, retry, service_path, stable_exe, wait_unloaded, xml, Manager, Ran, Runner,
    ServiceError, Setup, GONE_PAUSE, GONE_TRIES,
};

/// The folders root's commands come from. `sudo` may keep your own `PATH`,
/// where anything you run could have put a `launchctl`.
const ROOT_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";

/// The variable that has `maxd run` open its log itself, which the
/// LaunchDaemon sets. It's a variable rather than an argument so that an
/// older `maxd` an update rolls back to still starts.
pub const OWN_LOG_ENV: &str = "MAXD_OWN_LOG";

/// Opens the log at `path` to add to, and makes it and its folder for you
/// alone when they're missing. It runs as you, so a link there leads only
/// where you may write.
pub fn open_log(path: &Path) -> io::Result<File> {
    if let Some(folder) = path.parent() {
        maxhq_os::fsmode::dir_all_with_mode(folder, 0o700)?;
    }
    maxhq_os::fsmode::set_open_mode(File::options().create(true).append(true), 0o600).open(path)
}

/// Runs commands as root, from the system's folders alone.
pub struct RootSystem;

impl Runner for RootSystem {
    fn run(&mut self, program: &str, args: &[&str]) -> io::Result<Ran> {
        let out = Command::new(program)
            .args(args)
            .env("PATH", ROOT_PATH)
            .stdin(Stdio::null())
            .output()?;
        Ok(Ran {
            success: out.status.success(),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        })
    }
}

/// The user who ran `sudo`, whose `maxd` this is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Owner {
    /// Their login name.
    pub name: String,
    /// Their user ID.
    pub uid: u32,
    /// Their home folder.
    pub home: PathBuf,
}

impl Owner {
    /// The user with the ID `uid`, as `SUDO_UID` gives it. Root itself
    /// isn't one.
    pub fn of(uid: Option<&str>, runner: &mut dyn Runner) -> Result<Self, ServiceError> {
        let uid: u32 = uid
            .and_then(|uid| uid.trim().parse().ok())
            .filter(|uid| *uid != 0)
            .ok_or(ServiceError::Root)?;
        let ran = must(runner, "id", &["-P", &uid.to_string()])?;
        Self::in_passwd(&ran.stdout, uid).ok_or_else(|| ServiceError::Lookup {
            what: "your home folder",
            source: io::Error::other(format!("`id -P {uid}` printed {:?}", ran.stdout.trim())),
        })
    }

    /// The user in the line macOS's `id -P` prints: name, password, user
    /// ID, group ID, class, two times, full name, home and shell.
    fn in_passwd(line: &str, uid: u32) -> Option<Self> {
        let fields: Vec<&str> = line.trim().split(':').collect();
        let [name, _, id, .., home, _shell] = fields.as_slice() else {
            return None;
        };
        let home = PathBuf::from(home);
        (id.parse() == Ok(uid) && !name.is_empty() && home.is_absolute()).then(|| Self {
            name: (*name).to_owned(),
            uid,
            home,
        })
    }
}

impl Setup {
    /// This Mac for a change that needs root, as `owner`'s. It knows only
    /// what such a change reads.
    pub fn for_owner(owner: &Owner, exe: PathBuf, path: Option<&std::ffi::OsStr>) -> Self {
        let (path, left_out) = service_path(path, &owner.home);
        Self {
            manager: Manager::Launchd,
            config_home: owner.home.join(".config"),
            uid: owner.uid,
            exe: stable_exe(&owner.home, exe),
            path,
            left_out,
            socket: None,
            root: PathBuf::from("/"),
            data: None,
            runtime: None,
            app: None,
            app_file: None,
            desktop: false,
            home: owner.home.clone(),
        }
    }

    /// The LaunchDaemon that runs `maxd` from when the Mac starts.
    pub fn boot_file(&self) -> PathBuf {
        launch_daemon_file(&self.root, self.uid)
    }

    /// launchd's name for that LaunchDaemon.
    pub(super) fn boot_target(&self) -> String {
        boot_target(self.uid)
    }

    /// Whether `maxd` starts with this Mac, so only root can start, stop
    /// or remove its service.
    pub fn at_boot(&self) -> bool {
        self.manager == Manager::Launchd && self.boot_file().exists()
    }

    /// The command that uninstalls a `maxd` that starts with this Mac.
    fn uninstall_command(&self, delete_data: bool) -> String {
        let exe = program_in(&std::fs::read_to_string(self.boot_file()).unwrap_or_default())
            .unwrap_or_else(|| self.exe.clone());
        format!(
            "sudo {} service uninstall{}",
            exe.display(),
            if delete_data { " --delete-data" } else { "" }
        )
    }

    /// The error for something only an admin can do to a `maxd` that
    /// starts with this Mac.
    fn admin(what: &'static str, command: String) -> ServiceError {
        ServiceError::NeedsAdmin { what, command }
    }

    /// Why you can't uninstall this `maxd` without `sudo`.
    pub(super) fn uninstall_needs_admin(&self, delete_data: bool) -> ServiceError {
        Self::admin("Uninstalling it", self.uninstall_command(delete_data))
    }

    /// Why you can't stop this `maxd` without `sudo`.
    pub(super) fn stop_needs_admin(&self) -> ServiceError {
        Self::admin(
            "Stopping it",
            format!("sudo launchctl bootout {}", self.boot_target()),
        )
    }
}

/// launchd's name for the LaunchDaemon of the user `uid`.
fn boot_target(uid: u32) -> String {
    format!("system/{}", launch_daemon_label(uid))
}

/// The process the LaunchDaemon of the user `uid` runs: `None` when
/// launchd knows no such job, and `Some(None)` when it runs nothing now.
pub(super) fn boot_job(uid: u32, runner: &mut dyn Runner) -> Option<Option<u32>> {
    runner
        .run("launchctl", &["print", &boot_target(uid)])
        .ok()
        .filter(|ran| ran.success)
        .map(|ran| super::parse_launchctl_print(&ran.stdout).1)
}

/// Restarts the `maxd` that starts with this Mac, whose process is `pid`.
/// launchd takes a restart of such a job from root only, but the process
/// is yours, and launchd starts it again once it ends.
pub(super) fn restart_job(
    uid: u32,
    pid: Option<u32>,
    runner: &mut dyn Runner,
) -> Result<(), ServiceError> {
    match pid {
        Some(pid) => must(runner, "kill", &[&pid.to_string()]).map(drop),
        None => Err(Setup::admin(
            "Starting it",
            format!("sudo launchctl kickstart {}", boot_target(uid)),
        )),
    }
}

/// Starts the `maxd` that starts with this Mac, or leaves one that runs.
pub(super) fn start(setup: &Setup, runner: &mut dyn Runner) -> Result<Vec<String>, ServiceError> {
    match boot_job(setup.uid, runner) {
        Some(Some(_)) => Ok(vec!["maxd is running already.".into()]),
        Some(None) => restart_job(setup.uid, None, runner).map(|()| Vec::new()),
        None => Err(Setup::admin(
            "Starting it",
            format!(
                "sudo launchctl bootstrap system {}",
                setup.boot_file().display()
            ),
        )),
    }
}

/// What `maxd service install` does where `maxd` starts with this Mac
/// already, as when you set the Mac up again: it leaves the LaunchDaemon
/// and restarts `maxd`, so the build just put in place runs. The app's
/// `maxd`, or any other, doesn't become a second service.
pub(super) fn reinstall(
    setup: &Setup,
    runner: &mut dyn Runner,
) -> Result<Vec<String>, ServiceError> {
    let file = setup.boot_file();
    let runs = std::fs::read_to_string(&file)
        .ok()
        .and_then(|plist| program_in(&plist));
    if runs.as_ref() != Some(&setup.exe) {
        return Err(ServiceError::StartsWithMac {
            command: setup.uninstall_command(false),
        });
    }
    kick(setup.manager, setup.uid, runner)?;
    Ok(vec![format!(
        "maxd starts with this Mac already, as {} says, so this restarted it.",
        file.display()
    )])
}

/// The LaunchDaemon that runs `exe` as `user` from when the Mac starts.
///
/// launchd gives a job of the system none of your variables, so it sets
/// those `maxd` and the agents need, and [`OWN_LOG_ENV`]. `SessionCreate`
/// gives `maxd` a security session of its own, rather than the system's,
/// where the default keychain is the system's and not yours.
pub fn daemon_plist(setup: &Setup, user: &str) -> String {
    let home = setup.home.to_string_lossy();
    super::job_plist(
        &launch_daemon_label(setup.uid),
        &setup.exe,
        &format!(
            "\t<key>UserName</key>\n\t<string>{}</string>\n\t<key>SessionCreate</key>\n\t<true/>\n",
            xml(user)
        ),
        &[
            ("HOME", &home),
            ("LOGNAME", user),
            (OWN_LOG_ENV, "1"),
            ("PATH", &setup.path),
            ("USER", user),
        ],
        None,
    )
}

/// The `PATH` a service file gives `maxd`, which a change of kind keeps.
fn path_in(plist: &str) -> Option<String> {
    let (_, rest) = plist.split_once("<key>PATH</key>")?;
    let (_, rest) = rest.split_once("<string>")?;
    let (path, _) = rest.split_once("</string>")?;
    let path = path
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    (!path.is_empty()).then_some(path)
}

/// Has `maxd` start when you say, as root for `owner`. Returns what to
/// tell you.
pub fn start_at(
    setup: &Setup,
    owner: &Owner,
    starts: MacStart,
    runner: &mut dyn Runner,
) -> Result<Vec<String>, ServiceError> {
    if in_app(&setup.exe) {
        return Err(ServiceError::OfTheApp);
    }
    let path = [setup.boot_file(), setup.file()]
        .iter()
        .find_map(|file| path_in(&std::fs::read_to_string(file).ok()?))
        .unwrap_or_else(|| setup.path.clone());
    let setup = Setup {
        path,
        ..setup.clone()
    };
    match starts {
        MacStart::Boot => to_boot(&setup, &owner.name, runner),
        MacStart::Login => {
            take_down(&setup, runner)?;
            as_owner(&setup, &["service", "install"], runner)
        }
    }
}

/// Takes the LaunchAgent away and puts the LaunchDaemon in its place. One
/// launchd won't take goes again, and the LaunchAgent comes back.
fn to_boot(
    setup: &Setup,
    user: &str,
    runner: &mut dyn Runner,
) -> Result<Vec<String>, ServiceError> {
    let (file, agent) = (setup.boot_file(), setup.file());
    let (target, agent_target) = (setup.boot_target(), setup.target());
    let _ = runner.run("launchctl", &["bootout", &agent_target]);
    wait_unloaded(runner, &agent_target, GONE_TRIES, GONE_PAUSE)?;
    let _ = runner.run("launchctl", &["bootout", &target]);
    wait_unloaded(runner, &target, GONE_TRIES, GONE_PAUSE)?;
    let started = write_root(&file, &daemon_plist(setup, user)).and_then(|()| {
        let _ = runner.run("launchctl", &["enable", &target]);
        let file = file.to_string_lossy();
        retry(runner, "launchctl", &["bootstrap", "system", &file])
    });
    if let Err(err) = started {
        let _ = std::fs::remove_file(&file);
        if agent.exists() {
            let agent = agent.to_string_lossy();
            let _ = runner.run("launchctl", &["bootstrap", &setup.domain(), &agent]);
        }
        return Err(err);
    }
    let uid = format!("#{}", setup.uid);
    let agent = agent.to_string_lossy();
    must(runner, "sudo", &["-u", &uid, "/bin/rm", "-f", &agent])?;
    Ok(vec![
        format!("Installed {}.", file.display()),
        format!(
            "maxd runs now and whenever this Mac starts, before anyone logs in, and logs to {}.",
            setup.log_file().display()
        ),
        format!(
            "To have it start after you log in instead, run `{}`.",
            start_at_command(MacStart::Login)
        ),
    ])
}

/// Stops the LaunchDaemon and removes its file, as root.
fn take_down(setup: &Setup, runner: &mut dyn Runner) -> Result<(), ServiceError> {
    let target = setup.boot_target();
    let _ = runner.run("launchctl", &["bootout", &target]);
    wait_unloaded(runner, &target, GONE_TRIES, GONE_PAUSE)?;
    remove(&setup.boot_file())
}

/// `sudo maxd service uninstall`, as root: takes the LaunchDaemon away and
/// has `maxd` uninstall the rest as you. It does the second part alone
/// where `maxd` starts after you log in.
pub fn uninstall(
    setup: &Setup,
    delete_data: bool,
    runner: &mut dyn Runner,
) -> Result<Vec<String>, ServiceError> {
    let file = setup.boot_file();
    let mut report = Vec::new();
    if file.exists() {
        take_down(setup, runner)?;
        report.push(format!("Stopped maxd and removed {}.", file.display()));
    }
    let mut args = vec!["service", "uninstall"];
    if delete_data {
        args.push("--delete-data");
    }
    report.extend(as_owner(setup, &args, runner)?);
    Ok(report)
}

/// Runs this `maxd` with `args` as the user whose it is, from root, and
/// gives the lines it printed.
fn as_owner(
    setup: &Setup,
    args: &[&str],
    runner: &mut dyn Runner,
) -> Result<Vec<String>, ServiceError> {
    let uid = format!("#{}", setup.uid);
    let path = format!("PATH={}", setup.path);
    let exe = setup.exe.to_string_lossy();
    let mut all = vec!["-u", &uid, "-H", "/usr/bin/env", &path, &exe];
    all.extend_from_slice(args);
    let ran = must(runner, "sudo", &all)?;
    Ok(ran.stdout.lines().map(str::to_owned).collect())
}

/// Writes a file only root may change, as launchd wants of a LaunchDaemon.
fn write_root(path: &Path, contents: &str) -> Result<(), ServiceError> {
    write_atomic(path, contents.as_bytes(), Atomic::exact(0o644)).map_err(|source| {
        ServiceError::Io {
            path: path.into(),
            source,
        }
    })
}

#[cfg(test)]
mod tests;
