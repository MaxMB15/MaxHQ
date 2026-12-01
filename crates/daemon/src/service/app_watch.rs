// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A `maxd` that came in the MaxHQ app notices when you remove the app,
//! and then stops and uninstalls itself, so nothing of it keeps running.
//!
//! On macOS it watches its own program inside the app, and only when the
//! LaunchAgent runs this very program from inside an app. On Linux the
//! service runs a copy of the app's `maxd`, which outlives a package or an
//! AppImage, so it watches the file the app named when it installed the
//! service: the AppImage, or the `maxd` a deb or rpm put in `/usr`. It
//! only watches when the systemd unit runs this very program and names
//! that file. A package's remove script can't reach a user's service, so
//! this is how a removed package takes `maxd` with it. On Windows the
//! uninstallers run `maxd service uninstall` instead.
//!
//! The app has to be missing on every check for [`GONE_AFTER`], so an
//! update that replaces it doesn't count. Time asleep doesn't count either.

// Each system uses its own half, and the tests both.
#![cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub use maxhq_core::service::program_in;
use maxhq_core::service::{app_in_unit, program_in_unit};

/// How often the app is looked for.
pub const CHECK_EVERY: Duration = Duration::from_secs(60);

/// How long the app must be missing before `maxd` uninstalls itself.
pub const GONE_AFTER: Duration = Duration::from_secs(5 * 60);

/// Waits until the app this `maxd` came in has been removed. On Windows,
/// or when the service doesn't run this program for an app, it never
/// returns.
pub async fn app_deleted() {
    if let Some(app) = watched_here() {
        let mut ticks = tokio::time::interval(CHECK_EVERY);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut missing = Missing::default();
        loop {
            ticks.tick().await;
            if missing.check(Instant::now(), app.there()) {
                return;
            }
        }
    }
    std::future::pending().await
}

/// The app to watch on a Mac: this program, when the LaunchAgent runs it
/// from inside an app, held in the folder the app is in.
#[cfg(target_os = "macos")]
fn watched_here() -> Option<App> {
    let exe = std::env::current_exe().and_then(fs::canonicalize).ok()?;
    let home = std::env::var_os("HOME").filter(|home| !home.is_empty())?;
    watched(&super::launch_agent_file(Path::new(&home)), &exe).then(|| App::new(exe, 4))
}

/// The app to watch on Linux: the file the systemd unit names, when the
/// unit runs this program, held in its own folder.
#[cfg(target_os = "linux")]
fn watched_here() -> Option<App> {
    let exe = std::env::current_exe().and_then(fs::canonicalize).ok()?;
    let home = std::env::var_os("HOME").filter(|home| !home.is_empty())?;
    let xdg = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from);
    let config_home = maxhq_core::service::config_home(Path::new(&home), xdg.as_deref());
    let file = watched_by_unit(&maxhq_core::service::unit_file(&config_home), &exe)?;
    Some(App::new(file, 1))
}

/// Windows has its uninstallers take `maxd` out.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn watched_here() -> Option<App> {
    None
}

/// Whether `exe` is to be watched: it's `maxd` inside an app, and the
/// LaunchAgent `file` runs it, by that path or through a link to it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn watched(file: &Path, exe: &Path) -> bool {
    if !in_app(exe) {
        return false;
    }
    fs::read_to_string(file)
        .ok()
        .and_then(|plist| program_in(&plist))
        .is_some_and(|program| runs(&program, exe))
}

/// The file the systemd unit `file` names for the app, when the unit runs
/// `exe`, by that path or through a link to it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn watched_by_unit(file: &Path, exe: &Path) -> Option<PathBuf> {
    let unit = fs::read_to_string(file).ok()?;
    let program = program_in_unit(&unit)?;
    runs(&program, exe).then(|| app_in_unit(&unit)).flatten()
}

/// Whether the service's `program` is `exe`, which is canonical, by that
/// path or through a link to it.
fn runs(program: &Path, exe: &Path) -> bool {
    program == exe || fs::canonicalize(program).is_ok_and(|program| program == exe)
}

