// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The Windows twins' tests. They run on every OS, each in a folder of its
//! own, and read the twins' answers as the flow reads the scripts'.

use std::fs;
use std::path::Path;

use super::*;
use crate::observe::claude::tests::scratch;

const TARGET: &str = "x86_64-pc-windows-msvc";

fn args(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn out(output: &ExecOutput) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn write(path: &Path, body: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
}

/// Packs `folder` in `from` into the tar.gz `archive`, with the `tar` the
/// twins unpack with.
fn pack(from: &Path, folder: &str, archive: &Path) {
    let output = crate::drive::programs::std_command(tar_program())
        .arg("-czf")
        .arg(archive)
        .arg("-C")
        .arg(from)
        .arg(folder)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn the_lock_has_one_owner_and_only_it_drops_the_lock() {
    let temp = scratch();
    let dir = text(&temp.join("tool"));
    let taken = lock(&args(&[&dir, "first"])).unwrap();
    assert_eq!(taken.status, 0);
    let held = lock(&args(&[&dir, "second"])).unwrap();
    assert_eq!((held.status, out(&held).trim()), (3, "first"));

    unlock(&args(&[&dir, "second"])).unwrap();
    assert!(temp.join("tool/.lock").is_file());
    unlock(&args(&[&dir, "first"])).unwrap();
    assert!(!temp.join("tool/.lock").exists());
    assert_eq!(lock(&args(&[&dir, "second"])).unwrap().status, 0);
}

#[test]
fn staging_clears_what_an_earlier_install_left() {
    let temp = scratch();
    write(&temp.join("tool/.staging-old/files/x.exe"), "old");
    write(&temp.join("tool/1.0/x.exe"), "kept");
    let staged = stage(&args(&[&text(&temp.join("tool")), ".staging-new"])).unwrap();
    assert_eq!(staged.status, 0);
    assert!(!temp.join("tool/.staging-old").exists());
    assert!(temp.join("tool/.staging-new/dl").is_dir());
    assert!(temp.join("tool/.staging-new/files").is_dir());
    assert!(temp.join("tool/1.0/x.exe").is_file());
}

#[test]
fn unpacking_lifts_one_folder_drops_the_target_and_lists_programs() {
    let temp = scratch();
    let staging = temp.join(".staging-a");
    fs::create_dir_all(staging.join("files")).unwrap();
    fs::create_dir_all(staging.join("dl")).unwrap();
    let source = temp.join("source");
    write(&source.join("pkg/bin/tool.exe"), "tool");
    write(&source.join("pkg/bin/helper.cmd"), "helper");
    write(&source.join("pkg/bin/notes.txt"), "notes");
    write(&source.join(format!("pkg/codex-{TARGET}.exe")), "codex");
    write(&source.join("pkg/README"), "read me");
    write(&source.join("pkg/lib/deep/inner.exe"), "too deep");
    pack(
        &source,
        "pkg",
        &staging.join(format!("dl/pkg-{TARGET}.tar.gz")),
    );
    write(&staging.join(format!("dl/uv-{TARGET}.exe")), "uv");

    let unpacked = unpack(&args(&[
        &text(&staging),
        TARGET,
        &format!("pkg-{TARGET}.tar.gz"),
        &format!("uv-{TARGET}.exe"),
    ]))
    .unwrap();
    assert_eq!(
        unpacked.status,
        0,
        "{}",
        String::from_utf8_lossy(&unpacked.stderr)
    );
    assert_eq!(
        out(&unpacked),
        "./bin/helper.cmd\n./bin/tool.exe\n./codex.exe\n./uv.exe\n"
    );
    let files = staging.join("files");
    assert_eq!(
        fs::read_to_string(files.join("codex.exe")).unwrap(),
        "codex"
    );
    assert!(files.join("README").is_file());
    assert!(files.join("lib/deep/inner.exe").is_file());
    assert!(!staging.join("x").exists());
    assert_eq!(fs::read_dir(staging.join("dl")).unwrap().count(), 0);
}

#[test]
fn unpacking_a_mac_bundle_starts_at_its_home() {
    let temp = scratch();
    let staging = temp.join(".staging-a");
    fs::create_dir_all(staging.join("files")).unwrap();
    fs::create_dir_all(staging.join("dl")).unwrap();
    let source = temp.join("source");
    write(&source.join("jdk-21/Contents/Home/bin/java.exe"), "java");
    write(&source.join("jdk-21/Contents/Info.plist"), "plist");
    pack(&source, "jdk-21", &staging.join("dl/jdk.tar.gz"));

    let unpacked = unpack(&args(&[&text(&staging), TARGET, "jdk.tar.gz"])).unwrap();
    assert_eq!(out(&unpacked), "./bin/java.exe\n");
    assert!(!staging.join("files/Info.plist").exists());
}

#[test]
fn a_version_is_whole_when_its_record_s_programs_are_there() {
    let temp = scratch();
    let version = temp.join("1.0");
    write(&version.join("bin/tool.exe"), "tool");
    let dir = text(&version);
    assert_eq!(check(&args(&[&dir])).unwrap().status, 1);
    write(
        &version.join(".install-complete"),
        "version 1.0\nentry bin/tool.exe\n",
    );
    assert_eq!(check(&args(&[&dir])).unwrap().status, 0);
    write(
        &version.join(".install-complete"),
        "version 1.0\nentry bin/tool.exe\nentry bin/gone.exe\n",
    );
    assert_eq!(check(&args(&[&dir])).unwrap().status, 1);
}

/// Stages `version` of the tool in `dir` and publishes it.
fn publish_version(dir: &Path, version: &str) -> ExecOutput {
    let staging = format!(".staging-{version}");
    stage(&args(&[&text(dir), &staging])).unwrap();
    write(&dir.join(&staging).join("files/tool.exe"), version);
    let record = format!("version {version}\nentry tool.exe");
    publish(&args(&[
        &text(dir),
        &staging,
        version,
        &text(&dir.join("bin")),
        "0",
        &record,
        "tool",
        "tool.exe",
    ]))
    .unwrap()
}

#[test]
fn publishing_points_current_at_the_version_and_keeps_the_one_before() {
    let temp = scratch();
    let dir = temp.join("tool");
    write(&dir.join("vendor"), "version 0.9\n");
    write(&dir.join(".lock"), "me\n");
    for version in ["1.0", "1.1", "1.2"] {
        let published = publish_version(&dir, version);
        assert_eq!(
            published.status,
            0,
            "{}",
            String::from_utf8_lossy(&published.stderr)
        );
        assert_eq!(out(&published), "");
    }

    let current = maxhq_os::link::resolve(&dir.join("current")).unwrap();
    assert_eq!(current.file_name().unwrap(), "1.2");
    assert_eq!(
        fs::read_to_string(dir.join("current/tool.exe")).unwrap(),
        "1.2"
    );
    assert_eq!(
        fs::read_to_string(dir.join("1.2/.install-complete")).unwrap(),
        "version 1.2\nentry tool.exe\n"
    );
    assert_eq!(check(&args(&[&text(&dir.join("1.2"))])).unwrap().status, 0);
    assert!(dir.join("1.1").is_dir());
    assert!(!dir.join("1.0").exists());
    assert!(!dir.join(".staging-1.2").exists());
    assert!(dir.join("vendor").is_file());
    assert!(dir.join(".lock").is_file());
    assert_eq!(fs::read_to_string(dir.join("links")).unwrap(), "");
    assert!(!dir.join("bin").exists());
}

#[test]
fn publishing_again_moves_only_current() {
    let temp = scratch();
    let dir = temp.join("tool");
    publish_version(&dir, "1.0");
    publish_version(&dir, "1.1");
    let again = publish(&args(&[
        &text(&dir),
        ".staging-none",
        "1.0",
        &text(&dir.join("bin")),
        "0",
        "unused",
    ]))
    .unwrap();
    assert_eq!(again.status, 0);
    let current = maxhq_os::link::resolve(&dir.join("current")).unwrap();
    assert_eq!(current.file_name().unwrap(), "1.0");
    assert!(dir.join("1.1").is_dir());
    assert_eq!(
        fs::read_to_string(dir.join("1.0/.install-complete")).unwrap(),
        "version 1.0\nentry tool.exe\n"
    );
}

#[test]
fn finishing_records_the_tool_s_own_install() {
    let temp = scratch();
    let dir = temp.join("tool");
    write(&dir.join(".staging-a/dl/install.ps1"), "script");
    let finished = finish(&args(&[
        &text(&dir),
        "2.0",
        "C:\\Users\\me\\.local\\bin\\tool.exe",
    ]))
    .unwrap();
    assert_eq!(finished.status, 0);
    assert!(!dir.join(".staging-a").exists());
    assert_eq!(fs::read_to_string(dir.join("script")).unwrap(), "2.0\n");
    assert_eq!(
        fs::read_to_string(dir.join("links")).unwrap(),
        "C:\\Users\\me\\.local\\bin\\tool.exe\n"
    );
}

#[test]
fn removing_where_maxhq_installed_nothing_exits_4() {
    let temp = scratch();
    let dir = temp.join("tool");
    lock(&args(&[&text(&dir), "me"])).unwrap();
    let removed = remove(&args(&[&text(&dir)])).unwrap();
    assert_eq!(removed.status, 4);
    assert!(!dir.exists());
}

#[test]
fn removing_takes_the_folder_and_what_the_tool_s_script_made() {
    let temp = scratch();
    let dir = temp.join("tool");
    let program = temp.join("home/bin/tool.exe");
    write(&program, "tool");
    lock(&args(&[&text(&dir), "me"])).unwrap();
    finish(&args(&[&text(&dir), "2.0", &text(&program)])).unwrap();
    assert_eq!(remove(&args(&[&text(&dir)])).unwrap().status, 0);
    assert!(!dir.exists());
    assert!(!program.exists());
}

#[test]
fn removing_leaves_a_file_maxhq_did_not_link() {
    let temp = scratch();
    let dir = temp.join("tool");
    publish_version(&dir, "1.0");
    let theirs = temp.join("home/bin/tool.exe");
    write(&theirs, "theirs");
    write(&dir.join("links"), &format!("{}\n", text(&theirs)));
    assert_eq!(remove(&args(&[&text(&dir)])).unwrap().status, 0);
    assert!(!dir.exists());
    assert!(theirs.is_file());
}

#[test]
fn removing_a_vendor_install_drops_its_record() {
    let temp = scratch();
    let dir = temp.join("tool");
    write(&dir.join("vendor"), "version 2.0\n");
    assert_eq!(remove(&args(&[&text(&dir)])).unwrap().status, 0);
    assert!(!dir.exists());
}

#[tokio::test]
async fn each_script_runs_its_twin_and_any_other_needs_sh() {
    let temp = scratch();
    let dir = text(&temp.join("tool"));
    let taken = run(LOCK, &[&dir, "me"]).await.unwrap();
    assert_eq!(taken.status, 0);
    let held = run(LOCK, &[&dir, "you"]).await.unwrap();
    assert_eq!((held.status, out(&held).trim()), (3, "me"));
    let short = run(UNLOCK, &[&dir]).await.unwrap();
    assert_eq!(short.status, 1);
    assert!(String::from_utf8_lossy(&short.stderr).contains("missing"));
    assert!(matches!(
        run("echo hi", &[]).await,
        Err(Error::Exec(ExecError::Transport(_)))
    ));

    for (script, _, name) in STEPS {
        assert_eq!(step(script), name);
    }
    assert_eq!(step("echo hi"), "script");
}

#[tokio::test]
async fn clearing_removes_a_tree_and_minds_nothing_missing() {
    let temp = scratch();
    write(&temp.join("tree/a/b.txt"), "b");
    clear(&text(&temp.join("tree"))).await.unwrap();
    assert!(!temp.join("tree").exists());
    clear(&text(&temp.join("tree"))).await.unwrap();
}

#[test]
fn the_target_goes_from_a_name_and_stays_before_its_extension() {
    assert_eq!(without_target(&format!("codex-{TARGET}"), TARGET), "codex");
    assert_eq!(
        without_target(&format!("codex-{TARGET}.exe"), TARGET),
        "codex.exe"
    );
    assert_eq!(
        without_target(&format!("rg-{TARGET}.CMD"), TARGET),
        format!("rg-{TARGET}.CMD")
    );
    assert_eq!(
        without_target(&format!("lib-{TARGET}.dll"), TARGET),
        format!("lib-{TARGET}.dll")
    );
    assert_eq!(without_target("codex.exe", TARGET), "codex.exe");
}

#[test]
fn programs_are_known_by_their_extension() {
    for name in [
        "tool.exe",
        "tool.EXE",
        "npm.cmd",
        "sdkmanager.bat",
        "old.com",
    ] {
        assert!(is_program(name), "{name}");
    }
    for name in ["tool", "install.ps1", "lib.dll", "exe"] {
        assert!(!is_program(name), "{name}");
    }
}

#[test]
fn inside_compares_as_windows_does() {
    let dir = Path::new("C:\\Users\\Me\\AppData\\Local\\MaxHQ\\tools\\node");
    for path in [
        "C:\\Users\\Me\\AppData\\Local\\MaxHQ\\tools\\node\\1.0\\node.exe",
        "c:/users/me/appdata/local/maxhq/tools/node/current",
        "\\\\?\\C:\\Users\\Me\\AppData\\Local\\MaxHQ\\tools\\node\\1.0",
    ] {
        assert!(inside(Path::new(path), dir), "{path}");
    }
    for path in [
        "C:\\Users\\Me\\AppData\\Local\\MaxHQ\\tools\\nodejs\\node.exe",
        "C:\\Users\\Me\\AppData\\Local\\MaxHQ\\tools\\node",
        "D:\\Users\\Me\\AppData\\Local\\MaxHQ\\tools\\node\\node.exe",
    ] {
        assert!(!inside(Path::new(path), dir), "{path}");
    }
}

#[test]
fn a_powershell_script_gets_its_values_as_plain_text() {
    let script = powershell_script(
        "Write-Output $Version",
        &[
            ("Version", "1.0'; Remove-Item C:\\"),
            ("Dir", "C:\\it's here"),
        ],
    );
    assert!(script.starts_with("$ProgressPreference = 'SilentlyContinue'\n"));
    assert!(script.contains("$Version = '1.0''; Remove-Item C:\\'\n"));
    assert!(script.contains("$Dir = 'C:\\it''s here'\n"));
    assert!(script.ends_with("\nWrite-Output $Version"));
}
