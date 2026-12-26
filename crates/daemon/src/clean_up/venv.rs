// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the tools wrote in a Python virtual environment: `venv`, `virtualenv`
//! or `uv`, which made it, and `pip` or `uv`, which installed packages in it.
//! It has a `.gitignore` that hides all of it, and people make one right in a
//! folder with their own `bin` or `lib`, or change a package in it. So a file
//! counts as the tools' only by its place and what they say of it, and any
//! other is somebody's.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::leftovers::{made_file, names_in, starts_with, CACHE_MARK, CACHE_TAG};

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

/// What `virtualenv` and `uv` put beside the packages, which no package lists.
const BESIDE: [&str; 2] = ["_virtualenv.py", "_virtualenv.pth"];

/// The files that packages say they put in an environment, from its top, each
/// with its size when that's written down.
type Listed = HashMap<PathBuf, Option<u64>>;

/// How far apart the activation scripts of one environment are written at
/// most.
const TOGETHER: Duration = Duration::from_secs(2);

/// Tells what the tools wrote in the virtual environment at `dir`, which has
/// `all` at its top, from the names of the rest: the links and programs that
/// are its Python, the scripts that turn it on, and each file a package lists
/// that's still as large as it says.
pub(super) fn parts(dir: &Path, all: Vec<OsString>) -> io::Result<(Vec<PathBuf>, Vec<OsString>)> {
    let mut listed = Listed::new();
    for site in packages(dir, &all)? {
        for name in BESIDE {
            listed.insert(site.join(name), None);
        }
        list(dir, &site, &mut listed)?;
    }
    // Only folders where the tools write are looked through here.
    let programs = [Path::new("bin"), Path::new("Scripts")];
    let mut theirs: HashSet<&Path> = programs.into();
    for file in listed.keys() {
        let above = file.ancestors().skip(1);
        for folder in above.take_while(|one| !one.as_os_str().is_empty()) {
            if !theirs.insert(folder) {
                break;
            }
        }
    }
    let (mut made, mut rest) = (Vec::new(), Vec::new());
    let mut left = vec![(PathBuf::new(), all)];
    while let Some((folder, names)) = left.pop() {
        let top = folder.as_os_str().is_empty();
        let program = programs.contains(&folder.as_path());
        let scripts = match program {
            true => own_scripts(&dir.join(&folder), &names)?,
            false => Vec::new(),
        };
        for name in names {
            let at = folder.join(&name);
            let path = dir.join(&at);
            let meta = path.symlink_metadata()?;
            if meta.is_dir() {
                let inside = match theirs.contains(at.as_path()) {
                    true => names_in(&path)?,
                    false => Vec::new(),
                };
                if inside.is_empty() || inside.iter().any(|name| name == ".git") {
                    rest.push(at.into());
                } else {
                    left.push((at, inside));
                }
                continue;
            }
            let of_a_package = (listed.get(&at))
                .is_some_and(|size| meta.is_file() && size.is_none_or(|size| size == meta.len()));
            let own = of_a_package
                || (top && at_top(&path, &name, &meta)?)
                || (program && (scripts.contains(&name) || runs_python(&path, &name, &meta)))
                || made_file(&path, &meta)?;
            if own {
                made.push(path);
            } else {
                rest.push(at.into());
            }
        }
    }
    Ok((made, rest))
}

/// The folders its packages are in, from the top of the environment at `dir`:
/// `lib/python3.14/site-packages`, and `Lib/site-packages` on Windows.
fn packages(dir: &Path, all: &[OsString]) -> io::Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    for lib in ["lib", "lib64", "Lib"] {
        // By its name as the disk has it: a Mac's takes `Lib` for `lib`.
        let path = dir.join(lib);
        if !all.iter().any(|name| name == lib) || !path.symlink_metadata()?.is_dir() {
            continue;
        }
        for name in names_in(&path)? {
            let version = name
                .to_str()
                .is_some_and(|name| is_python(name) && name.contains(|c: char| c.is_ascii_digit()));
            let site = match version {
                true => Path::new(lib).join(&name).join("site-packages"),
                false if name == "site-packages" => Path::new(lib).join(&name),
                false => continue,
            };
            if (dir.join(&site).symlink_metadata()).is_ok_and(|meta| meta.is_dir()) {
                found.push(site);
            }
        }
    }
    Ok(found)
}

/// Whether the file called `name` is one that the tools put at the top.
fn at_top(path: &Path, name: &OsString, meta: &fs::Metadata) -> io::Result<bool> {
    let name = name.to_str().unwrap_or("");
    if name == "lib64" {
        return Ok(fs::read_link(path).is_ok_and(|to| to == Path::new("lib")));
    }
    Ok(meta.is_file()
        && match name {
            "pyvenv.cfg" => true,
            ".lock" => meta.len() == 0,
            CACHE_MARK => starts_with(path, CACHE_TAG)?,
            // It has git ignore all of the environment.
            ".gitignore" => (fs::read_to_string(path).unwrap_or_default().lines())
                .all(|line| line == "*" || line.starts_with('#')),
            _ => false,
        })
}

