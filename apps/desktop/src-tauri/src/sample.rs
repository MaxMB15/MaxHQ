// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The sample project of the app's first tour: a folder in your home with
//! one small web page, which an agent then changes a line of. The page
//! asks for it once you agree, and to take it away again. Only a folder
//! made here goes, and it goes to the Trash.
//! packages/shared/src/tour/sample.ts keeps the same names.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use maxhq_os::launcher::without_window;
use serde::Serialize;
use specta::Type;

use crate::native::{self, NativeError};

/// What the folder is called. A second one gets a number after it.
const NAME: &str = "maxhq-sample";

/// The most sample folders beside each other.
const MOST: u32 = 20;

/// The file that says MaxHQ made the folder, without which it's never
/// taken away.
const MARK: &str = ".maxhq-sample";

const FILES: [(&str, &str); 3] = [
    (
        "index.html",
        "<!doctype html>\n<html lang=\"en\">\n<head>\n\t<meta charset=\"utf-8\">\n\t<title>MaxHQ sample</title>\n</head>\n<body>\n\t<h1>Hello</h1>\n\t<p>MaxHQ made this page for its tour.</p>\n</body>\n</html>\n",
    ),
    (
        "README.md",
        "# MaxHQ sample\n\nMaxHQ made this folder for its tour, for an agent to change something small in.\nYou can delete it.\n",
    ),
    (
        MARK,
        "MaxHQ made this folder for its tour, and can take it away again.\n",
    ),
];

/// A sample project the app made.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
pub struct SampleFolder {
    /// The folder.
    pub path: String,
    /// Whether it's a git repository, which showing its changes needs.
    pub git: bool,
}

/// Makes the sample project in your home folder.
#[tauri::command]
#[specta::specta]
pub async fn make_sample_project() -> Result<SampleFolder, NativeError> {
    native::blocking(|| {
        let home = home()?;
        let path = make(&home).map_err(|error| {
            NativeError::failed(format!(
                "couldn't make a folder in {}: {error}",
                home.display()
            ))
        })?;
        let git = has_git() && commit(&path);
        Ok(SampleFolder {
            path: path.to_string_lossy().into_owned(),
            git,
        })
    })
    .await?
}

/// Moves a sample project this app made to the Trash, with whatever is in
/// it by now. One that's gone already is fine, and any other folder is
/// refused.
#[tauri::command]
#[specta::specta]
pub async fn remove_sample_project(path: String) -> Result<(), NativeError> {
    native::blocking(move || {
        let path = PathBuf::from(path);
        match ours(&home()?, &path) {
            Ok(true) => native::trash(&path),
            Ok(false) => Ok(()),
            Err(reason) => Err(NativeError::failed(reason)),
        }
    })
    .await?
}

fn home() -> Result<PathBuf, NativeError> {
    maxhq_os::home::home_dir().ok_or_else(|| NativeError::failed("can't tell your home folder"))
}

/// Makes the folder in `home` with its files, under the first name that's
/// free.
fn make(home: &Path) -> io::Result<PathBuf> {
    for number in 1..=MOST {
        let path = home.join(match number {
            1 => NAME.to_owned(),
            _ => format!("{NAME}-{number}"),
        });
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
        return match FILES
            .iter()
            .try_for_each(|(name, text)| fs::write(path.join(name), text))
        {
            Ok(()) => Ok(path),
            Err(error) => {
                // Half a sample is no use, and it was made just now.
                let _ = fs::remove_dir_all(&path);
                Err(error)
            }
        };
    }
    Err(io::Error::other(format!(
        "there are {MOST} sample folders already"
    )))
}

/// Whether `path` is a sample folder in `home` that's still there, or why
/// it isn't one to take away.
fn ours(home: &Path, path: &Path) -> Result<bool, String> {
    let named = path.file_name().and_then(|name| name.to_str());
    let sample = named.is_some_and(|name| {
        name.strip_prefix(NAME).is_some_and(|rest| {
            rest.is_empty()
                || rest
                    .strip_prefix('-')
                    .is_some_and(|number| number.parse::<u32>().is_ok())
        })
    });
    if !sample || path.parent() != Some(home) {
        return Err(format!("{} isn't MaxHQ's sample project", path.display()));
    }
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.to_string()),
        Ok(found) if found.is_dir() && path.join(MARK).is_file() => Ok(true),
        Ok(_) => Err(format!("MaxHQ didn't make {}", path.display())),
    }
}