/// Whether `exe` is `<name>.app/Contents/MacOS/maxd`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn in_app(exe: &Path) -> bool {
    let named = |path: Option<&Path>, name: &str| {
        path.and_then(Path::file_name)
            .is_some_and(|file_name| file_name == name)
    };
    let macos = exe.parent();
    let contents = macos.and_then(Path::parent);
    let app = contents.and_then(Path::parent);
    named(Some(exe), "maxd")
        && named(macos, "MacOS")
        && named(contents, "Contents")
        && app
            .and_then(Path::extension)
            .is_some_and(|extension| extension == "app")
}

/// The app being watched: a file that goes when you remove it, and the
/// folder that holds the app.
#[derive(Debug)]
pub struct App {
    file: PathBuf,
    holder: Option<PathBuf>,
}

impl App {
    /// The app `file` stands for, held in the folder `up` levels above it:
    /// 4 for `maxd` in `<name>.app/Contents/MacOS`, 1 for an AppImage.
    pub fn new(file: PathBuf, up: usize) -> Self {
        let holder = file.ancestors().nth(up).map(Path::to_owned);
        Self { file, holder }
    }

    /// Whether the app still looks there. When the folder that held it has
    /// gone too, as when a disk image is ejected or a drive unmounted, it
    /// wasn't removed, so that counts as there. So does a check that fails.
    pub fn there(&self) -> bool {
        if self.file.try_exists().unwrap_or(true) {
            return true;
        }
        !self
            .holder
            .as_deref()
            .is_some_and(|holder| holder.try_exists().unwrap_or(true))
    }
}

/// How long the app has been missing.
#[derive(Debug, Default)]
pub struct Missing {
    /// The first check that found it missing, since it was last there.
    since: Option<Instant>,
}

impl Missing {
    /// Records a check at `now` that found the app `there` or not. Answers
    /// true once it has been missing on every check for [`GONE_AFTER`].
    pub fn check(&mut self, now: Instant, there: bool) -> bool {
        if there {
            self.since = None;
            return false;
        }
        let since = *self.since.get_or_insert(now);
        now.duration_since(since) >= GONE_AFTER
    }
}

