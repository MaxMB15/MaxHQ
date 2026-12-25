// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the tools wrote in a Python virtual environment: `venv`, `virtualenv`
//! or `uv`, which made it, and `pip` or `uv`, which installed packages in it.
//! It has a `.gitignore` that hides all of it, and people make one right in a
//! folder with their own `bin` or `lib`. So a file counts as the tools' only
//! by its place and what they say of it, and any other is somebody's.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::leftovers::{names_in, starts_with, CACHE_MARK, CACHE_TAG};

/// The variables that a virtual environment's activation scripts set, besides
/// the old values they keep. One that sets another was changed.
const ACTIVATES: [&str; 9] = [
    "VIRTUAL_ENV",
    "VIRTUAL_ENV_PROMPT",
    "PATH",
    "PS1",
    "PYTHONHOME",
    "SCRIPT_PATH",
    "TCL_LIBRARY",
    "TK_LIBRARY",
    "PKG_CONFIG_PATH",
];

/// How far apart the activation scripts of one environment are written at
/// most.
const TOGETHER: Duration = Duration::from_secs(2);

/// Tells what the tools wrote in the virtual environment at `dir`, which has
/// `all` at its top, from the names of the rest: the Python in it with its
/// packages, the scripts that turn it on, and the files each package says it
/// put elsewhere in it.
pub(super) fn parts(dir: &Path, all: Vec<OsString>) -> io::Result<(Vec<PathBuf>, Vec<OsString>)> {
    let (mut made, mut rest) = (Vec::new(), Vec::new());
    let mut left = Vec::new();
    let mut packages = Vec::new();
    for name in all {
        let path = dir.join(&name);
        let meta = path.symlink_metadata()?;
        let text = || fs::read_to_string(&path).unwrap_or_default();
        let own = match name.to_str().unwrap_or("") {
            "lib" | "lib64" | "Lib" if meta.is_dir() => {
                for one in names_in(&path)? {
                    let part = path.join(&one);
                    let site = part.join("site-packages");
                    let of = if site.is_dir() { site } else { part.clone() };
                    let python = is_python(&one) || one == "site-packages";
                    if python && part.symlink_metadata()?.is_dir() {
                        packages.push(of);
                        made.push(part);
                    } else {
                        rest.push(Path::new(&name).join(one).into());
                    }
                }
                continue;
            }
            "lib64" => fs::read_link(&path).is_ok_and(|to| to == Path::new("lib")),
            "pyvenv.cfg" => true,
            ".lock" => meta.is_file() && meta.len() == 0,
            CACHE_MARK => meta.is_file() && starts_with(&path, CACHE_TAG)?,
            // It has git ignore all of the environment.
            ".gitignore" => (meta.is_file() && meta.len() < 1_000)
                .then(text)
                .is_some_and(|text| {
                    text.lines()
                        .all(|line| line == "*" || line.starts_with('#'))
                }),
            _ if meta.is_dir() => {
                left.push(PathBuf::from(name));
                continue;
            }
            _ => false,
        };
        if own {
            made.push(path);
        } else {
            rest.push(name);
        }
    }
    let mut listed = HashMap::new();
    for site in packages {
        list_outside(dir, &site, &mut listed)?;
    }
    while let Some(folder) = left.pop() {
        let names = names_in(&dir.join(&folder))?;
        if names.iter().any(|name| name == ".git") {
            rest.push(folder.into());
            continue;
        }
        let programs = folder == Path::new("bin") || folder == Path::new("Scripts");
        let scripts = if programs {
            own_scripts(&dir.join(&folder), &names)?
        } else {
            Vec::new()
        };
        for name in names {
            let at = folder.join(&name);
            let path = dir.join(&at);
            let meta = path.symlink_metadata()?;
            if meta.is_dir() {
                left.push(at);
                continue;
            }
            let of_a_package = (listed.get(&at))
                .is_some_and(|size| meta.is_file() && size.is_none_or(|size| size == meta.len()));
            if of_a_package || (programs && is_python(&name)) || scripts.contains(&name) {
                made.push(path);
            } else {
                rest.push(at.into());
            }
        }
    }
    Ok((made, rest))
}

/// Whether `name` is Python's own, with or without its version, such as
/// `python3.14` or `pythonw.exe`.
fn is_python(name: &OsString) -> bool {
    let version = (name.to_str())
        .map(|name| name.strip_suffix(".exe").unwrap_or(name))
        .and_then(|name| name.strip_prefix("python"));
    version.is_some_and(|version| {
        version
            .trim_end_matches(['t', 'w'])
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.')
    })
}

