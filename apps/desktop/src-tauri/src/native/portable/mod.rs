// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The native pieces on Linux and Windows, where one cross-platform crate
//! covers both: the Trash through `trash`, showing a file through the
//! opener plugin, the picker through the dialog plugin and the clipboard
//! through `arboard`. Spell check and thumbnails come from each system, in
//! `linux` and `win`, and the spelling menu is Tauri's, in [`menu`].

mod menu;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as os;

#[cfg(windows)]
mod win;
#[cfg(windows)]
use win as os;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use tauri::{AppHandle, Manager, Runtime, Webview};
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogButtons, MessageDialogResult};
use tokio::sync::oneshot;

use super::{
    blocking, encode, fit, speller, spelling, AttachmentPickerLabels, ClipboardEdit,
    MissingDictionary, Misspelling, NativeError, SpellingChoice, SpellingMenuLabels,
};

/// The misspelled words in `text`, in the languages you use.
pub fn check_spelling<R: Runtime>(app: &AppHandle<R>, text: &str) -> Vec<Misspelling> {
    os::check_spelling(app, text)
}

/// The languages you use that have no dictionary, with the package that
/// adds one. Windows has its own for every language it offers, so only
/// Linux names any.
pub fn missing_dictionaries<R: Runtime>(app: &AppHandle<R>) -> Vec<MissingDictionary> {
    os::missing_dictionaries(app)
}

/// Shows the spelling menu at a point in the webview: the guesses for
/// `word`, from the dictionary for `language` when there is one, then
/// Ignore Spelling and Learn Spelling, then Cut, Copy and Paste, and the
/// page's own items when `labels` has them.
pub async fn spelling_menu<R: Runtime>(
    webview: &Webview<R>,
    word: Option<String>,
    language: Option<String>,
    x: f64,
    y: f64,
    labels: SpellingMenuLabels,
) -> Result<SpellingChoice, NativeError> {
    let app = webview.app_handle().clone();
    let learner = app.clone();
    spelling::run(
        word,
        move |word| os::guesses(&app, word, language.as_deref()),
        |guesses| menu::show(webview.clone(), guesses, x, y, labels),
        speller::ignore,
        move |word| os::learn(&learner, word),
    )
    .await
}

/// Copies, cuts or pastes in the page's focused text, as the webview's own
/// command for it does.
pub async fn edit<R: Runtime>(
    webview: &Webview<R>,
    edit: ClipboardEdit,
) -> Result<(), NativeError> {
    os::edit(webview, edit).map_err(NativeError::failed)
}

/// What the picker picks. GTK's and Windows' pickers take files or folders
/// but not both, so you choose first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pick {
    Files,
    Folders,
}

/// Asks whether you want files or folders, then opens the picker for
/// those, both on the webview's window. Canceling either gives no paths.
pub async fn pick_attachments<R: Runtime>(
    webview: &Webview<R>,
    labels: AttachmentPickerLabels,
) -> Result<Vec<PathBuf>, NativeError> {
    let window = webview.window();
    // The page sends these in its language. English covers a page that
    // doesn't yet.
    let files = labels.files.unwrap_or_else(|| "Files…".to_owned());
    let folders = labels.folder.unwrap_or_else(|| "Folder…".to_owned());
    let cancel = labels.cancel.unwrap_or_else(|| "Cancel".to_owned());

    let (send, answer) = oneshot::channel();
    window
        .dialog()
        .message(labels.message)
        .title(labels.prompt.clone())
        .parent(&window)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            files.clone(),
            folders.clone(),
            cancel,
        ))
        .show_with_result(move |result| {
            let _ = send.send(result);
        });
    let answer = answer.await.map_err(|_| closed())?;
    let Some(pick) = pick_of(&answer, &files, &folders) else {
        return Ok(Vec::new());
    };

    let (send, chosen) = oneshot::channel();
    let dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(labels.prompt);
    let picked = move |paths: Option<Vec<FilePath>>| {
        let _ = send.send(paths.unwrap_or_default());
    };
    match pick {
        Pick::Files => dialog.pick_files(picked),
        Pick::Folders => dialog.pick_folders(picked),
    }
    chosen
        .await
        .map_err(|_| closed())?
        .into_iter()
        .map(|path| path.into_path().map_err(NativeError::failed))
        .collect()
}

/// The picker the button you pressed asks for, or none for a cancel.
fn pick_of(answer: &MessageDialogResult, files: &str, folders: &str) -> Option<Pick> {
    match answer {
        MessageDialogResult::Custom(label) if label == files => Some(Pick::Files),
        MessageDialogResult::Custom(label) if label == folders => Some(Pick::Folders),
        // A custom button comes back by its label, but in case a backend
        // names it by the stock button it stands in for.
        MessageDialogResult::Yes => Some(Pick::Files),
        MessageDialogResult::No => Some(Pick::Folders),
        _ => None,
    }
}

/// The error for a picker that went away without answering.
fn closed() -> NativeError {
    NativeError::failed("the picker closed without an answer")
}

