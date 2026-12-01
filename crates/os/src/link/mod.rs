// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A name that points at a version folder or program and moves to another
//! in one step, as updates need: a symlink renamed into place on Unix, and
//! a directory junction on Windows.

use std::io;
use std::path::{Path, PathBuf};

#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as imp;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as imp;

/// The temporary name [`point`] makes beside `link` before it moves into
/// place: the link's name with `.maxhq-new` on the end. A crash can leave
/// it behind, and the next [`point`] removes it.
pub fn temp_for(link: &Path) -> PathBuf {
    let mut name = link.file_name().unwrap_or_default().to_owned();
    name.push(".maxhq-new");
    link.with_file_name(name)
}

/// Points `link` at `target`, replacing what it pointed at. A reader sees
/// the old target or the new one, never neither.
pub fn point(link: &Path, target: &Path) -> io::Result<()> {
    imp::point(link, target)
}

/// What `link` points at.
pub fn resolve(link: &Path) -> io::Result<PathBuf> {
    imp::resolve(link)
}

/// Makes a directory junction at `link`, a name nothing has yet, to the
/// folder `target`. Any user can make one where a symlink needs Developer
/// Mode or an administrator. The path it follows is absolute, so `shown`,
/// the target as the caller would have linked it, goes in the name a
/// listing prints, for [`junction_names`] to give back.
#[cfg(windows)]
pub fn junction(link: &Path, target: &Path, shown: &Path) -> io::Result<()> {
    imp::junction(link, target, shown)
}

/// The folder the junction at `link` points at, without `\\?\` where it
/// means the same, and the name it's shown by; none when `link` isn't a
/// junction.
#[cfg(windows)]
pub fn junction_names(link: &Path) -> io::Result<Option<(PathBuf, PathBuf)>> {
    imp::junction_names(link)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_temp_name_sits_beside_the_link() {
        assert_eq!(
            temp_for(Path::new("/home/me/.local/bin/maxd")),
            Path::new("/home/me/.local/bin/maxd.maxhq-new")
        );
    }

    #[cfg(unix)]
    #[test]
    fn point_moves_the_link_to_a_new_target() {
        let dir = std::env::temp_dir().join(format!("maxhq-os-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("one")).unwrap();
        std::fs::create_dir_all(dir.join("two")).unwrap();
        let link = dir.join("current");
        point(&link, &dir.join("one")).unwrap();
        assert_eq!(resolve(&link).unwrap(), dir.join("one"));
        // A temp file a crash left is cleared away.
        std::fs::write(temp_for(&link), b"").unwrap();
        point(&link, &dir.join("two")).unwrap();
        assert_eq!(resolve(&link).unwrap(), dir.join("two"));
        assert!(!temp_for(&link).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn point_moves_a_junction_to_a_new_folder() {
        let dir = std::env::temp_dir().join(format!("maxhq-os-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for name in ["one", "two"] {
            std::fs::create_dir_all(dir.join(name)).unwrap();
            std::fs::write(dir.join(name).join("maxd.exe"), name).unwrap();
        }
        let link = dir.join("current");
        point(&link, &dir.join("one")).unwrap();
        assert_eq!(resolve(&link).unwrap(), dir.join("one"));
        // A program open through the link stays the one it opened.
        let mut open = std::fs::File::open(link.join("maxd.exe")).unwrap();

        // A temp folder a crash left is cleared away.
        std::fs::create_dir(temp_for(&link)).unwrap();
        point(&link, &dir.join("two")).unwrap();
        assert_eq!(resolve(&link).unwrap(), dir.join("two"));
        assert_eq!(
            std::fs::read_to_string(link.join("maxd.exe")).unwrap(),
            "two"
        );
        assert!(!temp_for(&link).exists());
        let mut was = String::new();
        std::io::Read::read_to_string(&mut open, &mut was).unwrap();
        assert_eq!(was, "one");
        drop(open);

        // A file can't be linked, and a folder that isn't a junction
        // isn't replaced.
        let err = point(&link, &dir.join("one").join("maxd.exe")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
        let err = point(&dir.join("one"), &dir.join("two")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists, "{err}");

        // Removing the junction leaves its folder.
        std::fs::remove_dir(&link).unwrap();
        assert!(dir.join("two").join("maxd.exe").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_keeps_the_target_it_was_given() {
        let dir = std::env::temp_dir().join(format!("maxhq-os-junction-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sets").join("one")).unwrap();
        std::fs::write(dir.join("sets").join("one").join("SKILL.md"), "one").unwrap();
        let link = dir.join("current");
        let shown = Path::new(r"sets\one");
        junction(&link, &dir.join(shown), shown).unwrap();
        assert_eq!(
            std::fs::read_to_string(link.join("SKILL.md")).unwrap(),
            "one"
        );
        assert_eq!(
            junction_names(&link).unwrap(),
            Some((dir.join("sets").join("one"), shown.to_owned()))
        );
        // What [`point`] makes prints the folder itself.
        let pointed = dir.join("pointed");
        point(&pointed, &dir.join("sets")).unwrap();
        assert_eq!(
            junction_names(&pointed).unwrap(),
            Some((dir.join("sets"), dir.join("sets")))
        );

        // A plain folder or file isn't one, and a name that's taken or a
        // file target is refused.
        assert_eq!(junction_names(&dir.join("sets")).unwrap(), None);
        assert_eq!(
            junction_names(&dir.join("sets").join("one").join("SKILL.md")).unwrap(),
            None
        );
        let err = junction(&link, &dir.join(shown), shown).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists, "{err}");
        let file = dir.join("sets").join("one").join("SKILL.md");
        let err = junction(&dir.join("file"), &file, Path::new("x")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
        assert!(!dir.join("file").exists());

        std::fs::remove_dir(&link).unwrap();
        std::fs::remove_dir(&pointed).unwrap();
        assert!(file.is_file(), "only the junctions go");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
