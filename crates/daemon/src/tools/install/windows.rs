// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The installer's steps on Windows, which has no sh. Each script in
//! [`scripts`](super::scripts) has a twin here that maxd runs itself, on
//! the device, with the same arguments, exit statuses and printout, so the
//! flow reads them the same way. Three things differ: a program is a file
//! with a Windows program's extension, as Windows has no mode bits,
//! `current` is a directory junction, and no links go in `bin`, since a
//! Windows program can't be linked to from another folder. The twins build
//! on every OS, and their tests run on each.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};

use super::scripts::{CHECK, FINISH, LOCK, PUBLISH, REMOVE, STAGE, UNLOCK, UNPACK};
use super::Error;
use crate::recipe::{ExecError, ExecOutput};

/// The extensions a Windows program has.
const PROGRAMS: [&str; 4] = ["exe", "cmd", "bat", "com"];

/// The archives `tar` unpacks. Windows' own `tar.exe` is bsdtar, which
/// unpacks a zip too.
const ARCHIVES: [&str; 7] = [
    ".tar.gz", ".tgz", ".tar.xz", ".tar.bz2", ".tbz2", ".tar", ".zip",
];

/// The files in a tool's folder that outlive a publish: the records an
/// install made and the link to the version in use.
const KEPT: [&str; 4] = ["current", "links", "script", "vendor"];

/// One of the scripts' twins.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    Lock,
    Unlock,
    Stage,
    Unpack,
    Check,
    Publish,
    Finish,
    Remove,
}

/// Each script, its twin and the name errors give it.
const STEPS: [(&str, Step, &str); 8] = [
    (LOCK, Step::Lock, "lock"),
    (UNLOCK, Step::Unlock, "unlock"),
    (STAGE, Step::Stage, "stage"),
    (UNPACK, Step::Unpack, "unpack"),
    (CHECK, Step::Check, "check"),
    (PUBLISH, Step::Publish, "publish"),
    (FINISH, Step::Finish, "finish"),
    (REMOVE, Step::Remove, "remove"),
];

fn twin(script: &str) -> Option<(Step, &'static str)> {
    STEPS
        .iter()
        .find(|(text, _, _)| *text == script)
        .map(|(_, step, name)| (*step, *name))
}

/// The name of `script`'s step, for an error.
pub(super) fn step(script: &str) -> &'static str {
    twin(script).map_or("script", |(_, name)| name)
}

/// Runs `script`'s twin with `args`, as sh would run the script.
pub(super) async fn run(script: &str, args: &[&str]) -> Result<ExecOutput, Error> {
    let Some((step, _)) = twin(script) else {
        return Err(Error::Exec(ExecError::Transport(
            "this step needs sh, which Windows doesn't have".to_owned(),
        )));
    };
    let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
    tokio::task::spawn_blocking(move || step.run(&args))
        .await
        .map_err(|err| Error::Exec(ExecError::Transport(err.to_string())))
}

/// Removes `path` and all in it, if it's there.
pub(super) async fn clear(path: &str) -> Result<(), Error> {
    let path = PathBuf::from(path);
    tokio::task::spawn_blocking(move || remove_all(&path))
        .await
        .map_err(|err| ExecError::Transport(err.to_string()))?
        .map_err(|err| Error::Exec(ExecError::Transport(err.to_string())))
}

/// A PowerShell script that sets each of `vars` as a variable holding its
/// value as plain text, then runs `script`. Progress bars stay off, as they
/// slow downloads, and what it prints is UTF-8.
pub(super) fn powershell_script(script: &str, vars: &[(&str, &str)]) -> String {
    let mut text = String::from(
        "$ProgressPreference = 'SilentlyContinue'\n\
         try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}\n",
    );
    for (name, value) in vars {
        debug_assert!(name.chars().all(|c| c.is_ascii_alphanumeric()));
        text.push_str(&format!(
            "${name} = {}\n",
            maxhq_core::shell::powershell::literal(value)
        ));
    }
    text.push_str(script);
    text
}

/// Whether `name` is a Windows program's.
pub(super) fn is_program(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| PROGRAMS.iter().any(|want| ext.eq_ignore_ascii_case(want)))
}

impl Step {
    fn run(self, args: &[String]) -> ExecOutput {
        let result = match self {
            Self::Lock => lock(args),
            Self::Unlock => unlock(args),
            Self::Stage => stage(args),
            Self::Unpack => unpack(args),
            Self::Check => check(args),
            Self::Publish => publish(args),
            Self::Finish => finish(args),
            Self::Remove => remove(args),
        };
        result.unwrap_or_else(|err| ExecOutput {
            status: 1,
            stdout: Vec::new(),
            stderr: err.to_string().into_bytes(),
        })
    }
}

fn exit(status: i32, stdout: String) -> ExecOutput {
    ExecOutput {
        status,
        stdout: stdout.into_bytes(),
        stderr: Vec::new(),
    }
}

fn ok() -> io::Result<ExecOutput> {
    Ok(exit(0, String::new()))
}

