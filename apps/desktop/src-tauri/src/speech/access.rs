// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Whether the system lets MaxHQ use the microphone. macOS asks you the
//! first time, with the text in Info.plist, and gives silence instead of
//! an error when you said no, so the app looks before it records. Windows
//! and Linux give an error when the microphone opens.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::native::NativeError;

/// What the system says about the microphone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MicrophoneAccess {
    /// MaxHQ may use it, or the system doesn't keep MaxHQ from it.
    Allowed,
    /// You haven't been asked yet.
    NotAsked,
    /// You or an administrator said no.
    Denied,
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos {
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;

    use super::MicrophoneAccess;

    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {
        /// The media type of sound.
        static AVMediaTypeAudio: &'static NSString;
    }

    pub fn now() -> MicrophoneAccess {
        // SAFETY: a class method that takes a media type and gives an
        // NSInteger, on every macOS since 10.14.
        let status: isize = unsafe {
            msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: AVMediaTypeAudio]
        };
        match status {
            0 => MicrophoneAccess::NotAsked,
            3 => MicrophoneAccess::Allowed,
            // Denied by you, or restricted by a profile.
            _ => MicrophoneAccess::Denied,
        }
    }

    pub fn ask(answered: impl FnOnce(bool) + Send + 'static) {
        let answered = Mutex::new(Some(answered));
        let done = RcBlock::new(move |granted: Bool| {
            let answered = answered
                .lock()
                .ok()
                .and_then(|mut answered| answered.take());
            if let Some(answered) = answered {
                answered(granted.as_bool());
            }
        });
        // SAFETY: as in `now`, with a block that takes a BOOL, which the
        // method copies and calls once on a queue of its own.
        unsafe {
            let _: () = msg_send![
                class!(AVCaptureDevice),
                requestAccessForMediaType: AVMediaTypeAudio,
                completionHandler: &*done
            ];
        }
    }
}

/// What the system says now.
pub fn now() -> MicrophoneAccess {
    #[cfg(target_os = "macos")]
    return macos::now();
    #[cfg(not(target_os = "macos"))]
    MicrophoneAccess::Allowed
}

/// Whether MaxHQ may use the microphone, after asking you when you haven't
/// been asked.
pub async fn ask() -> bool {
    match now() {
        MicrophoneAccess::Allowed => true,
        MicrophoneAccess::Denied => false,
        MicrophoneAccess::NotAsked => {
            #[cfg(target_os = "macos")]
            {
                let (send, answer) = tokio::sync::oneshot::channel();
                macos::ask(move |granted| {
                    let _ = send.send(granted);
                });
                answer.await.unwrap_or(false)
            }
            #[cfg(not(target_os = "macos"))]
            true
        }
    }
}

/// Opens the system's page of apps that may use the microphone.
pub fn open_settings() -> Result<(), NativeError> {
    #[cfg(target_os = "macos")]
    return crate::privacy::open_system_settings(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    );
    #[cfg(windows)]
    return tauri_plugin_opener::open_url("ms-settings:privacy-microphone", None::<&str>)
        .map_err(NativeError::failed);
    #[cfg(target_os = "linux")]
    Err(NativeError::Unsupported {
        what: "A settings page for the microphone".into(),
    })
}
