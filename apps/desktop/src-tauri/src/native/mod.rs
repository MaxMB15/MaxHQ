// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The native pieces the composer needs: spell check that follows macOS,
//! the spelling menu, a picker that takes files and folders together, files
//! and images from the clipboard, plain text to and from it for the raw
//! copy, cut and paste, the webview's own copy, cut and paste for the ones
//! that keep formatting, a description and thumbnail for each attachment,
//! moving a picked file to the Trash, showing a download in Finder, and
//! saving a conversation's export where you pick.
//!
//! The webview can only learn about a path by being handed one: a drop, a
//! paste or the picker. These commands record those in the app's
//! [`Offered`], and the ones that read a file refuse any other path, so a
//! script in the page can't read your disk through them.
//!
//! Linux and Windows share one implementation over cross-platform crates,
//! and only spell checking and thumbnails go to each system's own: Hunspell
//! dictionaries and the freedesktop thumbnail cache on Linux, the system
//! spell checker and the shell's thumbnails on Windows. The spelling menu's
//! layout and the thumbnail sizes are the same everywhere.

mod describe;
mod fit;
mod spelling;
mod text;

// The spell checking and PNG code Linux and Windows share. It's plain
// Rust, so the tests run everywhere.
#[cfg(any(target_os = "linux", windows, test))]
mod encode;
#[cfg(any(target_os = "linux", windows, test))]
mod speller;

// Linux's dictionaries and thumbnail cache. The tests run on any Unix.
#[cfg(any(target_os = "linux", all(unix, test)))]
mod freedesktop;
#[cfg(any(target_os = "linux", all(unix, test)))]
mod hunspell;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(target_os = "macos")]
pub(crate) use macos::quit as macos_quit;

#[cfg(any(target_os = "linux", windows))]
mod portable;
#[cfg(any(windows, test))]
pub mod windows;
#[cfg(any(target_os = "linux", windows))]
use portable as platform;

use std::path::{Path, PathBuf};

use maxhq_app::offered::{NotOffered, Offered};
use maxhq_app::App;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::ipc::{Invoke, InvokeBody, Request, Response};
use tauri::{AppHandle, DragDropEvent, Manager, Runtime, State, Webview, Window, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use thiserror::Error;

use crate::terminal_stream;

pub use describe::PathInfo;

/// The interface labels on the spelling menu.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SpellingMenuLabels {
    pub no_guesses: String,
    pub ignore: String,
    pub learn: String,
    pub cut: String,
    pub copy: String,
    pub paste: String,
    /// The items the page adds after Cut, Copy and Paste, such as Paste as
    /// raw text, in the order they show. Left out, the menu has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub page: Option<Vec<PageItem>>,
}

/// Copy, cut or paste.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ClipboardEdit {
    Copy,
    Cut,
    Paste,
}

/// An item the page adds to the spelling menu and carries out itself, such
/// as Paste as raw text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct PageItem {
    pub text: String,
    /// The keys it shows, as an accelerator such as `Control+Shift+KeyC`.
    /// The page listens for them itself.
    pub keys: Option<String>,
    /// Whether it can be picked now, such as Cut with text selected.
    pub enabled: bool,
}

/// The interface labels on the attachment picker.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[cfg_attr(
    target_os = "macos",
    allow(dead_code, reason = "macOS picks files and folders in one panel")
)]
pub struct AttachmentPickerLabels {
    pub prompt: String,
    pub message: String,
    /// Where the picker can't take files and folders together, a question
    /// asks which first. This is its button for files, in English when
    /// it's left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub files: Option<String>,
    /// The question's button for folders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub folder: Option<String>,
    /// The question's button that cancels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub cancel: Option<String>,
}

/// A word the spell checker doesn't know.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Misspelling {
    /// Where the word starts, in UTF-16 code units, which is how
    /// JavaScript indexes a string.
    pub start: u32,
    /// Where the word ends, in UTF-16 code units.
    pub end: u32,
    /// The word as written.
    pub word: String,
    /// The language the checker took its sentence to be in, such as `en`
    /// or `nl`. Pass it back to [`spelling_menu`] so the guesses come from
    /// the same dictionary.
    pub language: Option<String>,
}

/// A point in the webview, in CSS pixels from its top left corner, such as
/// a `contextmenu` event's `clientX` and `clientY`.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Type)]
pub struct WebviewPoint {
    /// Pixels from the left edge.
    #[specta(type = specta_typescript::Number)]
    pub x: f64,
    /// Pixels from the top edge.
    #[specta(type = specta_typescript::Number)]
    pub y: f64,
}

