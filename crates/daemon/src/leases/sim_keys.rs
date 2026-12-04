// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Keys and turns for the iOS Simulator. agent-device presses no keys on
//! iOS, so `maxd` builds `sim-keys` from the source beside this file the
//! first time a lease presses one, and runs it outside the Seatbelt
//! profile: it is `maxd`'s own code, and it only talks to CoreSimulator,
//! as the Simulator app's hardware keyboard does. agent-device turns the
//! screen.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use futures::future::BoxFuture;
use futures::FutureExt;
use maxhq_protocol::leases::{KeyPress, Orientation};
use tracing::warn;

use super::input::hid_events;
use crate::agent_device::{process, AgentDevice, Target};

/// The helper's source.
const SOURCE: &str = include_str!("sim_keys.m");

/// The helper's file name.
const HELPER: &str = "sim-keys";

/// How long building the helper may take.
const BUILD_WAIT: Duration = Duration::from_secs(5 * 60);

/// How long `xcode-select -p` may take.
const SELECT_WAIT: Duration = Duration::from_secs(30);

/// The most output kept from the helper or its build.
const MAX_OUTPUT: usize = 64 * 1024;

/// Presses keys on a booted Simulator. Tests give a fake one.
pub trait Keyboard: Send + Sync {
    /// Sends `events`, as [`super::input::hid_events`] makes them, to the
    /// Simulator `udid`, all within `timeout`.
    fn press<'a>(
        &'a self,
        udid: &'a str,
        events: &'a [String],
        timeout: Duration,
    ) -> BoxFuture<'a, Result<(), String>>;
}

/// `sim-keys`, built under a tools folder.
pub struct SimKeys {
    /// Where this source's build goes, named by its digest, so a `maxd`
    /// with other source builds its own.
    folder: PathBuf,
    /// The helper and the developer folder it loads SimulatorKit from,
    /// once found.
    ready: tokio::sync::Mutex<Option<(PathBuf, String)>>,
}

impl SimKeys {
    /// The helper under `tools`.
    pub fn under(tools: &Path) -> Self {
        Self {
            folder: tools.join(HELPER).join(digest()),
            ready: tokio::sync::Mutex::new(None),
        }
    }

    /// The helper, built if it isn't yet, and the developer folder.
    async fn ready(&self) -> Result<(PathBuf, String), String> {
        let mut ready = self.ready.lock().await;
        if let Some(found) = ready.as_ref() {
            return Ok(found.clone());
        }
        let developer = developer_dir().await?;
        let helper = self.folder.join(HELPER);
        if !helper.is_file() {
            build(&self.folder, &helper).await?;
        }
        let found = (helper, developer);
        *ready = Some(found.clone());
        Ok(found)
    }
}

impl Keyboard for SimKeys {
    fn press<'a>(
        &'a self,
        udid: &'a str,
        events: &'a [String],
        timeout: Duration,
    ) -> BoxFuture<'a, Result<(), String>> {
        async move {
            let (helper, developer) = self.ready().await?;
            let mut command = std::process::Command::new(&helper);
            command.arg(&developer).arg(udid).args(events);
            let ran = process::run(command, timeout, MAX_OUTPUT)
                .await
                .map_err(|err| format!("The Simulator's key helper couldn't run: {err}"))?;
            if ran.timed_out {
                return Err("The keys didn't finish in time.".to_owned());
            }
            if ran.exit_code == Some(0) {
                return Ok(());
            }
            Err(process::last_line(&ran)
                .map_or("The Simulator's key helper failed.", |line| line)
                .to_owned())
        }
        .boxed()
    }
}

/// How long turning the screen upright at a lease's end may take.
const UPRIGHT_WAIT: Duration = Duration::from_secs(30);

/// Keys and turns for one Simulator's leases. agent-device can't say
/// which way the screen is, so this keeps each lease's last turn; a lease
/// starts upright, and its end turns the screen back.
pub struct SimScreen {
    keyboard: Arc<dyn Keyboard>,
    /// Each lease's turn, by its agent-device session.
    turned: Mutex<HashMap<String, Orientation>>,
}

impl SimScreen {
    /// Keys go through `keyboard`.
    pub fn new(keyboard: Arc<dyn Keyboard>) -> Self {
        Self {
            keyboard,
            turned: Mutex::default(),
        }
    }

    /// Presses `keys`, `repeat` times over, on the Simulator `udid`.
    pub async fn keys(
        &self,
        udid: &str,
        keys: &[KeyPress],
        repeat: u16,
        timeout: Duration,
    ) -> Result<(), String> {
        let events = hid_events(keys, repeat)?;
        self.keyboard.press(udid, &events, timeout).await
    }

