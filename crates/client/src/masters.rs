// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where `maxd` keeps the SSH masters of its links to other devices, and
//! the folders masters leave behind. openssh makes a folder for each
//! master, which goes only when the master is closed, so a `maxd` that
//! stopped without closing them left them all.

use std::fs;
use std::path::{Path, PathBuf};

/// The start of the name of each master's folder.
pub const PREFIX: &str = ".ssh-connection";

/// The longest control folder that leaves room for openssh's
/// `.ssh-connectionXXXXXX/master` and ssh's own temporary suffix inside the
/// 104 bytes a socket path can take on macOS.
pub(crate) const MAX_CONTROL_DIR: usize = 56;

/// The folder of their own `maxd`'s masters get under its runtime folder.
const PEER_DIR: &str = "mux";

/// Whether masters can keep their sockets in `dir`.
pub(crate) fn fits(dir: &Path) -> bool {
    dir.as_os_str().len() <= MAX_CONTROL_DIR
}

/// Where `maxd` keeps its links' masters: a folder of their own under
/// `runtime`, or `runtime` itself when that would be too long for a
/// socket path.
pub fn peer_dir(runtime: &Path) -> PathBuf {
    let own = runtime.join(PEER_DIR);
    if fits(&own) {
        own
    } else {
        runtime.to_path_buf()
    }
}

/// The masters' folders `maxd` may have left under `runtime`: in their own
/// folder, and in `runtime` itself, where they went before it and when
/// their own is too long.
pub fn left(runtime: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = [runtime.join(PEER_DIR), runtime.to_path_buf()]
        .iter()
        .filter_map(|dir| fs::read_dir(dir).ok())
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(PREFIX))
        .map(|entry| entry.path())
        .collect();
    found.sort();
    found
}

/// Removes the masters' folders a `maxd` before this one left under
/// `runtime`, at a start, when this one has none open yet. A master that
/// still runs from then loses its socket and ends once idle. Gives how
/// many went.
pub fn sweep(runtime: &Path) -> usize {
    left(runtime)
        .iter()
        .filter(|dir| fs::remove_dir_all(dir).is_ok())
        .count()
}

/// Removes the folder of the master whose socket is `control`, if it's
/// one openssh made.
#[cfg_attr(not(all(unix, feature = "system-ssh")), allow(dead_code))]
pub(crate) fn remove_folder_of(control: &Path) {
    let Some(dir) = control.parent() else {
        return;
    };
    let named = dir
        .file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with(PREFIX));
    if named {
        let _ = fs::remove_dir_all(dir);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::tests::TempDir;

    fn write(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "").unwrap();
    }

    #[test]
    fn masters_get_a_folder_of_their_own_unless_it_is_too_long() {
        let short = Path::new("/Users/max/Library/Application Support/MaxHQ");
        assert_eq!(peer_dir(short), short.join("mux"));
        let long = PathBuf::from(format!("/Users/{}/MaxHQ", "m".repeat(41)));
        assert!(fits(&long));
        assert_eq!(peer_dir(&long), long);
    }

    #[test]
    fn a_start_sweeps_the_folders_masters_left_and_nothing_else() {
        let runtime = TempDir::new();
        let runtime = runtime.path();
        write(&runtime.join(".ssh-connectionAbC123/master"));
        write(&runtime.join("mux/.ssh-connectionDeF456/log"));
        fs::create_dir_all(runtime.join("mux/.ssh-connectionGhI789")).unwrap();
        write(&runtime.join(".ssh-connection-note"));
        write(&runtime.join("holders/.ssh-connectionJkL012/master"));
        write(&runtime.join("maxd.sock"));

        assert_eq!(left(runtime).len(), 3);
        assert_eq!(sweep(runtime), 3);
        assert!(left(runtime).is_empty());
        assert!(runtime.join("mux").is_dir());
        assert!(runtime.join(".ssh-connection-note").is_file());
        assert!(runtime
            .join("holders/.ssh-connectionJkL012/master")
            .exists());
        assert!(runtime.join("maxd.sock").exists());
    }

    #[test]
    fn only_a_masters_own_folder_goes_with_it() {
        let runtime = TempDir::new();
        let runtime = runtime.path();
        let master = runtime.join(".ssh-connectionAbC123/master");
        write(&master);
        let elsewhere = runtime.join("other/master");
        write(&elsewhere);

        remove_folder_of(&elsewhere);
        assert!(elsewhere.exists());
        remove_folder_of(&master);
        assert!(!master.parent().unwrap().exists());
        assert!(runtime.exists());
    }
}