fn arg(args: &[String], at: usize) -> io::Result<&str> {
    args.get(at)
        .map(String::as_str)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "an argument is missing"))
}

/// [`LOCK`]: the tool's folder and the owner's token.
fn lock(args: &[String]) -> io::Result<ExecOutput> {
    let dir = Path::new(arg(args, 0)?);
    let token = arg(args, 1)?;
    fs::create_dir_all(dir)?;
    let path = dir.join(".lock");
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(mut file) => {
            writeln!(file, "{token}")?;
            ok()
        }
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            Ok(exit(3, fs::read_to_string(&path).unwrap_or_default()))
        }
        Err(err) => Err(err),
    }
}

/// [`UNLOCK`]: the tool's folder and the token.
fn unlock(args: &[String]) -> io::Result<ExecOutput> {
    let path = Path::new(arg(args, 0)?).join(".lock");
    let held = fs::read_to_string(&path).unwrap_or_default();
    if held.trim_end_matches(['\r', '\n']) == arg(args, 1)? {
        remove_all(&path)?;
    }
    ok()
}

/// [`STAGE`]: the tool's folder and the staging folder's name.
fn stage(args: &[String]) -> io::Result<ExecOutput> {
    let dir = Path::new(arg(args, 0)?);
    fs::create_dir_all(dir)?;
    clear_staging(dir)?;
    let staging = dir.join(arg(args, 1)?);
    fs::create_dir_all(staging.join("dl"))?;
    fs::create_dir_all(staging.join("files"))?;
    ok()
}

/// [`UNPACK`]: the staging folder, the target and the downloads' names.
fn unpack(args: &[String]) -> io::Result<ExecOutput> {
    let staging = PathBuf::from(arg(args, 0)?);
    let target = arg(args, 1)?;
    let files = staging.join("files");
    for name in args.iter().skip(2) {
        let unpacked = staging.join("x");
        remove_all(&unpacked)?;
        fs::create_dir(&unpacked)?;
        let download = staging.join("dl").join(name);
        if ARCHIVES.iter().any(|end| name.ends_with(end)) {
            untar(&download, &unpacked)?;
        } else {
            fs::copy(&download, unpacked.join(name))?;
        }
        let mut from = unpacked.clone();
        if let [one] = entries(&unpacked)?.as_slice()
            && is_folder(one)
        {
            from.clone_from(one);
        }
        let home = from.join("Contents").join("Home");
        if home.is_dir() {
            from = home;
        }
        for entry in entries(&from)? {
            let name = entry.file_name().unwrap_or_default().to_string_lossy();
            let to = files.join(without_target(&name, target));
            remove_all(&to)?;
            fs::rename(&entry, &to)?;
        }
        remove_all(&unpacked)?;
        remove_all(&download)?;
    }
    let mut programs = Vec::new();
    for entry in entries(&files)? {
        let name = entry.file_name().unwrap_or_default().to_string_lossy();
        if is_folder(&entry) {
            for inner in entries(&entry)? {
                let inner_name = inner.file_name().unwrap_or_default().to_string_lossy();
                if is_file(&inner) && is_program(&inner_name) {
                    programs.push(format!("./{name}/{inner_name}"));
                }
            }
        } else if is_file(&entry) && is_program(&name) {
            programs.push(format!("./{name}"));
        }
    }
    programs.sort();
    Ok(exit(0, lines(&programs)))
}

/// [`CHECK`]: a version's folder.
fn check(args: &[String]) -> io::Result<ExecOutput> {
    let dir = Path::new(arg(args, 0)?);
    let Ok(record) = fs::read_to_string(dir.join(".install-complete")) else {
        return Ok(exit(1, String::new()));
    };
    let whole = record
        .lines()
        .filter_map(|line| line.strip_prefix("entry "))
        .all(|entry| is_file(&dir.join(entry)));
    Ok(exit(if whole { 0 } else { 1 }, String::new()))
}

/// [`PUBLISH`]: the tool's folder, the staging folder's name, the version,
/// the folder for links, whether to replace, the record and the links.
/// Windows gets no links, so the last three go unused.
fn publish(args: &[String]) -> io::Result<ExecOutput> {
    let dir = PathBuf::from(arg(args, 0)?);
    let staging = dir.join(arg(args, 1)?);
    let version = arg(args, 2)?;
    let record = arg(args, 5)?;
    let staged = staging.join("files");
    if staged.is_dir() {
        fs::write(staged.join(".install-complete"), format!("{record}\n"))?;
        remove_all(&dir.join(version))?;
        fs::rename(&staged, dir.join(version))?;
    }
    remove_all(&staging)?;
    let current = dir.join("current");
    let before = maxhq_os::link::resolve(&current).ok().and_then(|path| {
        path.file_name()
            .map(|name| name.to_string_lossy().into_owned())
    });
    maxhq_os::link::point(&current, &absolute(&dir.join(version))?)?;
    fs::write(dir.join("links"), "")?;
    for entry in entries(&dir)? {
        let name = entry.file_name().unwrap_or_default().to_string_lossy();
        if name.starts_with('.')
            || name == version
            || Some(name.as_ref()) == before.as_deref()
            || KEPT.contains(&name.as_ref())
        {
            continue;
        }
        // A version a running program still holds stays until the next
        // publish.
        let _ = remove_all(&entry);
    }
    ok()
}