/// Whether the program called `name` is the environment's Python, by its name
/// or as a link to it. Python 3.14 makes one that's called `𝜋thon`.
fn runs_python(path: &Path, name: &OsString, meta: &fs::Metadata) -> bool {
    let is = |name: Option<&str>| name.is_some_and(is_python);
    let leads_to = || {
        let to = fs::read_link(path).unwrap_or_default();
        is(to.file_name().and_then(|name| name.to_str()))
    };
    is(name.to_str()) || (meta.is_symlink() && leads_to())
}

/// Whether `name` is Python's own, with or without its version, such as
/// `python3.14` or `pythonw.exe`.
fn is_python(name: &str) -> bool {
    let name = name.strip_suffix(".exe").unwrap_or(name);
    name.strip_prefix("python").is_some_and(|version| {
        version
            .trim_end_matches(['t', 'w'])
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.')
    })
}

/// Adds the files that the packages in the folder `site` of the environment at
/// `dir` say they put in it to `listed`.
fn list(dir: &Path, site: &Path, listed: &mut Listed) -> io::Result<()> {
    for name in names_in(&dir.join(site))? {
        if Path::new(&name)
            .extension()
            .is_none_or(|end| end != "dist-info")
        {
            continue;
        }
        let Ok(record) = fs::read_to_string(dir.join(site).join(&name).join("RECORD")) else {
            continue;
        };
        // A file, its hash and its size, with a comma between them.
        for line in record.lines() {
            let mut parts = line.rsplitn(3, ',');
            let (size, _hash, file) = (parts.next(), parts.next(), parts.next());
            let Some(file) = file else { continue };
            let mut at = site.to_owned();
            for part in Path::new(file.trim_matches('"')).components() {
                match part {
                    Component::ParentDir => {
                        at.pop();
                    }
                    part => at.push(part),
                }
            }
            listed.insert(at, size.and_then(|size| size.trim().parse().ok()));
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

/// Whether an activation script sets a variable that isn't its own or reads
/// another file, in any of the shells there's one for.
fn sets_more(script: &str) -> bool {
    script.lines().any(|line| {
        let line = line.trim_start().to_ascii_uppercase();
        if line.starts_with("SOURCE ") || line.starts_with(". ") {
            return true;
        }
        // Nushell's names two of its own this way.
        if ["DEACTIVATE", "PYDOC"]
            .iter()
            .any(|own| line.starts_with(&format!("EXPORT ALIAS {own} ")))
        {
            return false;
        }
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
            assert!(is_python(name), "{name}");
        }
        for name in ["python-notes", "python.md", "pythonic", "mypython3", "pip"] {
            assert!(!is_python(name), "{name}");
        }
    }

    /// Whether anything but folders is at `path` or in it.
    fn holds_a_file(path: &Path) -> bool {
        !path.symlink_metadata().unwrap().is_dir()
            || (names_in(path).unwrap().iter()).any(|name| holds_a_file(&path.join(name)))
    }

    /// What isn't the tools' in the environment at `dir`, without its folders
    /// that hold no file, such as the `include/python3.12` of some Pythons.
    fn others(dir: &Path) -> Vec<String> {
        let (_, rest) = parts(dir, names_in(dir).unwrap()).unwrap();
        let mut names: Vec<String> = (rest.into_iter())
            .filter(|name| holds_a_file(&dir.join(name)))
            .map(|name| name.to_string_lossy().replace('\\', "/"))
            .collect();
        names.sort();
        names
    }

    /// Environments as the tools on this device really make them.
    #[test]
    fn what_the_tools_really_write_is_theirs() {
        let temp = TempDir::new();
        for (tool, before) in [
            ("python3", &["-m", "venv"][..]),
            ("python", &["-m", "venv"]),
            ("uv", &["venv", "--offline", "--no-python-downloads", "-q"]),
        ] {
            let dir = temp.path().join(tool);
            let made = std::process::Command::new(tool)
                .args(before)
                .arg(&dir)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
            if !made.is_ok_and(|status| status.success()) {
                eprintln!("there's no {tool} here that makes one");
                continue;
            }
            assert_eq!(others(&dir), Vec::<String>::new(), "{tool}");
            // Yours are, wherever they are.
            let sites = packages(&dir, &names_in(&dir).unwrap()).unwrap();
            let site = sites.first().expect("it has a place for packages");
            fs::write(dir.join(site).join("mine.pth"), "../src\n").unwrap();
            let name = format!("{}/mine.pth", site.to_string_lossy().replace('\\', "/"));
            assert_eq!(others(&dir), [name], "{tool}");
        }
    }

    #[test]
    fn a_script_that_sets_something_of_yours_isnt_the_tools() {
        let own = "_OLD_VIRTUAL_PATH=\"$PATH\"\nexport PATH\n    export VIRTUAL_ENV=/a/.venv\n\
                   set -gx _OLD_VIRTUAL_PATH $PATH\nsetenv VIRTUAL_ENV_PROMPT a\n\
                   $Env:PATH = \"x\"\nexport TCL_LIBRARY\n\
                   export alias deactivate = overlay hide activate\n";
        assert!(!sets_more(own));
        for more in [
            "export API_KEY=mine",
            "  set -gx API_KEY mine",
            "setenv API_KEY mine",
            "$env:API_KEY = 'mine'",
            "export alias k = kubectl",
            "source ../secrets.sh",
            ". ../secrets.sh",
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
