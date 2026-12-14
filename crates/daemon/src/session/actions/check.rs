// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The checks MaxHQ runs by itself to finish an action: a phone on USB,
//! something listening on a port, a path that exists. They run only while
//! an action that has one is open, every few seconds as the device's
//! settings say. A phone on USB is what `xcrun devicectl` lists as wired on
//! a Mac, and what `adb devices` lists wherever an Android SDK is found.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use maxhq_protocol::actions::UsbPlatform;
use serde_json::Value;
use tokio::process::Command;

use crate::session::clock::BoxFuture;

/// How long one look may take before it counts as not seen.
const LOOK_FOR: Duration = Duration::from_secs(20);

/// What looks for an action's result. The manager's tests give their own.
pub trait Checker: Send + Sync + 'static {
    /// The phones of `platform` plugged in over USB, as words for the card
    /// such as "an iPhone 16 Pro", or none while there's none. An error
    /// says why this device can't tell.
    fn usb(&self, platform: UsbPlatform) -> BoxFuture<Result<Option<String>, String>>;
    /// Whether something listens at `host:port`.
    fn port(&self, host: String, port: u16) -> BoxFuture<bool>;
    /// Whether the file or folder at `path` exists.
    fn path(&self, path: String) -> BoxFuture<bool>;
}

/// The checks on this device.
pub struct SystemChecker;

impl Checker for SystemChecker {
    fn usb(&self, platform: UsbPlatform) -> BoxFuture<Result<Option<String>, String>> {
        Box::pin(async move {
            match platform {
                UsbPlatform::Ios => ios_on_usb().await,
                UsbPlatform::Android => android_on_usb().await,
            }
        })
    }

    fn port(&self, host: String, port: u16) -> BoxFuture<bool> {
        Box::pin(async move {
            let connect = tokio::net::TcpStream::connect((host.as_str(), port));
            matches!(
                tokio::time::timeout(Duration::from_secs(3), connect).await,
                Ok(Ok(_))
            )
        })
    }

    fn path(&self, path: String) -> BoxFuture<bool> {
        Box::pin(async move {
            let path = expand_home(&path);
            tokio::fs::symlink_metadata(path).await.is_ok()
        })
    }
}

/// `path` with a leading `~/` made the home folder.
fn expand_home(path: &str) -> PathBuf {
    match (path.strip_prefix("~/"), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) => Path::new(&home).join(rest),
        _ => PathBuf::from(path),
    }
}

/// The iPhones and iPads `devicectl` lists as wired.
async fn ios_on_usb() -> Result<Option<String>, String> {
    if std::env::consts::OS != "macos" {
        return Err("Only a Mac can see an iPhone on USB.".into());
    }
    let out = std::env::temp_dir().join(format!(
        "maxhq-devicectl-{}-{}.json",
        std::process::id(),
        uuid::Uuid::now_v7().simple()
    ));
    let mut command = Command::new("xcrun");
    command
        .args(["devicectl", "list", "devices", "--quiet", "--json-output"])
        .arg(&out)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let ran = tokio::time::timeout(LOOK_FOR, command.status()).await;
    let read = tokio::fs::read(&out).await;
    let _ = tokio::fs::remove_file(&out).await;
    match ran {
        Ok(Ok(status)) if status.success() => {}
        Ok(Ok(_)) | Ok(Err(_)) => {
            return Err("Xcode's devicectl didn't run, so MaxHQ can't see an iPhone.".into());
        }
        Err(_) => return Ok(None),
    }
    let listed: Value = read
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null);
    Ok(wired_ios(&listed))
}

/// The first wired iPhone or iPad in `devicectl`'s list, in words.
fn wired_ios(listed: &Value) -> Option<String> {
    let devices = listed.pointer("/result/devices")?.as_array()?;
    devices.iter().find_map(|device| {
        let transport = device
            .pointer("/connectionProperties/transportType")?
            .as_str()?;
        let platform = device
            .pointer("/hardwareProperties/platform")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if transport != "wired" || !platform.eq_ignore_ascii_case("ios") {
            return None;
        }
        let name = device
            .pointer("/hardwareProperties/marketingName")
            .or_else(|| device.pointer("/deviceProperties/name"))
            .and_then(Value::as_str)
            .unwrap_or("iPhone");
        Some(format!("{} on USB", with_article(name)))
    })
}