/// [`FINISH`]: the tool's folder, the version and the program the tool's
/// own installer made.
fn finish(args: &[String]) -> io::Result<ExecOutput> {
    let dir = Path::new(arg(args, 0)?);
    clear_staging(dir)?;
    fs::write(dir.join("script"), format!("{}\n", arg(args, 1)?))?;
    fs::write(dir.join("links"), format!("{}\n", arg(args, 2)?))?;
    ok()
}

/// [`REMOVE`]: the tool's folder. It exits 4 when MaxHQ installed nothing
/// there. A tool winget or npm installed has its `vendor` record, and the
/// flow has run its uninstaller first.
fn remove(args: &[String]) -> io::Result<ExecOutput> {
    let dir = PathBuf::from(arg(args, 0)?);
    let current = fs::symlink_metadata(dir.join("current")).is_ok();
    let script = dir.join("script").is_file();
    if !current && !script && !dir.join("vendor").is_file() {
        let _ = fs::remove_file(dir.join(".lock"));
        let _ = fs::remove_dir(&dir);
        return Ok(exit(4, String::new()));
    }
    let links = fs::read_to_string(dir.join("links")).unwrap_or_default();
    for link in links.lines().map(str::trim).filter(|link| !link.is_empty()) {
        let link = Path::new(link);
        let ours = script || maxhq_os::link::resolve(link).is_ok_and(|to| inside(&to, &dir));
        if ours {
            let _ = remove_all(link);
        }
    }
    remove_all(&dir)?;
    ok()
}

/// Removes every `.staging-*` folder in `dir`.
fn clear_staging(dir: &Path) -> io::Result<()> {
    for entry in entries(dir)? {
        let name = entry.file_name().unwrap_or_default().to_string_lossy();
        if name.starts_with(".staging-") {
            remove_all(&entry)?;
        }
    }
    Ok(())
}

/// What's in `dir`, in no order.
fn entries(dir: &Path) -> io::Result<Vec<PathBuf>> {
    fs::read_dir(dir)?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect()
}

/// A folder, not a link or junction to one.
fn is_folder(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// A file, not a link to one.
fn is_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file())
}

/// Removes `path` and all in it, if it's there. A link or junction goes
/// without what it points at.
fn remove_all(path: &Path) -> io::Result<()> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    if meta.file_type().is_symlink() {
        // A junction or a link to a folder is removed as a folder.
        fs::remove_file(path).or_else(|_| fs::remove_dir(path))
    } else if meta.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

/// `name` without its `-<target>` end, kept before a program's extension,
/// so `codex-<target>.exe` is `codex.exe`.
fn without_target(name: &str, target: &str) -> String {
    let end = format!("-{target}");
    if let Some(base) = name.strip_suffix(&end) {
        return base.to_owned();
    }
    for ext in PROGRAMS {
        if let Some(base) = name.strip_suffix(&format!("{end}.{ext}")) {
            return format!("{base}.{ext}");
        }
    }
    name.to_owned()
}

/// Whether `path` is inside `dir`, comparing as Windows does: either slash
/// and any case.
fn inside(path: &Path, dir: &Path) -> bool {
    let plain = |path: &Path| {
        let text = path.to_string_lossy().replace('\\', "/").to_lowercase();
        text.strip_prefix("//?/").map(str::to_owned).unwrap_or(text)
    };
    let dir = plain(dir);
    plain(path).starts_with(&format!("{}/", dir.trim_end_matches('/')))
}

fn absolute(path: &Path) -> io::Result<PathBuf> {
    if path.is_absolute() {
        Ok(path.to_owned())
    } else {
        Ok(std::env::current_dir()?.join(path))
    }
}

fn lines(items: &[String]) -> String {
    items.iter().map(|item| format!("{item}\n")).collect()
}

/// Unpacks `archive` into `into` with `tar`.
fn untar(archive: &Path, into: &Path) -> io::Result<()> {
    let output = crate::drive::programs::std_command(tar_program())
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(into)
        .output()?;
    if output.status.success() {
        return Ok(());
    }
    Err(io::Error::other(format!(
        "tar couldn't unpack {}: {}",
        archive.display(),
        String::from_utf8_lossy(&output.stderr).trim()
    )))
}

/// Windows' own `tar.exe`, ahead of any other on `PATH`: Git's GNU tar
/// reads `C:` in a path as a remote host.
fn tar_program() -> PathBuf {
    if let Some(root) = std::env::var_os("SystemRoot") {
        let tar = Path::new(&root).join("System32").join("tar.exe");
        if tar.is_file() {
            return tar;
        }
    }
    PathBuf::from("tar")
}

#[cfg(test)]
mod tests;
