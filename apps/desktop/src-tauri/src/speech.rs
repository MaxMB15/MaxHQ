// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Speech to text for the window: the commands behind the microphone
//! button, its dialog and its settings. The [`Recorder`] owns the
//! microphone, and says when it's on.

mod access;
mod room;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use maxhq_app::App;
use maxhq_speech::files::{self, Bundled, Files};
use maxhq_speech::find::FoundSpeechModel;
use maxhq_speech::recorder::{DictationStart, Pace, Recorder};
use maxhq_speech::service::{
    DictationEvent, Setup, Speech, SpeechOffer, SpeechPrefs, SpeechState, Tell,
};
use maxhq_speech::wire;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::ipc::Channel;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Manager, State, Webview, Window};
use tauri_plugin_dialog::DialogExt;
use tauri_specta::Event;

use crate::native::NativeError;

use room::Computer;

pub use access::MicrophoneAccess;

/// The setting speech to text is saved under.
const SETTING: &str = "speech";

/// Whether this build offers speech to text. An Intel Mac would take longer
/// to write a sentence down than you to say it, and Windows and Linux carry
/// no helper yet.
const HERE: bool = cfg!(all(target_os = "macos", target_arch = "aarch64"));

/// The answer to a page that asks for `kind`. It gets no microphone,
/// camera or screen: only the [`Recorder`] records, which shows that it's
/// on. MaxHQ has the system's leave for the microphone, so without this a
/// script in the page would have it too.
pub fn page_permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => {
            tracing::warn!(?kind, "kept a recording from the page");
            PermissionResponse::Deny
        }
        _ => PermissionResponse::Default,
    }
}

/// Sent when speech to text changes: its settings, its model or its
/// download.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, Event)]
pub struct SpeechChanged(pub SpeechState);

/// Speech to text, and the one recording there can be.
pub struct Dictating {
    speech: Arc<Speech>,
    recorder: Arc<Recorder<Computer>>,
    /// The files the last look found, which are the only ones the page can
    /// pick by path.
    found: Mutex<Vec<PathBuf>>,
}

fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What there is to pick from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
pub struct SpeechChoices {
    /// Speech models already on this computer.
    pub found: Vec<FoundSpeechModel>,
    /// Models MaxHQ can download.
    pub offers: Vec<SpeechOffer>,
}

/// Starts speech to text for the app, which loads nothing until you
/// dictate.
pub fn start(app: &AppHandle) {
    let Some(home) = std::env::home_dir() else {
        tracing::warn!("speech to text needs a home folder");
        return;
    };
    let Some(helper) = std::env::current_exe()
        .ok()
        .map(|exe| exe.with_file_name(format!("{}{}", wire::BINARY, std::env::consts::EXE_SUFFIX)))
    else {
        return;
    };
    let prefs = app
        .state::<App>()
        .devices()
        .registry()
        .setting::<serde_json::Value>(SETTING)
        .unwrap_or_else(|error| {
            tracing::warn!(%error, "couldn't read the speech settings");
            None
        })
        .map_or_else(SpeechPrefs::default, SpeechPrefs::read);
    let agent = concat!("MaxHQ/", env!("CARGO_PKG_VERSION"));
    let Ok(client) = maxhq_fetch::builder(agent).build() else {
        tracing::warn!("couldn't make a client for speech downloads");
        return;
    };
    let saving = app.clone();
    let changed = app.clone();
    let speech = Speech::new(Setup {
        files: Files::new(home.join(files::DIR), Bundled::beside(&helper)),
        helper,
        here: HERE,
        prefs,
        save: Box::new(move |prefs| {
            saving
                .state::<App>()
                .devices()
                .registry()
                .set_setting(SETTING, prefs)
                .map_err(|error| format!("Couldn't save the speech settings: {error}"))
        }),
        changed: Arc::new(move |state| {
            if let Err(error) = SpeechChanged(state).emit(&changed) {
                tracing::warn!(%error, "couldn't tell the window about speech to text");
            }
        }),
        client,
        runtime: tauri::async_runtime::handle().inner().clone(),
    });
    app.manage(Dictating {
        recorder: Recorder::new(speech.clone(), Computer(app.clone()), Pace::default()),
        speech,
        found: Mutex::default(),
    });
}

/// Forgets the recording of a window that reloads or closes.
pub fn left(window: &str, app: &AppHandle) {
    if let Some(dictating) = app.try_state::<Dictating>() {
        dictating.recorder.left(window);
    }
}

/// How speech to text stands.
#[tauri::command]
#[specta::specta]
pub fn speech_state(dictating: State<'_, Dictating>) -> SpeechState {
    dictating.speech.state()
}

/// Looks for speech models on this computer, and lists the ones MaxHQ can
/// download. Only the dialog calls it, when it opens.
#[tauri::command]
#[specta::specta]
pub async fn speech_choices(dictating: State<'_, Dictating>) -> Result<SpeechChoices, NativeError> {
    let found = match std::env::home_dir() {
        Some(home) => dictating.speech.look(home).await,
        None => Vec::new(),
    };
    *lock(&dictating.found) = found.iter().map(|found| found.path.clone()).collect();
    Ok(SpeechChoices {
        found,
        offers: dictating.speech.offers(),
    })
}