/// What you picked in the spelling menu. Cut, copy and paste go straight
/// to the focused text through the webview, so they come back as `none`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SpellingChoice {
    /// The menu closed without a spelling choice.
    None,
    /// Put this word in place of the misspelling.
    Replace {
        /// The guess you picked.
        word: String,
    },
    /// The word is now ignored everywhere in the app until it quits, so
    /// check the text again.
    Ignored,
    /// The word is now in your dictionary, so check the text again. On
    /// macOS and Windows that's the system's own, which other apps share.
    Learned,
    /// One of the page's own items, for the page to do.
    Page {
        /// Its place among those items, from 0.
        index: u32,
    },
}

/// A language you use that no installed dictionary checks, and the package
/// that adds one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct MissingDictionary {
    /// The language as a BCP 47 tag, such as `nl` or `en-GB`.
    pub language: String,
    /// The package to install for it, such as `hunspell-nl`.
    pub package: String,
}

/// Why a native command failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type, Error)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NativeError {
    /// This platform has no such thing.
    #[cfg_attr(
        target_os = "macos",
        allow(dead_code, reason = "macOS has every piece")
    )]
    #[error("{what} isn't available on this platform")]
    Unsupported {
        /// What the command would have done.
        what: String,
    },
    /// The path didn't come from a drop, a paste or the picker.
    #[error("{path} wasn't dropped, pasted or picked")]
    NotOffered {
        /// The path the webview asked about.
        path: String,
    },
    /// Anything else.
    #[error("{message}")]
    Failed {
        /// What went wrong.
        message: String,
    },
}

impl NativeError {
    /// A failure described by `message`.
    pub(crate) fn failed(message: impl ToString) -> Self {
        Self::Failed {
            message: message.to_string(),
        }
    }
}

impl From<NotOffered> for NativeError {
    fn from(error: NotOffered) -> Self {
        Self::NotOffered { path: error.path }
    }
}

/// Records the paths of a file drop, for the window's event handler.
/// Tauri tells the webview about the drop in the same main thread turn,
/// before the webview can ask about the paths.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event
        && let Some(app) = window.try_state::<App>()
    {
        app.offered().offer(paths.iter().cloned());
    }
}

/// Runs blocking native work on Tauri's blocking pool.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, NativeError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(NativeError::failed)
}

/// Finds the misspelled words in the composer's text, with the languages
/// and learned words from the system's settings, so Dutch and English can
/// share a message: macOS guesses each sentence's language, and elsewhere a
/// word is misspelled only when none of your languages knows it. On Linux
/// the languages come from your locale, and a language with no dictionary
/// installed isn't checked.
#[tauri::command]
#[specta::specta]
pub async fn check_spelling(app: AppHandle, text: String) -> Result<Vec<Misspelling>, NativeError> {
    blocking(move || platform::check_spelling(&app, &text)).await
}

/// The languages you use that spell check can't check, for Settings to
/// name with the package that adds each. Only Linux leaves dictionaries to
/// you, so elsewhere it's always empty.
#[tauri::command]
#[specta::specta]
pub async fn missing_dictionaries(app: AppHandle) -> Result<Vec<MissingDictionary>, NativeError> {
    blocking(move || platform::missing_dictionaries(&app)).await
}

/// Shows the spelling menu at a point in the webview. With a misspelled
/// word the menu offers guesses, Ignore Spelling and Learn Spelling, and it
/// always offers Cut, Copy and Paste, then the page's own items when the
/// labels have them. Resolves once the menu closes. Ignore and Learn are
/// already done by then, and one of the page's items comes back for the
/// page to do.
#[tauri::command]
#[specta::specta]
pub async fn spelling_menu(
    webview: Webview,
    word: Option<String>,
    language: Option<String>,
    at: WebviewPoint,
    labels: SpellingMenuLabels,
) -> Result<SpellingChoice, NativeError> {
    platform::spelling_menu(&webview, word, language, at.x, at.y, labels).await
}

/// Opens the system picker for files and folders together and resolves
/// with the chosen paths, or none if you cancel.
#[tauri::command]
#[specta::specta]
pub async fn pick_attachments(
    webview: Webview,
    app: State<'_, App>,
    labels: AttachmentPickerLabels,
) -> Result<Vec<String>, NativeError> {
    let picked = platform::pick_attachments(&webview, labels).await?;
    Ok(hand_over(app.offered(), picked))
}