/// Whether git runs here. A Mac without Apple's command line tools has a
/// `git` that only asks to install them, so that one isn't tried.
fn has_git() -> bool {
    if cfg!(target_os = "macos") && !succeeds(Command::new("/usr/bin/xcode-select").arg("-p")) {
        return false;
    }
    succeeds(git(Path::new(".")).arg("--version"))
}

/// Makes the folder a repository with one commit, so what the agent
/// changes shows as a change. Without it the folder still works.
fn commit(path: &Path) -> bool {
    let steps: [&[&str]; 4] = [
        // With no template, so none of your own files come along.
        &["init", "--quiet", "--template="],
        // Older versions of git can't name the first branch as they start.
        &["symbolic-ref", "HEAD", "refs/heads/main"],
        &["add", "--all"],
        &["commit", "--quiet", "--message", "A page to start from"],
    ];
    let done = steps
        .iter()
        .all(|args| succeeds(git(path).args(args.iter())));
    if !done {
        let _ = fs::remove_dir_all(path.join(".git"));
    }
    done
}

/// git in `path`, as MaxHQ and without your hooks and signing.
fn git(path: &Path) -> Command {
    let mut git = Command::new("git");
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("GIT_") {
            git.env_remove(name);
        }
    }
    without_window(&mut git);
    git.current_dir(path).args([
        "-c",
        "user.name=MaxHQ",
        "-c",
        "user.email=sample@maxhq.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
    ]);
    git
}

fn succeeds(command: &mut Command) -> bool {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Home(PathBuf);

    impl Home {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir()
                .join(format!("maxhq-sample-test-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Home {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_second_sample_leaves_the_first_alone() {
        let home = Home::new("second");
        let first = make(&home.0).unwrap();
        assert_eq!(first, home.0.join("maxhq-sample"));
        fs::write(first.join("index.html"), "mine now").unwrap();
        let second = make(&home.0).unwrap();
        assert_eq!(second, home.0.join("maxhq-sample-2"));
        assert_eq!(
            fs::read_to_string(first.join("index.html")).unwrap(),
            "mine now"
        );
        let page = fs::read_to_string(second.join("index.html")).unwrap();
        assert!(page.contains("<h1>Hello</h1>"));
    }

    #[test]
    fn only_a_sample_made_here_goes() {
        let home = Home::new("ours");
        let sample = make(&home.0).unwrap();
        assert_eq!(ours(&home.0, &sample), Ok(true));
        assert_eq!(ours(&home.0, &home.0.join("maxhq-sample-3")), Ok(false));

        // A folder of yours with the name, but not the file that says so.
        let yours = home.0.join("maxhq-sample-2");
        fs::create_dir(&yours).unwrap();
        assert!(ours(&home.0, &yours).is_err());
        for other in ["maxhq-samples", "maxhq-sample-x", "code"] {
            let other = home.0.join(other);
            fs::create_dir(&other).unwrap();
            fs::write(other.join(MARK), "").unwrap();
            assert!(ours(&home.0, &other).is_err(), "{}", other.display());
        }
        // Nor one anywhere but in the home folder.
        assert!(ours(&home.0, &sample.join("maxhq-sample")).is_err());
        assert!(ours(&home.0, &home.0.join("code/../maxhq-sample")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_sample_stays() {
        let home = Home::new("link");
        let sample = make(&home.0).unwrap();
        let link = home.0.join("maxhq-sample-2");
        std::os::unix::fs::symlink(&sample, &link).unwrap();
        assert!(ours(&home.0, &link).is_err());
    }

    #[test]
    fn the_sample_starts_with_one_commit() {
        if !has_git() {
            return;
        }
        let home = Home::new("git");
        let sample = make(&home.0).unwrap();
        assert!(commit(&sample));
        let read = |args: &[&str]| {
            let output = git(&sample).args(args).output().unwrap();
            String::from_utf8(output.stdout).unwrap().trim().to_owned()
        };
        assert_eq!(read(&["rev-list", "--count", "HEAD"]), "1");
        assert_eq!(read(&["symbolic-ref", "--short", "HEAD"]), "main");
        assert_eq!(read(&["status", "--porcelain"]), "");
        assert_eq!(read(&["log", "-1", "--format=%an"]), "MaxHQ");
    }
}