/// The files on the clipboard: its `text/uri-list` on Linux, or its file
/// drop list on Windows. Both name files the app can open, so nothing is
/// copied into `_copies` as it is on a Mac.
pub fn clipboard_files(_copies: &Path) -> Vec<PathBuf> {
    read_clipboard(|clipboard| clipboard.get().file_list()).unwrap_or_default()
}

/// The image on the clipboard as PNG bytes, unless it holds files, which
/// the composer attaches instead.
pub fn clipboard_image() -> Option<Vec<u8>> {
    read_clipboard(|clipboard| {
        if clipboard
            .get()
            .file_list()
            .is_ok_and(|files| !files.is_empty())
        {
            return Ok(None);
        }
        clipboard.get().image().map(|image| png(&image))
    })
    .flatten()
}

/// The plain text on the clipboard, or none when it holds no text.
pub fn clipboard_text() -> Option<String> {
    read_clipboard(|clipboard| clipboard.get_text())
}

/// Puts `text` on the clipboard as plain text and nothing else. On Linux
/// the app itself hands what it copied to whoever pastes, for as long as
/// its handle to the clipboard stays open, so one handle stays open
/// between copies.
pub fn set_clipboard_text(text: &str) -> Result<(), NativeError> {
    static WRITER: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);
    let mut writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    let clipboard = match writer.as_mut() {
        Some(clipboard) => clipboard,
        None => writer.insert(arboard::Clipboard::new().map_err(NativeError::failed)?),
    };
    clipboard.set_text(text).map_err(NativeError::failed)
}

/// `image`, which `arboard` gives as 8-bit RGBA pixels, as PNG bytes.
fn png(image: &arboard::ImageData<'_>) -> Option<Vec<u8>> {
    let width = u32::try_from(image.width).ok()?;
    let height = u32::try_from(image.height).ok()?;
    encode::png(width, height, &image.bytes)
}

/// Reads the clipboard with `read`. An empty clipboard, or one that holds
/// something else, reads as nothing, and so does a clipboard that can't be
/// reached, such as with no display.
fn read_clipboard<T>(
    read: impl FnOnce(&mut arboard::Clipboard) -> Result<T, arboard::Error>,
) -> Option<T> {
    match arboard::Clipboard::new().and_then(|mut clipboard| read(&mut clipboard)) {
        Ok(value) => Some(value),
        Err(arboard::Error::ContentNotAvailable) => None,
        Err(error) => {
            tracing::debug!(%error, "couldn't read the clipboard");
            None
        }
    }
}

/// A thumbnail of the file at `path` as PNG bytes, `size` CSS pixels
/// across on a screen with `scale` device pixels to each, or none when the
/// file should show its icon.
pub async fn thumbnail(path: &Path, size: f64, scale: f64) -> Result<Option<Vec<u8>>, NativeError> {
    let path = path.to_owned();
    let largest = fit::largest(size, scale);
    blocking(move || os::thumbnail(&path, largest)).await
}

/// Moves a file to the Trash (the Recycle Bin on Windows), where the file
/// manager can put it back.
pub fn trash(path: &Path) -> Result<(), NativeError> {
    trash::delete(path).map_err(NativeError::failed)
}

/// Opens a file manager window with `path` selected, through the file
/// manager's own D-Bus service on Linux, or the folder alone where there's
/// none, and through Explorer on Windows.
pub fn reveal(path: &Path) -> Result<(), NativeError> {
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(NativeError::failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILES: &str = "Bestanden…";
    const FOLDERS: &str = "Map…";

    fn custom(label: &str) -> MessageDialogResult {
        MessageDialogResult::Custom(label.to_owned())
    }

    #[test]
    fn each_button_opens_its_own_picker() {
        assert_eq!(pick_of(&custom(FILES), FILES, FOLDERS), Some(Pick::Files));
        assert_eq!(
            pick_of(&custom(FOLDERS), FILES, FOLDERS),
            Some(Pick::Folders)
        );
        assert_eq!(
            pick_of(&MessageDialogResult::Yes, FILES, FOLDERS),
            Some(Pick::Files)
        );
        assert_eq!(
            pick_of(&MessageDialogResult::No, FILES, FOLDERS),
            Some(Pick::Folders)
        );
    }

    #[test]
    fn a_clipboard_image_becomes_a_png_of_the_same_size() {
        let image = arboard::ImageData {
            width: 2,
            height: 1,
            bytes: [255, 0, 0, 255, 0, 255, 0, 128].as_slice().into(),
        };
        let bytes = png(&image).unwrap();
        let reader = png::Decoder::new(std::io::Cursor::new(bytes))
            .read_info()
            .unwrap();
        assert_eq!((reader.info().width, reader.info().height), (2, 1));
    }

    #[test]
    fn canceling_or_closing_the_question_picks_nothing() {
        assert_eq!(pick_of(&custom("Annuleren"), FILES, FOLDERS), None);
        assert_eq!(pick_of(&MessageDialogResult::Cancel, FILES, FOLDERS), None);
        assert_eq!(pick_of(&MessageDialogResult::Ok, FILES, FOLDERS), None);
    }
}