/// The files on the clipboard, such as ones copied in Finder. Empty when
/// it holds none. On a Mac a file only the system may read, such as a
/// photo copied on a phone, comes as a copy in the app's cache, since maxd
/// can't open the original.
#[tauri::command]
#[specta::specta]
pub async fn read_clipboard_files(
    handle: AppHandle,
    app: State<'_, App>,
) -> Result<Vec<String>, NativeError> {
    let copies = pasted_copies(&handle);
    let files = blocking(move || platform::clipboard_files(&copies)).await?;
    Ok(hand_over(app.offered(), files))
}

/// The plain text on the clipboard, or none when it holds no text. Paste
/// as raw text reads it here, since the webview hands the page the
/// clipboard only inside a paste event.
#[tauri::command]
#[specta::specta]
pub async fn read_clipboard_text() -> Result<Option<String>, NativeError> {
    blocking(platform::clipboard_text).await
}

/// Puts `text` on the clipboard as plain text and nothing else, for Copy
/// as raw text. The webview's own clipboard calls need a click or a key in
/// the page, which a native menu's pick isn't.
#[tauri::command]
#[specta::specta]
pub async fn write_clipboard_text(text: String) -> Result<(), NativeError> {
    blocking(move || platform::set_clipboard_text(&text)).await?
}

/// Copies, cuts or pastes in the page's focused text the way the system's
/// own menu item does, so the page hears the usual copy, cut or paste
/// event with everything the clipboard holds. The keys and menu items that
/// keep formatting call it while the usual keys are set to raw text: the
/// webview never lets a page paste, and lets it copy only from a click or a
/// key in it, which a native menu's pick isn't.
#[tauri::command]
#[specta::specta]
pub async fn clipboard_edit(webview: Webview, edit: ClipboardEdit) -> Result<(), NativeError> {
    platform::edit(&webview, edit).await
}

/// Where copies of pasted files out of reach go, in the app's cache.
fn pasted_copies(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("maxhq"))
        .join("pasted")
}

/// Remembers paths and turns them into strings for the webview.
fn hand_over(offered: &Offered, paths: Vec<PathBuf>) -> Vec<String> {
    let strings = paths
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    offered.offer(paths);
    strings
}

/// Describes dropped, pasted or picked paths for their chips, in the same
/// order.
#[tauri::command]
#[specta::specta]
pub async fn describe_paths(
    app: State<'_, App>,
    paths: Vec<String>,
) -> Result<Vec<PathInfo>, NativeError> {
    for path in &paths {
        app.offered().check(path)?;
    }
    blocking(move || paths.iter().map(|path| describe::describe(path)).collect()).await
}

/// Moves a dropped, pasted or picked file to the Trash, where Finder can
/// put it back, such as a GitHub App key once its devices hold it. Folders,
/// links and paths you didn't hand over are refused.
#[tauri::command]
#[specta::specta]
pub async fn trash_offered(app: State<'_, App>, path: String) -> Result<(), NativeError> {
    let path = app.offered().check(&path)?;
    blocking(move || trash_file(&path, platform::trash)).await?
}

/// Moves a file or folder of the app's own to the Trash.
pub(crate) fn trash(path: &Path) -> Result<(), NativeError> {
    platform::trash(path)
}

/// Moves `path` to the Trash with `trash` if it's a plain file.
fn trash_file(
    path: &Path,
    trash: impl FnOnce(&Path) -> Result<(), NativeError>,
) -> Result<(), NativeError> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => trash(path),
        Ok(_) => Err(NativeError::failed(format!(
            "{} isn't a file",
            path.display()
        ))),
        Err(error) => Err(NativeError::failed(error)),
    }
}

/// The folder under the user's Downloads that files from remote agents land
/// in.
pub const DOWNLOADS_FOLDER: &str = "MaxHQ";

/// Shows a file from a remote agent in Finder, selected. Only a path inside
/// `~/Downloads/MaxHQ` is shown, so the page can't point Finder elsewhere.
#[tauri::command]
#[specta::specta]
pub async fn reveal_download(app: AppHandle, path: String) -> Result<(), NativeError> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(NativeError::failed)?
        .join(DOWNLOADS_FOLDER);
    blocking(move || platform::reveal(&inside(&downloads, Path::new(&path))?)).await?
}

