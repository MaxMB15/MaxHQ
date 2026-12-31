// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Asks about unsaved files before the app goes: when you quit it, from its
//! menu, the Dock or by logging out, when its window closes, and before an
//! update restarts it. The page shows the question and says what you chose.
//! What the shell keeps of it is in [`maxhq_app::leaving`].

use maxhq_app::hang_watch::HangWatch;
use maxhq_app::leaving::{Leave, Leaving};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State, Window, WindowEvent};
use tauri_specta::Event;

/// Sent when the app wants to go while the page has unsaved files. The page
/// says it heard, asks you, and answers with this id.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
pub struct LeaveAsked {
    /// Tells this question from another.
    pub id: u32,
}

/// The page has files that aren't saved, or none anymore.
#[tauri::command]
#[specta::specta]
pub fn set_unsaved(leaving: State<'_, Leaving>, unsaved: bool) {
    leaving.set_unsaved(unsaved);
}

/// The page heard the question and is asking you.
#[tauri::command]
#[specta::specta]
pub fn leave_heard(leaving: State<'_, Leaving>, id: u32) {
    leaving.heard(id);
}

/// What you chose: to go, with your files saved or not, or to stay.
#[tauri::command]
#[specta::specta]
pub fn leave_answered(leaving: State<'_, Leaving>, id: u32, leave: bool) {
    leaving.answered(id, leave);
}

/// Waits for your word on leaving, with the window in front of you. It's
/// there at once with nothing unsaved.
pub async fn may_leave(app: &AppHandle) -> Leave {
    let tell = |id| {
        crate::bring_forward(app);
        if let Err(error) = (LeaveAsked { id }).emit(app) {
            tracing::warn!(%error, "couldn't ask the webview about its unsaved files");
        }
    };
    let answers = || app.state::<HangWatch>().answers();
    app.state::<Leaving>().wait(tell, answers).await
}

/// Runs `then` with whether the app may go, once that's known. A window that
/// doesn't answer can't keep you from quitting.
fn once_known(app: &AppHandle, then: impl FnOnce(&AppHandle, bool) + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let leave = may_leave(&app).await;
        if leave == Leave::Silent {
            tracing::warn!("the window doesn't answer, so its unsaved files go with it");
        }
        then(&app, leave != Leave::No);
    });
}

/// Holds a window that closes over unsaved files until you've answered. The
/// last window takes the app with it.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    let unsaved = window
        .try_state::<Leaving>()
        .is_some_and(|leaving| leaving.unsaved());
    if !unsaved {
        return;
    }
    api.prevent_close();
    let window = window.clone();
    once_known(&window.app_handle().clone(), move |_, leave| {
        if leave && let Err(error) = window.destroy() {
            tracing::warn!(%error, "couldn't close the window");
        }
    });
}

/// Has macOS wait with a quit, a logout and a shutdown the same way.
#[cfg(target_os = "macos")]
pub fn hold_quits(app: &AppHandle) {
    use crate::native::macos_quit;

    let app = app.clone();
    macos_quit::hold(move || {
        if !app.state::<Leaving>().unsaved() {
            return false;
        }
        once_known(&app, |app, leave| {
            let answered = app.run_on_main_thread(move || macos_quit::answer(leave));
            if let Err(error) = answered {
                tracing::error!(%error, "couldn't tell macOS whether to quit");
            }
        });
        true
    });
}
