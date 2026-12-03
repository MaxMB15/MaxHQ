// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Full Disk Access, for the Settings card that explains it: whether macOS
//! gives it to this app, whether this Mac's `maxd` needs a switch of its
//! own, and System Settings' page for it. Without it macOS asks once for
//! each protected folder, disk and other app's data an agent reads.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use maxhq_app::app_update::{same_file, service_program};
use serde::Serialize;
use specta::Type;

use crate::native::NativeError;

/// Folders only Full Disk Access opens. Each is listed, never read, and
/// macOS refuses them without asking, so looking can't bring up a prompt.
/// Every Mac has the first; the others are for one that doesn't.
const ONLY_WITH_ACCESS: [&str; 3] = ["Library/Safari", "Library/Mail", "Library/Messages"];

/// The System Settings page that lists the apps with Full Disk Access.
#[cfg(target_os = "macos")]
const SETTINGS_PAGE: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";

/// What the Full Disk Access card shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct FullDiskAccess {
    /// Whether this app has it, or none when this Mac didn't say, or it
    /// isn't a Mac.
    pub granted: Option<bool>,
    /// The `maxd` this Mac's service runs, when it isn't the one inside
    /// this app. macOS counts the one inside as the app, with the agents
    /// it starts, but another as a program of its own, with its own switch.
    pub separate_maxd: Option<String>,
}

/// Whether this app has Full Disk Access, and whether `maxd` needs it too.
#[tauri::command]
#[specta::specta]
pub async fn full_disk_access() -> Result<FullDiskAccess, NativeError> {
    let home = std::env::home_dir().filter(|_| cfg!(target_os = "macos"));
    Ok(FullDiskAccess {
        granted: home.as_deref().and_then(granted),
        separate_maxd: home
            .as_deref()
            .and_then(separate_maxd)
            .map(|path| path.to_string_lossy().into_owned()),
    })
}

/// Opens Privacy & Security > Full Disk Access in System Settings.
#[tauri::command]
#[specta::specta]
pub fn open_full_disk_access_settings() -> Result<(), NativeError> {
    #[cfg(target_os = "macos")]
    return open_system_settings(SETTINGS_PAGE);
    #[cfg(not(target_os = "macos"))]
    Err(NativeError::Unsupported {
        what: "Full Disk Access".into(),
    })
}

/// Opens `link`, a page of System Settings.
#[cfg(target_os = "macos")]
pub fn open_system_settings(link: &str) -> Result<(), NativeError> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSString, NSURL};

    let url = NSURL::URLWithString(&NSString::from_str(link))
        .ok_or_else(|| NativeError::failed("that isn't a System Settings link"))?;
    if NSWorkspace::sharedWorkspace().openURL(&url) {
        Ok(())
    } else {
        Err(NativeError::failed("System Settings didn't open"))
    }
}

/// Whether the first of [`ONLY_WITH_ACCESS`] in `home` that's there opens.
fn granted(home: &Path) -> Option<bool> {
    ONLY_WITH_ACCESS
        .iter()
        .find_map(|folder| match std::fs::read_dir(home.join(folder)) {
            Ok(_) => Some(true),
            Err(error) if error.kind() == ErrorKind::PermissionDenied => Some(false),
            Err(_) => None,
        })
}

/// The program this Mac's `maxd` service runs, when it isn't the one
/// beside this app.
fn separate_maxd(home: &Path) -> Option<PathBuf> {
    let program = service_program(home)?;
    let bundled = maxhq_app::devices::bundled_maxd()?;
    (!same_file(&program, &bundled)).then_some(program)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn temp_home(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "maxhq-privacy-{name}-{}",
            maxhq_protocol::ids::LinkId::generate()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_first_folder_there_says() {
        let home = temp_home("open");
        assert_eq!(granted(&home), None, "none of them is there");
        fs::create_dir_all(home.join("Library/Mail")).unwrap();
        assert_eq!(granted(&home), Some(true));
        fs::remove_dir_all(&home).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_refuses_says_no() {
        use std::os::unix::fs::PermissionsExt;

        let home = temp_home("refused");
        let safari = home.join("Library/Safari");
        fs::create_dir_all(&safari).unwrap();
        fs::create_dir_all(home.join("Library/Mail")).unwrap();
        fs::set_permissions(&safari, fs::Permissions::from_mode(0o000)).unwrap();
        // Root reads anything, so this says nothing when the tests run as root.
        if fs::read_dir(&safari).is_err() {
            assert_eq!(granted(&home), Some(false), "the first one there decides");
        }
        fs::set_permissions(&safari, fs::Permissions::from_mode(0o755)).unwrap();
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_mac_without_a_service_has_no_separate_maxd() {
        let home = temp_home("service");
        assert_eq!(separate_maxd(&home), None);
        fs::remove_dir_all(&home).unwrap();
    }
}