/// Shows a file or folder of a checkout on this computer in Finder, or the
/// system's file manager, selected. It only points at what's there and opens
/// nothing. A path has to be on one of this computer's own disks, since
/// even looking at a share on another machine signs in to it on Windows.
#[tauri::command]
#[specta::specta]
pub async fn reveal_file(path: String) -> Result<(), NativeError> {
    blocking(move || {
        let path = Path::new(&path);
        if !on_own_disk(path) {
            return Err(NativeError::failed("that isn't a file on this computer"));
        }
        let path = path.canonicalize().map_err(NativeError::failed)?;
        platform::reveal(&path)
    })
    .await?
}

/// Whether `path` starts at the root of a disk, and not at a share's.
fn on_own_disk(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    match path.components().next() {
        Some(Component::RootDir) => !cfg!(windows),
        Some(Component::Prefix(prefix)) => {
            path.is_absolute() && matches!(prefix.kind(), Prefix::Disk(_))
        }
        _ => false,
    }
}

/// `path` with its links resolved, if it exists and lies inside `folder`.
fn inside(folder: &Path, path: &Path) -> Result<PathBuf, NativeError> {
    let outside = || NativeError::failed(format!("{} isn't a download", path.display()));
    let folder = std::fs::canonicalize(folder).map_err(|_| outside())?;
    let path = std::fs::canonicalize(path).map_err(|_| outside())?;
    if path.starts_with(&folder) && path != folder {
        Ok(path)
    } else {
        Err(outside())
    }
}

/// The file an export went to, for the menu to name it and the next export
/// to start in the same folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct SavedExport {
    /// The file's name, such as `Fix the login bug 2026-11-08.md`.
    pub name: String,
    /// The folder it's in.
    pub folder: Option<String>,
}

/// Asks where to save a conversation's export in the system save dialog,
/// suggesting `name` in `folder`, and writes `text` there. Resolves with
/// the file written, or none if you cancel. Only the file you chose in the
/// dialog is ever written, so the page can't write anywhere else.
#[tauri::command]
#[specta::specta]
pub async fn save_export(
    window: Window,
    text: String,
    name: String,
    folder: Option<String>,
) -> Result<Option<SavedExport>, NativeError> {
    // A visual saves as a web page, and everything else as Markdown.
    let (kind, extension) = if name.ends_with(".html") {
        ("Web page", "html")
    } else {
        ("Markdown", "md")
    };
    let Some(path) = ask_where(&window, name, folder, kind, extension).await? else {
        return Ok(None);
    };
    blocking(move || write_export(&path, text.as_bytes()))
        .await?
        .map(Some)
}

/// The header that names a picture to save. A header holds only ASCII, so
/// the name in it is percent-encoded.
const NAME_HEADER: &str = "maxhq-name";

/// Asks where to save a picture in the system save dialog, suggesting the
/// name in the `maxhq-name` header, and writes the request's bytes there.
/// Resolves with the file written, or none if you cancel. As with an
/// export, only the file you chose in the dialog is ever written.
///
/// It takes raw bytes, which the generated bindings can't describe, so
/// `src/native/files.ts` wraps it by hand.
#[tauri::command]
async fn save_image(
    window: Window,
    request: Request<'_>,
) -> Result<Option<SavedExport>, NativeError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(NativeError::failed("a picture must come as raw bytes"));
    };
    let bytes = bytes.clone();
    let name = request
        .headers()
        .get(NAME_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(percent_decoded)
        .ok_or_else(|| NativeError::failed("a picture needs its name in maxhq-name"))?;
    let extension = Path::new(&name)
        .extension()
        .map(|extension| extension.to_string_lossy().into_owned())
        .ok_or_else(|| NativeError::failed("a picture's name needs an extension"))?;
    let kind = format!("{} image", extension.to_uppercase());
    let Some(path) = ask_where(&window, name, None, &kind, &extension).await? else {
        return Ok(None);
    };
    blocking(move || write_export(&path, &bytes))
        .await?
        .map(Some)
}

/// Asks where to save a file in the system save dialog, suggesting `name`
/// in `folder` and offering files of `kind`, which end in `extension`.
/// Resolves with the path chosen, or none if you cancel.
async fn ask_where(
    window: &Window,
    name: String,
    folder: Option<String>,
    kind: &str,
    extension: &str,
) -> Result<Option<PathBuf>, NativeError> {
    let (send, answer) = tokio::sync::oneshot::channel();
    let dialog = window
        .dialog()
        .file()
        .set_parent(window)
        .set_file_name(name)
        .add_filter(kind, &[extension]);
    let dialog = match folder {
        Some(folder) => dialog.set_directory(folder),
        None => dialog,
    };
    dialog.save_file(move |path| {
        let _ = send.send(path);
    });
    let chosen = answer
        .await
        .map_err(|_| NativeError::failed("the save dialog closed without an answer"))?;
    chosen
        .map(|chosen| chosen.into_path().map_err(NativeError::failed))
        .transpose()
}