/// Uses a model [`speech_choices`] found. It stays where it is.
#[tauri::command]
#[specta::specta]
pub async fn use_found_speech_model(
    dictating: State<'_, Dictating>,
    path: PathBuf,
) -> Result<(), NativeError> {
    if !lock(&dictating.found).contains(&path) {
        return Err(NativeError::NotOffered {
            path: path.to_string_lossy().into_owned(),
        });
    }
    dictating
        .speech
        .use_file(path)
        .await
        .map_err(NativeError::failed)
}

/// Asks for a model file and uses it. Resolves with whether you picked
/// one.
#[tauri::command]
#[specta::specta]
pub async fn pick_speech_model(
    window: Window,
    dictating: State<'_, Dictating>,
    title: String,
) -> Result<bool, NativeError> {
    let (send, answer) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .add_filter("GGUF", &["gguf"])
        .pick_file(move |path| {
            let _ = send.send(path);
        });
    let picked = answer
        .await
        .map_err(|_| NativeError::failed("the picker closed without an answer"))?;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(NativeError::failed)?;
    dictating
        .speech
        .use_file(path)
        .await
        .map_err(NativeError::failed)?;
    Ok(true)
}

/// Downloads a model of the catalog and uses it. It resolves once the
/// download is done, paused or failed, and [`SpeechChanged`] follows it.
#[tauri::command]
#[specta::specta]
pub async fn download_speech_model(
    dictating: State<'_, Dictating>,
    model: String,
) -> Result<(), NativeError> {
    dictating
        .speech
        .download(&model)
        .await
        .map_err(NativeError::failed)
}

/// Pauses the download. What came is kept.
#[tauri::command]
#[specta::specta]
pub fn pause_speech_download(dictating: State<'_, Dictating>) {
    dictating.speech.pause();
}

/// Stops using the model and deletes what MaxHQ downloaded.
#[tauri::command]
#[specta::specta]
pub async fn remove_speech_model(dictating: State<'_, Dictating>) -> Result<(), NativeError> {
    dictating.recorder.cancel();
    dictating.speech.remove().await.map_err(NativeError::failed)
}

/// Changes the settings. The model stays the one that was picked, whatever
/// the page sends.
#[tauri::command]
#[specta::specta]
pub fn set_speech_prefs(
    dictating: State<'_, Dictating>,
    prefs: SpeechPrefs,
) -> Result<(), NativeError> {
    let SpeechPrefs {
        model, model_hash, ..
    } = dictating.speech.state().prefs;
    dictating
        .speech
        .set_prefs(SpeechPrefs {
            model,
            model_hash,
            ..prefs
        })
        .map_err(NativeError::failed)
}

/// The names of this computer's microphones, the system's own choice
/// first.
#[tauri::command]
#[specta::specta]
pub async fn microphones() -> Result<Vec<String>, NativeError> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return tauri::async_runtime::spawn_blocking(maxhq_speech::mic::names)
        .await
        .map_err(NativeError::failed);
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    Ok(Vec::new())
}

/// Whether the system lets MaxHQ use the microphone.
#[tauri::command]
#[specta::specta]
pub fn microphone_access() -> MicrophoneAccess {
    access::now()
}

/// Opens the system's settings for the microphone.
#[tauri::command]
#[specta::specta]
pub fn open_microphone_settings() -> Result<(), NativeError> {
    access::open_settings()
}

/// Starts a recording in this window that wants `words` right. `channel`
/// hears about it until it's over. The first one asks the system for the
/// microphone.
#[tauri::command]
#[specta::specta]
pub async fn start_dictation(
    webview: Webview,
    dictating: State<'_, Dictating>,
    words: Vec<String>,
    channel: Channel<DictationEvent>,
) -> Result<DictationStart, NativeError> {
    let tell: Tell = Arc::new(move |event| {
        let _ = channel.send(event);
    });
    dictating
        .recorder
        .start(webview.label(), words, tell)
        .await
        .map_err(NativeError::failed)
}

/// Ends the recording. Its text comes through its channel.
#[tauri::command]
#[specta::specta]
pub async fn finish_dictation(dictating: State<'_, Dictating>) -> Result<(), NativeError> {
    dictating.recorder.finish().await;
    Ok(())
}

/// Forgets the recording, also while it waits for the microphone.
#[tauri::command]
#[specta::specta]
pub fn cancel_dictation(dictating: State<'_, Dictating>) {
    dictating.recorder.cancel();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_records_nothing_itself() {
        for kind in [
            PermissionKind::Microphone,
            PermissionKind::Camera,
            PermissionKind::DisplayCapture,
        ] {
            assert!(matches!(page_permission(kind), PermissionResponse::Deny));
        }
        // Pasting on Windows reads the clipboard.
        assert!(matches!(
            page_permission(PermissionKind::ClipboardRead),
            PermissionResponse::Default
        ));
    }
}
