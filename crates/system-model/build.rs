// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Builds the model's library for a debug build and its tests, which open it
//! where it was built. A release finds it in the app, where
//! `scripts/release/package-macos.sh` puts it.

use std::env;
use std::path::Path;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=src/model.swift");
    println!("cargo:rerun-if-changed=build-model.sh");
    println!("cargo:rerun-if-env-changed=MAXHQ_MODEL_XCODE");
    let is = |name: &str, value: &str| env::var(name).as_deref() == Ok(value);
    if !is("CARGO_CFG_TARGET_OS", "macos") || !is("PROFILE", "debug") {
        return;
    }
    let arch = if is("CARGO_CFG_TARGET_ARCH", "aarch64") {
        "arm64"
    } else {
        "x86_64"
    };
    let out = env::var("OUT_DIR").expect("cargo sets OUT_DIR");
    let library = Path::new(&out).join("libmaxhq_system_model.dylib");
    let built = Command::new("sh")
        .arg("build-model.sh")
        .arg(&library)
        .arg(arch)
        .status()
        .expect("run build-model.sh");
    assert!(
        built.success(),
        "build-model.sh couldn't build src/model.swift"
    );
    println!("cargo:rustc-env=MAXHQ_SYSTEM_MODEL={}", library.display());
}
