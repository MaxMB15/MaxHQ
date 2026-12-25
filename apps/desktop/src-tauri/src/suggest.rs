// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The composer's suggested replies, written by the model built into macOS.
//! The app runs it and not `maxd`: the words you're typing are here, they
//! stay here, and macOS lets a window's app use its model more freely than
//! a program in the background.

use std::sync::{Mutex, MutexGuard, PoisonError};

use maxhq_core::mask::mask_text;
use maxhq_os::memory::{self, Pressure};
use maxhq_system_model::{ModelState, ModelTurn};
use tauri::State;
use tokio::sync::oneshot;

use crate::native::NativeError;

/// The most tokens a suggestion takes: one short line.
const TOKENS: u16 = 32;

/// The run that writes a suggestion now, by the number the page gave it.
/// Dropping its sender stops it.
type Run = Option<(u32, oneshot::Sender<()>)>;

/// Keeps one run going at most: a new one takes the last one's place.
#[derive(Default)]
pub struct Suggesting(Mutex<Run>);

impl Suggesting {
    fn now(&self) -> MutexGuard<'_, Run> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts `run`, and hears when it should stop.
    fn start(&self, run: u32) -> oneshot::Receiver<()> {
        let (stop, stopped) = oneshot::channel();
        *self.now() = Some((run, stop));
        stopped
    }

    /// Stops `run`, unless another took its place already.
    fn stop(&self, run: u32) {
        self.now().take_if(|(now, _)| *now == run);
    }
}

/// The run that writes a draft of a commit message or a pull request. It's
/// apart from the suggestions, which come by themselves and would stop it.
#[derive(Default)]
pub struct Drafting(Suggesting);

/// The most tokens a draft takes: one sentence.
const DRAFT_TOKENS: u16 = 60;

/// The System Settings page with the Apple Intelligence switch.
#[cfg(target_os = "macos")]
const SETTINGS_PAGE: &str = "x-apple.systempreferences:com.apple.Siri-Settings.extension";

/// Whether this computer may have a model of its own. It loads nothing, so
/// it's fine to ask before you turned suggestions on.
#[tauri::command]
#[specta::specta]
pub fn suggestions_supported() -> bool {
    maxhq_system_model::supported()
}

/// Whether the model can suggest replies now, which loads its framework.
#[tauri::command]
#[specta::specta]
pub async fn suggestion_model() -> ModelState {
    maxhq_system_model::state()
}

/// Opens Apple Intelligence & Siri in System Settings.
#[tauri::command]
#[specta::specta]
pub fn open_apple_intelligence_settings() -> Result<(), NativeError> {
    #[cfg(target_os = "macos")]
    return crate::privacy::open_system_settings(SETTINGS_PAGE);
    #[cfg(not(target_os = "macos"))]
    Err(NativeError::Unsupported {
        what: "Apple Intelligence".into(),
    })
}

/// Goes on from a conversation in one short line. `run` is a number of the
/// page's own to stop it by. Nothing comes back when another run took its
/// place, or while the Mac saves power or is short of memory.
#[tauri::command]
#[specta::specta]
pub async fn suggest_reply(
    suggesting: State<'_, Suggesting>,
    run: u32,
    turns: Vec<ModelTurn>,
) -> Result<Option<String>, NativeError> {
    let stopped = suggesting.start(run);
    if saving_power() || memory::pressure() != Pressure::Normal {
        return Ok(None);
    }
    Ok(tokio::select! {
        text = maxhq_system_model::reply(&turns, TOKENS, 0) => text,
        _ = stopped => None,
    })
}

/// Stops a run, since you typed on.
#[tauri::command]
#[specta::specta]
pub fn stop_suggesting(suggesting: State<'_, Suggesting>, run: u32) {
    suggesting.stop(run);
}

/// The conversation with its secrets masked. The model runs on this Mac, but
/// what it writes goes into a commit.
fn masked(turns: Vec<ModelTurn>) -> Vec<ModelTurn> {
    turns
        .into_iter()
        .map(|turn| ModelTurn {
            content: mask_text(&turn.content).into_owned(),
            ..turn
        })
        .collect()
}

/// Writes a draft you clicked for, in one sentence. `run` is a number of the
/// page's own to stop it by, and `again` counts the drafts before it, so each
/// one is another. It runs in Low Power Mode too, since it's one run you
/// asked for.
#[tauri::command]
#[specta::specta]
pub async fn draft_text(
    drafting: State<'_, Drafting>,
    run: u32,
    turns: Vec<ModelTurn>,
    again: u32,
) -> Result<Option<String>, NativeError> {
    let stopped = drafting.0.start(run);
    let turns = masked(turns);
    Ok(tokio::select! {
        text = maxhq_system_model::reply(&turns, DRAFT_TOKENS, again) => text,
        _ = stopped => None,
    })
}

/// Stops a draft, since you typed.
#[tauri::command]
#[specta::specta]
pub fn stop_draft(drafting: State<'_, Drafting>, run: u32) {
    drafting.0.stop(run);
}

/// Whether the Mac is in Low Power Mode.
#[cfg(target_os = "macos")]
fn saving_power() -> bool {
    objc2_foundation::NSProcessInfo::processInfo().isLowPowerModeEnabled()
}

/// Only a Mac has the model.
#[cfg(not(target_os = "macos"))]
fn saving_power() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use oneshot::error::TryRecvError;

    use super::*;

    #[test]
    fn a_new_run_stops_the_last_one() {
        let suggesting = Suggesting::default();
        let mut first = suggesting.start(1);
        let mut second = suggesting.start(2);
        assert_eq!(first.try_recv(), Err(TryRecvError::Closed));
        assert_eq!(second.try_recv(), Err(TryRecvError::Empty));
    }

    #[test]
    fn a_draft_reads_no_secret_the_agent_said() {
        let turns = masked(vec![ModelTurn {
            role: maxhq_system_model::ModelRole::User,
            content: "Done. The key is API_KEY=abc123def456ghi789, and it works.".into(),
        }]);
        assert_eq!(
            turns[0].content,
            "Done. The key is API_KEY=[hidden], and it works."
        );
    }

    #[test]
    fn a_late_stop_leaves_the_next_run_alone() {
        let suggesting = Suggesting::default();
        let _first = suggesting.start(1);
        let mut second = suggesting.start(2);
        suggesting.stop(1);
        assert_eq!(second.try_recv(), Err(TryRecvError::Empty));
        suggesting.stop(2);
        assert_eq!(second.try_recv(), Err(TryRecvError::Closed));
    }
}
