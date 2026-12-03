// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The folders macOS asks about before anything reads inside them:
//! Desktop, Documents and Downloads in your home folder, Library there with
//! other apps' data and iCloud Drive in it, and each disk in /Volumes. maxd
//! reads inside one only when you picked it, so a look around, such as the
//! path picker tagging checkouts or the `@` menu walking from home, doesn't
//! make macOS ask about each. Elsewhere nothing asks, so nothing is guarded.

use std::path::{Component, Path};

/// Whether macOS asks before anything reads inside `path` on this device.
pub fn guarded(path: &Path, home: Option<&Path>) -> bool {
    cfg!(target_os = "macos") && guarded_on_mac(path, home)
}

/// [`guarded`] as it is on a Mac, whatever this device is.
fn guarded_on_mac(path: &Path, home: Option<&Path>) -> bool {
    if let Ok(rest) = path.strip_prefix("/Volumes") {
        return names(rest).len() == 1;
    }
    let Some(rest) = home.and_then(|home| path.strip_prefix(home).ok()) else {
        return false;
    };
    // Library asks once for each app's data, so it's guarded all the way
    // down, and nobody keeps a checkout there.
    match names(rest)[..] {
        [name] => matches!(name, "Desktop" | "Documents" | "Downloads" | "Library"),
        [first, ..] => first == "Library",
        [] => false,
    }
}

/// The names in `rest`, or none when it climbs out or isn't UTF-8.
fn names(rest: &Path) -> Vec<&str> {
    let mut names = Vec::new();
    for part in rest.components() {
        match part {
            Component::Normal(name) => match name.to_str() {
                Some(name) => names.push(name),
                None => return Vec::new(),
            },
            Component::CurDir => {}
            _ => return Vec::new(),
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "/Users/someone";

    fn on_mac(path: &str) -> bool {
        guarded_on_mac(Path::new(path), Some(Path::new(HOME)))
    }

    #[test]
    fn the_folders_macos_asks_about_are_guarded() {
        for path in [
            "/Users/someone/Desktop",
            "/Users/someone/Documents",
            "/Users/someone/Downloads",
            "/Users/someone/Library",
            "/Users/someone/Library/Containers/com.example.notes",
            "/Users/someone/Library/Mobile Documents",
            "/Volumes/Backup",
            "/Volumes/share/",
        ] {
            assert!(on_mac(path), "{path} should be guarded");
        }
    }

    #[test]
    fn what_you_picked_inside_them_and_everything_else_is_not() {
        for path in [
            "/Users/someone",
            "/Users/someone/Documents/project",
            "/Users/someone/Desktop/notes/deep",
            "/Users/someone/code",
            "/Users/someone/Desktopper",
            "/Users/someone/.config",
            "/Volumes",
            "/Volumes/Backup/photos",
            "/Users/other/Desktop",
            "/",
            "/tmp/Desktop",
        ] {
            assert!(!on_mac(path), "{path} shouldn't be guarded");
        }
    }

    #[test]
    fn without_a_home_only_disks_are_guarded() {
        assert!(guarded_on_mac(Path::new("/Volumes/Backup"), None));
        assert!(!guarded_on_mac(Path::new("/Users/someone/Desktop"), None));
    }

    #[test]
    fn only_a_mac_guards() {
        let desktop = Path::new("/Users/someone/Desktop");
        assert_eq!(
            guarded(desktop, Some(Path::new(HOME))),
            cfg!(target_os = "macos")
        );
    }
}
