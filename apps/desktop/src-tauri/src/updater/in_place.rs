// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Puts an update into the app's own folder on a Mac.
//!
//! The Dock, aliases and login items remember an app by its folder, and the
//! updater plugin puts a new folder in the old one's place. After an update
//! the Dock then showed the app beside the icon you keep there. So the
//! folder stays, and the `Contents` inside it trades places with the new
//! one: it's all a bundle holds, and all its signature covers. The system
//! does that in one step, so the app is always whole, the old one until
//! then and the new one after.

use std::fs::{self, File};
use std::io::{self, ErrorKind};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use flate2::read::GzDecoder;
use rustix::fs::{removexattr, renameat_with, RenameFlags, CWD};
use tempfile::TempDir;

/// What a browser puts on an app it downloaded, so macOS checks it when you
/// first open it.
const QUARANTINE: &str = "com.apple.quarantine";

/// Puts the bundle in `archive`, a gzipped tar the updater has checked, into
/// the folder of the bundle at `app`. An error leaves `app` as it was, such
/// as when another user owns it or its disk can't trade two folders.
pub fn install(app: &Path, archive: &[u8]) -> io::Result<()> {
    let staging = staging(app)?;
    tar::Archive::new(GzDecoder::new(archive)).unpack(staging.path())?;
    let new = contents_in(staging.path())?;
    renameat_with(CWD, &new, CWD, app.join("Contents"), RenameFlags::EXCHANGE)?;
    // The new app is in place, so nothing from here on fails the update. The
    // date is what tells the system to read the bundle again.
    let _ = removexattr(app, QUARANTINE);
    if let Err(error) = File::open(app).and_then(|dir| dir.set_modified(SystemTime::now())) {
        tracing::warn!(%error, "couldn't date the updated app");
    }
    // The old app goes with the staging folder. What runs from it keeps its
    // files until it ends.
    Ok(())
}

/// A folder on the app's own disk, since only there can two folders trade
/// places: the system's temporary one, or one beside the app.
fn staging(app: &Path) -> io::Result<TempDir> {
    let disk = fs::metadata(app)?.dev();
    let temp = std::env::temp_dir();
    let beside = app.parent().unwrap_or(app);
    let root = if fs::metadata(&temp).is_ok_and(|found| found.dev() == disk) {
        &temp
    } else {
        beside
    };
    tempfile::Builder::new()
        .prefix("maxhq-update-")
        .tempdir_in(root)
}

/// The `Contents` of the one bundle in `staging`. A bundle that holds
/// anything beside it can't go in this way.
fn contents_in(staging: &Path) -> io::Result<PathBuf> {
    let bundle = only_entry(staging)?;
    let contents = only_entry(&bundle)?;
    if contents.ends_with("Contents")
        && contents.join("Info.plist").is_file()
        && contents.join("MacOS").is_dir()
    {
        Ok(contents)
    } else {
        Err(not_a_bundle())
    }
}

fn only_entry(dir: &Path) -> io::Result<PathBuf> {
    let mut entries = fs::read_dir(dir)?;
    match (entries.next(), entries.next()) {
        (Some(only), None) => Ok(only?.path()),
        _ => Err(not_a_bundle()),
    }
}

fn not_a_bundle() -> io::Error {
    io::Error::new(
        ErrorKind::InvalidData,
        "the update isn't an app with its Contents alone",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    /// Makes a signed bundle that prints `version`, with a link in it as a
    /// framework has.
    fn bundle(app: &Path, version: &str) {
        let macos = app.join("Contents/MacOS");
        fs::create_dir_all(&macos).unwrap();
        fs::copy("/bin/echo", macos.join("test")).unwrap();
        fs::set_permissions(macos.join("test"), fs::Permissions::from_mode(0o755)).unwrap();
        let resources = app.join("Contents/Resources");
        fs::create_dir_all(&resources).unwrap();
        fs::write(resources.join("version"), version).unwrap();
        std::os::unix::fs::symlink("version", resources.join("current")).unwrap();
        fs::write(
            app.join("Contents/Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>test.maxhq.update</string>
<key>CFBundleExecutable</key><string>test</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>"#,
        )
        .unwrap();
        let signed = Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-"])
            .arg(app)
            .output()
            .unwrap();
        assert!(signed.status.success(), "{signed:?}");
    }

    fn archive(app: &Path) -> Vec<u8> {
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        tar.follow_symlinks(false);
        tar.append_dir_all("Test.app", app).unwrap();
        tar.into_inner().unwrap().finish().unwrap()
    }

    fn version(app: &Path) -> String {
        fs::read_to_string(app.join("Contents/Resources/current")).unwrap()
    }

    #[test]
    fn an_update_keeps_the_apps_folder_and_its_signature() {
        let home = tempfile::tempdir().unwrap();
        let app = home.path().join("Test.app");
        let newer = home.path().join("newer/Test.app");
        bundle(&app, "1");
        bundle(&newer, "2");
        let was = fs::metadata(&app).unwrap().ino();

        install(&app, &archive(&newer)).unwrap();

        assert_eq!(version(&app), "2");
        assert_eq!(fs::metadata(&app).unwrap().ino(), was);
        let checked = Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict", "--deep"])
            .arg(&app)
            .output()
            .unwrap();
        assert!(checked.status.success(), "{checked:?}");
        let program = fs::metadata(app.join("Contents/MacOS/test")).unwrap();
        assert_eq!(program.permissions().mode() & 0o777, 0o755);
    }

    #[test]
    fn an_update_that_cant_go_in_leaves_the_app_as_it_was() {
        let home = tempfile::tempdir().unwrap();
        let app = home.path().join("Test.app");
        let newer = home.path().join("newer/Test.app");
        bundle(&app, "1");
        bundle(&newer, "2");
        let whole = archive(&newer);

        // Cut short, not a bundle, and more than its Contents.
        assert!(install(&app, &whole[..whole.len() / 2]).is_err());
        assert!(install(&app, &archive(&newer.join("Contents"))).is_err());
        fs::write(newer.join("Icon"), "").unwrap();
        assert!(install(&app, &archive(&newer)).is_err());

        // An app this user may not change.
        fs::set_permissions(&app, fs::Permissions::from_mode(0o555)).unwrap();
        let refused = install(&app, &whole).unwrap_err();
        fs::set_permissions(&app, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(refused.kind(), ErrorKind::PermissionDenied);
        assert_eq!(version(&app), "1");
    }
}