    /// Turns `target`'s screen to `to` for `session`, or says which way
    /// it is when `to` is none.
    pub async fn rotate(
        &self,
        agent: &AgentDevice,
        target: &Target,
        session: &str,
        to: Option<Orientation>,
        timeout: Duration,
    ) -> Result<Orientation, String> {
        let Some(to) = to else {
            return Ok(self.now(session));
        };
        agent.orientation(target, session, to, timeout).await?;
        self.lock().insert(session.to_owned(), to);
        Ok(to)
    }

    /// Turns the screen upright again if `session` turned it, before the
    /// session ends. It's best effort.
    pub async fn upright(&self, agent: &AgentDevice, target: &Target, session: &str) {
        let turned = self.lock().remove(session);
        if turned.is_none_or(|to| to == Orientation::Portrait) {
            return;
        }
        let upright = agent
            .orientation(target, session, Orientation::Portrait, UPRIGHT_WAIT)
            .await;
        if let Err(err) = upright {
            warn!(%err, "the Simulator didn't turn upright at the lease's end");
        }
    }

    /// Which way `session` left the screen.
    fn now(&self, session: &str) -> Orientation {
        self.lock()
            .get(session)
            .copied()
            .unwrap_or(Orientation::Portrait)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Orientation>> {
        self.turned.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The first bytes of the source's SHA-256, in hex.
fn digest() -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, SOURCE.as_bytes());
    digest.as_ref()[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The Xcode `xcode-select` picks, whose SimulatorKit the helper loads.
async fn developer_dir() -> Result<String, String> {
    let mut command = std::process::Command::new("/usr/bin/xcode-select");
    command.arg("-p");
    let ran = process::run(command, SELECT_WAIT, MAX_OUTPUT)
        .await
        .map_err(|err| format!("xcode-select couldn't run: {err}"))?;
    let dir = ran.stdout.trim();
    if ran.exit_code != Some(0) || dir.is_empty() {
        return Err("xcode-select names no Xcode, and the Simulator's keys need one.".to_owned());
    }
    Ok(dir.to_owned())
}

/// Builds the helper into `helper` with the Mac's clang. It builds beside
/// it first and moves it in whole, so no half-built helper ever runs.
async fn build(folder: &Path, helper: &Path) -> Result<(), String> {
    let failed = |why: String| format!("The Simulator's key helper didn't build: {why}");
    std::fs::create_dir_all(folder).map_err(|err| failed(err.to_string()))?;
    let source = folder.join("sim_keys.m");
    std::fs::write(&source, SOURCE).map_err(|err| failed(err.to_string()))?;
    let part = folder.join(format!("{HELPER}.{}", uuid::Uuid::now_v7().simple()));
    let mut command = std::process::Command::new("/usr/bin/xcrun");
    command
        .args([
            "clang",
            "-x",
            "objective-c",
            "-fobjc-arc",
            "-O2",
            "-framework",
            "Foundation",
            "-o",
        ])
        .arg(&part)
        .arg(&source);
    let ran = process::run(command, BUILD_WAIT, MAX_OUTPUT)
        .await
        .map_err(|err| failed(format!("clang couldn't run: {err}")))?;
    let built = if ran.timed_out {
        Err(failed("clang didn't finish in time.".to_owned()))
    } else if ran.exit_code != Some(0) {
        Err(failed(
            process::last_line(&ran)
                .unwrap_or("clang failed.")
                .to_owned(),
        ))
    } else {
        std::fs::rename(&part, helper).map_err(|err| failed(err.to_string()))
    };
    if built.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    built
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    /// The helper builds with the Mac's clang and checks what it's given
    /// before it loads anything of the Simulator's.
    #[tokio::test]
    async fn the_helper_builds_and_refuses_what_isnt_a_simulator() {
        if !Path::new("/usr/bin/xcrun").exists() {
            return;
        }
        let tools = TempDir::new();
        let keys = SimKeys::under(tools.path());
        let wait = Duration::from_secs(30);
        let events = ["d2a".to_owned(), "u2a".to_owned()];
        assert_eq!(
            keys.press("not-a-udid", &events, wait).await.unwrap_err(),
            "That isn't a Simulator's UDID."
        );
        let helper = tools.path().join(HELPER).join(digest()).join(HELPER);
        assert!(helper.is_file());
        let udid = "00000000-0000-0000-0000-000000000000";
        assert_eq!(
            keys.press(udid, &["x2a".to_owned()], wait)
                .await
                .unwrap_err(),
            "x2a isn't a key event."
        );
        // Nothing half built is left beside it.
        let left: Vec<_> = std::fs::read_dir(helper.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(left.len(), 2, "{left:?}");
    }
}