/// Adds the files that the packages in `site` put elsewhere in the environment
/// at `dir` to `listed`, each with its size when that's written down.
fn list_outside(
    dir: &Path,
    site: &Path,
    listed: &mut HashMap<PathBuf, Option<u64>>,
) -> io::Result<()> {
    let from = site.strip_prefix(dir).unwrap_or(site);
    for name in names_in(site)? {
        if Path::new(&name)
            .extension()
            .is_none_or(|end| end != "dist-info")
        {
            continue;
        }
        let Ok(record) = fs::read_to_string(site.join(&name).join("RECORD")) else {
            continue;
        };
        // A file, its hash and its size, with a comma between them.
        for line in record.lines().filter(|line| line.starts_with("..")) {
            let mut parts = line.rsplitn(3, ',');
            let (size, _hash, file) = (parts.next(), parts.next(), parts.next());
            let mut at = from.to_owned();
            for part in Path::new(file.unwrap_or("")).components() {
                match part {
                    Component::ParentDir => {
                        at.pop();
                    }
                    part => at.push(part),
                }
            }
            listed.insert(at, size.and_then(|size| size.parse().ok()));
        }
    }
    Ok(())
}

/// The scripts among `names` in the folder at `dir` that turn a virtual
/// environment on or off and are as they were made: written together, and
/// setting nothing of anybody's.
fn own_scripts(dir: &Path, names: &[OsString]) -> io::Result<Vec<OsString>> {
    let mut scripts = Vec::new();
    for name in names {
        let shown = name.to_str().unwrap_or("").to_ascii_lowercase();
        let (stem, _) = shown.split_once('.').unwrap_or((&shown, ""));
        let meta = dir.join(name).symlink_metadata()?;
        if matches!(stem, "activate" | "activate_this" | "deactivate" | "pydoc") && meta.is_file() {
            scripts.push((name, meta.modified()?));
        }
    }
    let first = scripts.iter().map(|(_, written)| *written).min();
    let own = |(name, written): &(&OsString, SystemTime)| {
        let text = fs::read_to_string(dir.join(name)).unwrap_or_default();
        first.is_some_and(|first| *written <= first + TOGETHER) && !sets_more(&text)
    };
    scripts.retain(own);
    Ok(scripts.into_iter().map(|(name, _)| name.clone()).collect())
}

/// Whether an activation script sets a variable that isn't its own, in any
/// of the shells there's one for.
fn sets_more(script: &str) -> bool {
    script.lines().any(|line| {
        let line = line.trim_start().to_ascii_uppercase();
        let set = (["EXPORT ", "SETENV ", "SET -GX ", "$ENV:"].iter())
            .find_map(|start| line.strip_prefix(start));
        set.is_some_and(|rest| {
            let name = rest
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                .next();
            name.is_some_and(|name| !name.starts_with("_OLD_") && !ACTIVATES.contains(&name))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    #[test]
    fn python_is_told_by_its_whole_name() {
        for name in ["python", "python3", "python3.14t", "pythonw.exe"] {
            assert!(is_python(&name.into()), "{name}");
        }
        for name in ["python-notes", "python.md", "pythonic", "mypython3", "pip"] {
            assert!(!is_python(&name.into()), "{name}");
        }
    }

    #[test]
    fn a_script_that_sets_something_of_yours_isnt_the_tools() {
        let own = "_OLD_VIRTUAL_PATH=\"$PATH\"\nexport PATH\n    export VIRTUAL_ENV=/a/.venv\n\
                   set -gx _OLD_VIRTUAL_PATH $PATH\nsetenv VIRTUAL_ENV_PROMPT a\n\
                   $Env:PATH = \"x\"\nexport TCL_LIBRARY\n";
        assert!(!sets_more(own));
        for more in [
            "export API_KEY=mine",
            "  set -gx API_KEY mine",
            "setenv API_KEY mine",
            "$env:API_KEY = 'mine'",
        ] {
            assert!(sets_more(&format!("{own}{more}\n")), "{more}");
        }
    }

    #[test]
    fn a_script_you_wrote_in_later_isnt_the_tools() {
        let temp = TempDir::new();
        let names: Vec<OsString> = ["activate", "activate.fish", "deploy.sh"]
            .map(OsString::from)
            .to_vec();
        for name in &names {
            fs::write(temp.path().join(name), "deactivate () {}\n").unwrap();
        }
        assert_eq!(own_scripts(temp.path(), &names).unwrap(), names[..2]);
        let later = SystemTime::now() + Duration::from_secs(60);
        maxhq_os::fsmode::set_modified(&temp.path().join("activate"), later).unwrap();
        assert_eq!(own_scripts(temp.path(), &names).unwrap(), names[1..2]);
    }
}