/// `text` with each `%XX` turned back into its byte, as `encodeURIComponent`
/// wrote it, or none when that isn't UTF-8 or a `%` has no two hex digits.
fn percent_decoded(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let Some((&byte, tail)) = rest.split_first() {
        if byte != b'%' {
            bytes.push(byte);
            rest = tail;
            continue;
        }
        let (hex, tail) = tail.split_at_checked(2)?;
        if !hex.iter().all(u8::is_ascii_hexdigit) {
            return None;
        }
        bytes.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
        rest = tail;
    }
    String::from_utf8(bytes).ok()
}

/// Writes an export's or a picture's bytes to `path`, replacing what was
/// there, which the save dialog already asked about.
fn write_export(path: &Path, contents: &[u8]) -> Result<SavedExport, NativeError> {
    std::fs::write(path, contents).map_err(NativeError::failed)?;
    Ok(SavedExport {
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        folder: path
            .parent()
            .map(|folder| folder.to_string_lossy().into_owned()),
    })
}

/// Asks for a folder, or a file when `file` is set, on this Mac in the
/// system picker, titled `title` and opening at `start` when it's given.
/// Resolves with the chosen path, or none if you cancel. The path only
/// fills a field, so it isn't offered for attaching.
#[tauri::command]
#[specta::specta]
pub async fn pick_path(
    window: Window,
    title: String,
    start: Option<String>,
    file: bool,
) -> Result<Option<String>, NativeError> {
    let (send, answer) = tokio::sync::oneshot::channel();
    let dialog = window.dialog().file().set_parent(&window).set_title(title);
    let dialog = match start {
        Some(start) => dialog.set_directory(start),
        None => dialog,
    };
    let picked = move |path| {
        let _ = send.send(path);
    };
    if file {
        dialog.pick_file(picked);
    } else {
        dialog.pick_folder(picked);
    }
    let chosen = answer
        .await
        .map_err(|_| NativeError::failed("the picker closed without an answer"))?;
    chosen
        .map(|chosen| {
            let path = chosen.into_path().map_err(NativeError::failed)?;
            Ok(path.to_string_lossy().into_owned())
        })
        .transpose()
}

/// The image on the clipboard as PNG, JPEG or HEIC bytes, or an empty body
/// when there's none. A clipboard holding files counts as having no image,
/// since Finder puts the files' icons there too. A photo copied on a phone
/// comes through [`read_clipboard_files`] instead.
///
/// It answers with raw bytes, which the generated bindings can't describe,
/// so `src/native/files.ts` wraps it by hand.
#[tauri::command]
async fn read_clipboard_image() -> Result<Response, NativeError> {
    let image = blocking(platform::clipboard_image).await?;
    Ok(Response::new(image.unwrap_or_default()))
}

/// A thumbnail of a dropped, pasted or picked path as PNG bytes, at most
/// `size` CSS pixels on a side and `scale` pixels per CSS pixel. Files
/// without a preview get their Finder or Explorer icon. An empty body means
/// there's nothing to show, such as for a file that's gone, or on Linux a
/// file that's neither a picture nor in the thumbnail cache.
///
/// It answers with raw bytes, which the generated bindings can't describe,
/// so `src/native/files.ts` wraps it by hand.
#[tauri::command]
async fn thumbnail(
    app: State<'_, App>,
    path: String,
    size: f64,
    scale: f64,
) -> Result<Response, NativeError> {
    let path = app.offered().check(&path)?;
    if !(size.is_finite() && scale.is_finite() && size > 0.0 && scale > 0.0) {
        return Err(NativeError::failed(
            "a thumbnail needs a positive size and scale",
        ));
    }
    let png = platform::thumbnail(&path, size, scale).await?;
    Ok(Response::new(png.unwrap_or_default()))
}

/// The commands that answer with or take raw bytes, by name.
const RAW_COMMANDS: [&str; 3] = ["read_clipboard_image", "thumbnail", "save_image"];

