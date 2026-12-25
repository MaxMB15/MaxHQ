// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the helper can still do once it's shut in: read its three files,
//! and nothing else a model file with bad intentions would want. A process
//! stays shut in for good, so the test runs itself once more to try.

#![cfg(target_os = "macos")]

use std::ffi::c_char;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use maxhq_speech::sandbox;
use maxhq_speech::wire::{write_ask, Ask, Load};

/// Set to the test's folder in the process that gets shut in.
const INSIDE: &str = "MAXHQ_TEST_SHUT_IN";

/// A folder with a home folder in it, which holds the helper's files and
/// one it wasn't given.
fn folder(name: &str) -> (PathBuf, Load) {
    let dir = std::env::temp_dir().join(format!("maxhq-sandbox-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let load = load_in(&dir);
    std::fs::create_dir_all(&load.engine).unwrap();
    std::fs::write(load.engine.join("lib.dylib"), "lib").unwrap();
    std::fs::write(&load.model, "model").unwrap();
    std::fs::write(&load.voice, "voice").unwrap();
    std::fs::write(dir.join("home/private.txt"), "private").unwrap();
    (dir, load)
}

fn load_in(dir: &Path) -> Load {
    let home = dir.join("home");
    Load {
        engine: home.join("engine"),
        model: home.join("model.gguf"),
        voice: home.join("voice.gguf"),
    }
}

#[allow(unsafe_code)]
unsafe extern "C" {
    static bootstrap_port: u32;
    fn bootstrap_look_up(from: u32, name: *const c_char, port: *mut u32) -> i32;
}

/// Whether macOS lets this process talk to the service that opens apps
/// and pages.
#[allow(unsafe_code)]
fn can_open_apps() -> bool {
    let mut port = 0;
    // SAFETY: the name is a C string, and `port` a place for the answer.
    unsafe {
        bootstrap_look_up(
            bootstrap_port,
            c"com.apple.coreservices.launchservicesd".as_ptr(),
            &mut port,
        ) == 0
    }
}

/// Whether the network, another program, macOS's own services, writing,
/// and reading a file that isn't the helper's work.
fn tries(dir: &Path, port: u16) -> [bool; 5] {
    [
        TcpStream::connect(("127.0.0.1", port)).is_ok(),
        Command::new("/usr/bin/true").status().is_ok(),
        can_open_apps(),
        std::fs::write(dir.join("written"), "x").is_ok(),
        std::fs::read(dir.join("home/private.txt")).is_ok(),
    ]
}

#[test]
fn a_shut_in_helper_reads_its_files_and_nothing_else() {
    if let Some(inside) = std::env::var_os(INSIDE) {
        let dir = PathBuf::from(inside);
        let load = load_in(&dir);
        let port = std::fs::read_to_string(dir.join("port")).unwrap();
        let port = port.parse().unwrap();
        assert_eq!(tries(&dir, port), [true; 5], "before");
        sandbox::shut_in(&load).unwrap();
        assert_eq!(tries(&dir, port), [false; 5], "after");
        for file in [&load.engine.join("lib.dylib"), &load.model, &load.voice] {
            std::fs::read(file).unwrap();
        }
        return;
    }
    let (dir, _) = folder("inside");
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = server.local_addr().unwrap().port();
    std::fs::write(dir.join("port"), port.to_string()).unwrap();
    let ran = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "a_shut_in_helper_reads_its_files_and_nothing_else",
        ])
        .env(INSIDE, &dir)
        .env("HOME", dir.join("home"))
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&ran.stdout);
    assert!(ran.status.success(), "{said}");
    assert!(said.contains("1 passed"), "{said}");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_helper_is_shut_in_before_it_loads_anything() {
    let (dir, mut load) = folder("order");
    // The sandbox refuses this name, so the answer shows who read it first.
    load.voice = dir.join("home/a\"b.gguf");
    std::fs::write(&load.voice, "voice").unwrap();
    let mut helper = Command::new(env!("CARGO_BIN_EXE_maxhq-speech"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut to = helper.stdin.take().unwrap();
    write_ask(&mut to, &Ask::Load(load)).unwrap();
    let ran = helper.wait_with_output().unwrap();
    let said = String::from_utf8_lossy(&ran.stdout);
    assert!(said.contains("the sandbox can't take"), "{said}");
    std::fs::remove_dir_all(&dir).unwrap();
}