/// The Android phones `adb` lists as ready, which it sees over USB unless
/// their serial names a network address or an emulator.
async fn android_on_usb() -> Result<Option<String>, String> {
    let Some(adb) = find_adb() else {
        return Err("No Android SDK was found here, so MaxHQ can't see an Android phone.".into());
    };
    let mut command = Command::new(adb);
    command
        .args(["devices", "-l"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    match tokio::time::timeout(LOOK_FOR, command.output()).await {
        Ok(Ok(output)) if output.status.success() => {
            Ok(usb_android(&String::from_utf8_lossy(&output.stdout)))
        }
        Ok(_) => Err("adb didn't run, so MaxHQ can't see an Android phone.".into()),
        Err(_) => Ok(None),
    }
}

/// The first phone `adb devices -l` lists as ready on USB, in words.
fn usb_android(listed: &str) -> Option<String> {
    listed.lines().skip(1).find_map(|line| {
        let mut parts = line.split_whitespace();
        let serial = parts.next()?;
        let state = parts.next()?;
        let networked = serial.contains(':') || serial.starts_with("emulator-");
        if state != "device" || networked {
            return None;
        }
        let model = parts
            .find_map(|part| part.strip_prefix("model:"))
            .map(|model| model.replace('_', " "))
            .unwrap_or_else(|| "Android phone".into());
        Some(format!("{} on USB", with_article(&model)))
    })
}

/// `name` after "a" or "an", as it's said: "an iPhone", "a Pixel".
fn with_article(name: &str) -> String {
    let vowel = name
        .chars()
        .next()
        .is_some_and(|c| "AEIOUaeiou".contains(c));
    let article = if vowel { "an" } else { "a" };
    format!("{article} {name}")
}

/// Where `adb` is: in the SDK that ANDROID_HOME or ANDROID_SDK_ROOT names,
/// where Android Studio puts the SDK, or on the PATH.
fn find_adb() -> Option<PathBuf> {
    let program = if cfg!(windows) { "adb.exe" } else { "adb" };
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let roots = ["ANDROID_HOME", "ANDROID_SDK_ROOT"]
        .into_iter()
        .filter_map(|name| std::env::var_os(name).map(PathBuf::from))
        .chain(home.iter().flat_map(|home| {
            [
                home.join("Library/Android/sdk"),
                home.join("Android/Sdk"),
                home.join("AppData/Local/Android/Sdk"),
            ]
        }));
    roots
        .map(|root| root.join("platform-tools").join(program))
        .chain(
            std::env::var_os("PATH")
                .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
                .unwrap_or_default()
                .into_iter()
                .map(|dir| dir.join(program)),
        )
        .find(|adb| adb.is_file())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_wired_iphone_is_seen_and_one_on_the_network_isnt() {
        let listed = json!({"result": {"devices": [
            {
                "connectionProperties": {"transportType": "localNetwork"},
                "hardwareProperties": {"platform": "iOS", "marketingName": "iPad Air"},
            },
            {
                "connectionProperties": {"transportType": "wired"},
                "hardwareProperties": {"platform": "iOS", "marketingName": "iPhone 16 Pro"},
            },
        ]}});
        assert_eq!(
            wired_ios(&listed).as_deref(),
            Some("an iPhone 16 Pro on USB")
        );
        assert_eq!(wired_ios(&json!({"result": {"devices": []}})), None);
    }

    #[test]
    fn adb_lists_phones_on_usb_but_not_emulators_or_network_ones() {
        let listed = "List of devices attached\n\
            emulator-5554 device product:sdk model:sdk_gphone64 device:emu\n\
            192.168.1.9:5555 device model:Pixel_7\n\
            R58M123 unauthorized usb:1-1\n\
            R58M456 device usb:1-2 product:panther model:Pixel_8 device:shiba\n";
        assert_eq!(usb_android(listed).as_deref(), Some("a Pixel 8 on USB"));
        assert_eq!(usb_android("List of devices attached\n"), None);
    }
}