/// Combines the generated handler with the commands that answer with raw
/// bytes and the terminal ones, which the generated bindings can't list.
pub fn invoke_handler(
    typed: impl Fn(Invoke) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke) -> bool + Send + Sync + 'static {
    let raw = raw_handler();
    move |invoke| {
        let command = invoke.message.command();
        if RAW_COMMANDS.contains(&command) || terminal_stream::COMMANDS.contains(&command) {
            raw(invoke)
        } else {
            typed(invoke)
        }
    }
}

/// The handler for the commands that answer with raw bytes, and the
/// terminal ones.
fn raw_handler() -> impl Fn(Invoke) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        read_clipboard_image,
        thumbnail,
        save_image,
        terminal_stream::terminal_attach,
        terminal_stream::terminal_detach,
        terminal_stream::terminal_input,
    ]
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    #[test]
    fn only_plain_files_go_to_the_trash() {
        let dir = std::env::temp_dir().join(format!("maxhq-trash-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("folder")).unwrap();
        let key = dir.join("app.private-key.pem");
        std::fs::write(&key, "test-not-a-real-key").unwrap();
        let trashed = Mutex::new(Vec::new());
        let trash = |path: &Path| {
            trashed.lock().unwrap().push(path.to_owned());
            Ok(())
        };
        assert_eq!(trash_file(&key, trash), Ok(()));
        assert!(trash_file(&dir.join("folder"), trash).is_err());
        assert!(trash_file(&dir.join("gone.pem"), trash).is_err());
        #[cfg(unix)]
        {
            let link = dir.join("link.pem");
            std::os::unix::fs::symlink(&key, &link).unwrap();
            assert!(trash_file(&link, trash).is_err());
        }
        assert_eq!(*trashed.lock().unwrap(), [key]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_paths_on_this_computers_disks_are_shown() {
        assert!(on_own_disk(&std::env::temp_dir()));
        assert!(!on_own_disk(Path::new("src/app.ts")));
        #[cfg(windows)]
        for share in [r"\\elsewhere\share\app.ts", r"\app.ts", r"C:app.ts"] {
            assert!(!on_own_disk(Path::new(share)), "{share}");
        }
    }

    #[test]
    fn an_export_is_written_where_you_chose() {
        let dir = std::env::temp_dir().join(format!("maxhq-export-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Fix the login 2026-11-08.md");
        std::fs::write(&path, "an older export").unwrap();

        let saved = write_export(&path, b"# Fix the login\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "# Fix the login\n");
        assert_eq!(saved.name, "Fix the login 2026-11-08.md");
        assert_eq!(saved.folder, Some(dir.to_string_lossy().into_owned()));
        assert!(write_export(&dir.join("gone").join("x.md"), b"text").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_picture_name_comes_back_from_its_header() {
        assert_eq!(percent_decoded("screen.png").as_deref(), Some("screen.png"));
        assert_eq!(
            percent_decoded("caf%C3%A9%20%2F%20menu.jpg").as_deref(),
            Some("café / menu.jpg")
        );
        assert_eq!(percent_decoded("100%25.png").as_deref(), Some("100%.png"));
        assert_eq!(percent_decoded("bad%2.png"), None);
        assert_eq!(percent_decoded("bad%+1.png"), None);
        assert_eq!(percent_decoded("cut%"), None);
        assert_eq!(percent_decoded("%FF.png"), None);
    }

    #[test]
    fn only_downloads_are_shown() {
        let dir = std::env::temp_dir().join(format!("maxhq-reveal-{}", std::process::id()));
        let downloads = dir.join(DOWNLOADS_FOLDER);
        std::fs::create_dir_all(downloads.join("site")).unwrap();
        let file = downloads.join("site").join("notes.txt");
        std::fs::write(&file, "notes").unwrap();
        let elsewhere = dir.join("elsewhere.txt");
        std::fs::write(&elsewhere, "elsewhere").unwrap();
        let real = std::fs::canonicalize(&file).unwrap();

        assert_eq!(inside(&downloads, &file), Ok(real));
        assert!(inside(&downloads, &downloads).is_err());
        assert!(inside(&downloads, &elsewhere).is_err());
        assert!(inside(&downloads, &downloads.join("..").join("elsewhere.txt")).is_err());
        assert!(inside(&downloads, &downloads.join("gone.txt")).is_err());
        #[cfg(unix)]
        {
            let link = downloads.join("link.txt");
            std::os::unix::fs::symlink(&elsewhere, &link).unwrap();
            assert!(inside(&downloads, &link).is_err());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