// The tests link programs with symlinks, and Windows doesn't watch.
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::service::{plist, systemd_unit};
    use crate::testing::TempDir;

    #[test]
    fn the_program_reads_back_from_the_plist() {
        let exe = Path::new("/Applications/Max & Co <beta>.app/Contents/MacOS/maxd");
        let file = plist(exe, "/usr/bin:/bin", Path::new("/tmp/maxd.log"));
        assert_eq!(program_in(&file).as_deref(), Some(exe));
        assert_eq!(program_in("<plist><dict></dict></plist>"), None);
    }

    #[test]
    fn only_maxd_inside_an_app_is_in_one() {
        assert!(in_app(Path::new(
            "/Applications/MaxHQ.app/Contents/MacOS/maxd"
        )));
        assert!(in_app(Path::new(
            "/Users/me/Apps/Other.app/Contents/MacOS/maxd"
        )));
        assert!(!in_app(Path::new("/Users/me/.local/bin/maxd")));
        assert!(!in_app(Path::new(
            "/Applications/MaxHQ.app/Contents/MacOS/maxhq"
        )));
        assert!(!in_app(Path::new(
            "/Applications/MaxHQ/Contents/MacOS/maxd"
        )));
        assert!(!in_app(Path::new(
            "/Applications/MaxHQ.app/Contents/Resources/maxd"
        )));
        assert!(!in_app(Path::new("MacOS/maxd")));
    }

    /// Makes `<dir>/Apps/MaxHQ.app/Contents/MacOS/maxd` and gives its path.
    fn app(dir: &TempDir) -> PathBuf {
        let exe = dir.path().join("Apps/MaxHQ.app/Contents/MacOS/maxd");
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, "").unwrap();
        fs::canonicalize(exe).unwrap()
    }

    #[test]
    fn maxd_is_watched_only_when_the_launch_agent_runs_it() {
        let dir = TempDir::new();
        let exe = app(&dir);
        let file = dir.path().join("agent.plist");
        let write = |program: &Path| {
            fs::write(&file, plist(program, "/usr/bin", Path::new("/tmp/log"))).unwrap();
        };
        assert!(!watched(&file, &exe), "there's no LaunchAgent yet");

        write(&exe);
        assert!(watched(&file, &exe));

        // A link to the app's maxd, the way ~/.local/bin/maxd can be one.
        let link = dir.path().join("maxd");
        std::os::unix::fs::symlink(&exe, &link).unwrap();
        write(&link);
        assert!(watched(&file, &exe));

        write(Path::new("/Users/me/.local/lib/maxhq/1.0.0/maxd"));
        assert!(!watched(&file, &exe), "the agent runs another maxd");

        let outside = dir.path().join("bin/maxd");
        fs::create_dir_all(outside.parent().unwrap()).unwrap();
        fs::write(&outside, "").unwrap();
        write(&outside);
        assert!(!watched(&file, &outside), "this maxd isn't in an app");
    }

    #[test]
    fn a_deleted_app_is_missing_but_an_ejected_disk_is_not() {
        let dir = TempDir::new();
        let app = App::new(app(&dir), 4);
        assert!(app.there());

        fs::remove_dir_all(dir.path().join("Apps/MaxHQ.app")).unwrap();
        assert!(!app.there());

        // The folder that held the app went too, like an ejected volume.
        fs::remove_dir_all(dir.path().join("Apps")).unwrap();
        assert!(app.there());
    }

    /// Makes `<dir>/versions/<build>/maxd`, the copy a Linux service runs,
    /// and gives its path.
    fn copy(dir: &TempDir) -> PathBuf {
        let exe = dir.path().join("versions/0123456789abcdef/maxd");
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, "").unwrap();
        fs::canonicalize(exe).unwrap()
    }

    #[test]
    fn a_linux_maxd_watches_the_app_its_unit_names_when_the_unit_runs_it() {
        let dir = TempDir::new();
        let exe = copy(&dir);
        let file = dir.path().join("maxd.service");
        let appimage = Path::new("/home/<user>/Apps/MaxHQ.AppImage");
        let write = |program: &Path, app: Option<&Path>| {
            fs::write(&file, systemd_unit(program, "/usr/bin", app, true)).unwrap();
        };
        assert_eq!(watched_by_unit(&file, &exe), None, "there's no unit yet");

        // The service runs ~/.local/bin/maxd, a link to the copy.
        let link = dir.path().join("bin/maxd");
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&exe, &link).unwrap();
        write(&link, Some(appimage));
        assert_eq!(watched_by_unit(&file, &exe).as_deref(), Some(appimage));

        write(&exe, Some(Path::new("/usr/bin/maxd")));
        assert_eq!(
            watched_by_unit(&file, &exe).as_deref(),
            Some(Path::new("/usr/bin/maxd"))
        );

        write(&link, None);
        assert_eq!(
            watched_by_unit(&file, &exe),
            None,
            "you installed maxd yourself"
        );

        write(Path::new("/home/<user>/other/maxd"), Some(appimage));
        assert_eq!(
            watched_by_unit(&file, &exe),
            None,
            "the unit runs another maxd"
        );
    }

    #[test]
    fn a_removed_appimage_is_missing_but_an_unmounted_drive_is_not() {
        let dir = TempDir::new();
        let appimage = dir.path().join("drive/MaxHQ.AppImage");
        fs::create_dir_all(appimage.parent().unwrap()).unwrap();
        fs::write(&appimage, "").unwrap();
        let app = App::new(appimage.clone(), 1);
        assert!(app.there());

        fs::remove_file(&appimage).unwrap();
        assert!(!app.there());

        // The drive it was on went too.
        fs::remove_dir_all(dir.path().join("drive")).unwrap();
        assert!(app.there());
    }

    #[test]
    fn the_app_counts_as_deleted_after_five_minutes_missing() {
        let start = Instant::now();
        let at = |minutes: u64| start + Duration::from_secs(minutes * 60);
        let mut missing = Missing::default();
        assert!(!missing.check(at(0), true));
        assert!(!missing.check(at(1), false));
        assert!(!missing.check(at(5), false), "missing for four minutes");
        assert!(missing.check(at(6), false), "missing for five minutes");

        // Back again, so the count starts over.
        let mut missing = Missing::default();
        assert!(!missing.check(at(0), false));
        assert!(!missing.check(at(4), false));
        assert!(!missing.check(at(5), true));
        assert!(!missing.check(at(6), false));
        assert!(!missing.check(at(10), false));
        assert!(missing.check(at(11), false));
    }
}
