// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Files, images and plain text on the clipboard, read straight from
//! `NSPasteboard`. The webview's paste event names copied files without
//! their paths, and Tauri's clipboard plugin hands over images as raw
//! pixels. Plain text also goes the other way, for Copy as raw text.
//!
//! Universal Clipboard hands over what you copied on a phone as files in
//! its own group container, which macOS lets no other app read: maxd gets
//! "Operation not permitted" opening one. Reading a file's URL from the
//! pasteboard lets this process open it, though, so a file out of reach is
//! copied into the app's cache here, and the copy's path goes to the
//! composer in its place. A phone's photos often come as files alone, with
//! no picture on the pasteboard. Where the file won't open, the copy is
//! made from the bytes its item holds, if it holds any.

// Reading objects of a class, encoding a bitmap and looking up a file
// type take untyped arguments.
#![allow(unsafe_code)]

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{msg_send, ClassType};
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSPasteboard, NSPasteboardItem,
    NSPasteboardTypeFileURL, NSPasteboardTypeString, NSPasteboardTypeTIFF,
    NSPasteboardURLReadingFileURLsOnlyKey,
};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSURL};

use crate::native::NativeError;

// `UTType`, which names the type of a file from its extension. AppKit
// loads it too, but the class lookup shouldn't depend on that.
#[link(name = "UniformTypeIdentifiers", kind = "framework")]
unsafe extern "C" {}

/// The picture types a pasteboard holds as they are, each with the
/// extensions of a file of that type. A copy renamed to fit its type takes
/// the first.
const PICTURES: [(&str, &[&str]); 6] = [
    ("public.jpeg", &["jpg", "jpeg"]),
    ("public.heic", &["heic"]),
    ("public.png", &["png"]),
    ("public.heif", &["heif", "hif"]),
    ("com.compuserve.gif", &["gif"]),
    ("org.webmproject.webp", &["webp"]),
];

/// What a photo copied on a phone may come as besides its own type, since
/// a phone may send it in another format than its name says.
const PHOTO_KINDS: [&str; 3] = ["public.jpeg", "public.heic", "public.png"];

/// Types that describe a copied file without holding it: Finder puts the
/// file's icon and name on the pasteboard next to its path. Never TIFF,
/// then, which is how Finder hands over the icon.
const DESCRIBING: [&str; 5] = [
    "public.tiff",
    "com.apple.icns",
    "public.utf8-plain-text",
    "public.plain-text",
    "public.file-url",
];

/// How long a copy stays in the cache. The composer stages it at once,
/// and a day leaves room for a slow upload and its retries.
const KEEP_COPIES: Duration = Duration::from_secs(24 * 60 * 60);

/// The files on the general clipboard. One out of reach, such as a photo
/// copied on a phone, comes as a copy in `copies`.
pub fn clipboard_files(copies: &Path) -> Vec<PathBuf> {
    autoreleasepool(|_| {
        let pasteboard = NSPasteboard::generalPasteboard();
        // Reading the URLs is what lets this process open the files, so
        // they're held until the copies are made.
        let urls = file_urls(&pasteboard);
        let items = file_items(&pasteboard);
        let files = within_reach(paths_of(&urls), &items, copies);
        drop(urls);
        files
    })
}

/// The image on the general clipboard, in its own format where that's PNG,
/// JPEG or HEIC. A clipboard holding files has none, since Finder puts
/// their icons there too. A file out of reach comes through
/// [`clipboard_files`] as a copy instead.
pub fn clipboard_image() -> Option<Vec<u8>> {
    autoreleasepool(|_| {
        let pasteboard = NSPasteboard::generalPasteboard();
        if file_paths(&pasteboard).is_empty() {
            image(&pasteboard)
        } else {
            None
        }
    })
}

/// The plain text on the general clipboard, or none when it holds none.
pub fn clipboard_text() -> Option<String> {
    autoreleasepool(|_| {
        // SAFETY: An AppKit pasteboard type constant.
        let plain = unsafe { NSPasteboardTypeString };
        NSPasteboard::generalPasteboard()
            .stringForType(plain)
            .map(|text| text.to_string())
    })
}

/// Puts `text` on the general clipboard as plain text, with every other
/// type it held taken off.
pub fn set_clipboard_text(text: &str) -> Result<(), NativeError> {
    autoreleasepool(|_| {
        let pasteboard = NSPasteboard::generalPasteboard();
        pasteboard.clearContents();
        // SAFETY: An AppKit pasteboard type constant.
        let plain = unsafe { NSPasteboardTypeString };
        if pasteboard.setString_forType(&NSString::from_str(text), plain) {
            Ok(())
        } else {
            Err(NativeError::failed("the clipboard didn't take the text"))
        }
    })
}

/// The file paths on a pasteboard.
fn file_paths(pasteboard: &NSPasteboard) -> Vec<PathBuf> {
    paths_of(&file_urls(pasteboard))
}

/// The paths of file URLs, without any that has none.
fn paths_of(urls: &[Retained<NSURL>]) -> Vec<PathBuf> {
    urls.iter().filter_map(|url| url.to_file_path()).collect()
}

/// The file URLs on a pasteboard. macOS lets the process that reads them
/// open their files.
fn file_urls(pasteboard: &NSPasteboard) -> Vec<Retained<NSURL>> {
    let classes = NSArray::from_slice(&[NSURL::class()]);
    let yes = NSNumber::new_bool(true);
    // SAFETY: An AppKit option key constant.
    let file_urls_only = unsafe { NSPasteboardURLReadingFileURLsOnlyKey };
    let options =
        NSDictionary::from_slices(&[file_urls_only], &[AsRef::<AnyObject>::as_ref(&*yes)]);
    // SAFETY: The classes are pasteboard readable, and the option takes a
    // boolean number.
    let objects = unsafe { pasteboard.readObjectsForClasses_options(&classes, Some(&options)) };
    objects
        .iter()
        .flat_map(|objects| objects.iter())
        .filter_map(|object| object.downcast::<NSURL>().ok())
        .collect()
}

/// What a clipboard item holds besides its file's path.
trait Held {
    /// The types it holds, without fetching their bytes, which a phone
    /// sends only when asked.
    fn kinds(&self) -> Vec<String>;
    /// Writes its bytes of type `kind` to a new file at `to`.
    fn write(&self, kind: &str, to: &Path) -> io::Result<()>;
}

/// An item on a pasteboard.
struct Item(Retained<NSPasteboardItem>);

impl Held for Item {
    fn kinds(&self) -> Vec<String> {
        self.0.types().iter().map(|kind| kind.to_string()).collect()
    }

    fn write(&self, kind: &str, to: &Path) -> io::Result<()> {
        let data = self
            .0
            .dataForType(&NSString::from_str(kind))
            .ok_or_else(|| io::Error::new(ErrorKind::NotFound, "the clipboard no longer has it"))?;
        // SAFETY: Nothing changes the data while it's written out. Writing
        // from the pasteboard's own buffer keeps a large file from sitting
        // in memory twice.
        fs::write(to, unsafe { data.as_bytes_unchecked() })
    }
}

/// Each item on a pasteboard that names a file, by that file's path.
fn file_items(pasteboard: &NSPasteboard) -> HashMap<PathBuf, Item> {
    // SAFETY: An AppKit type constant.
    let file_url = unsafe { NSPasteboardTypeFileURL };
    pasteboard
        .pasteboardItems()
        .iter()
        .flat_map(|items| items.iter())
        .filter_map(|item| {
            let url = NSURL::URLWithString(&*item.stringForType(file_url)?)?;
            Some((url.to_file_path()?, Item(item)))
        })
        .collect()
}

/// `paths` with each one out of reach swapped for a copy in `copies`, made
/// from the file itself or else from the bytes its item holds. A path stays
/// as it is when it's within reach or when no copy can be made, and then
/// staging it says why.
fn within_reach(
    paths: Vec<PathBuf>,
    items: &HashMap<PathBuf, impl Held>,
    copies: &Path,
) -> Vec<PathBuf> {
    let mut pruned = false;
    paths
        .into_iter()
        .map(|path| {
            let held = items
                .get(&path)
                .and_then(|item| Some((item, content_of(item, &path)?)));
            // A file elsewhere is only opened when its item holds bytes to
            // copy instead, so one copied in Finder, whose item holds only
            // its icon and name, can't ask you for access here.
            let away = in_group_container(&path) || (held.is_some() && refused(&path));
            if !away {
                return path;
            }
            if !pruned {
                prune(copies);
                pruned = true;
            }
            path.file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| copy_into(copies, name, |to| copy_file(&path, to)))
                .or_else(|| {
                    let (item, (kind, name)) = held?;
                    copy_into(copies, &name, |to| item.write(&kind, to))
                })
                .unwrap_or(path)
        })
        .collect()
}

/// Copies the bytes of the file at `from` to a new file at `to`, and none
/// of its permissions or attributes.
fn copy_file(from: &Path, to: &Path) -> io::Result<()> {
    let mut file = File::open(from)?;
    io::copy(&mut file, &mut File::create(to)?)?;
    Ok(())
}

/// The type of the bytes `item` holds for the file at `path`, and the name
/// a copy of them takes: the file's own type first, then for a picture
/// JPEG, HEIC or PNG under a name renamed to fit. Never a type that only
/// describes the file.
fn content_of(item: &impl Held, path: &Path) -> Option<(String, String)> {
    let name = path.file_name()?.to_str()?;
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let held = item.kinds();
    let holds = |kind: &str| !DESCRIBING.contains(&kind) && held.iter().any(|each| each == kind);
    if let Some(own) = own_kind(&extension)
        && holds(&own)
    {
        return Some((own, name.to_owned()));
    }
    let picture = PICTURES
        .iter()
        .any(|(_, extensions)| extensions.contains(&extension.as_str()));
    if !picture {
        return None;
    }
    let kind = PHOTO_KINDS.into_iter().find(|kind| holds(kind))?;
    Some((kind.to_owned(), fitted_name(name, kind)))
}

/// The type of a file with `extension`, such as `com.adobe.pdf` for `pdf`.
fn own_kind(extension: &str) -> Option<String> {
    if extension.is_empty() {
        return None;
    }
    let class = AnyClass::get(c"UTType")?;
    let extension = NSString::from_str(extension);
    // SAFETY: `typeWithFilenameExtension:` takes a string and returns a
    // type, or nil when the extension is no use.
    let kind: Option<Retained<AnyObject>> =
        unsafe { msg_send![class, typeWithFilenameExtension: &*extension] };
    // SAFETY: A type's identifier is a string.
    let identifier: Retained<NSString> = unsafe { msg_send![&*kind?, identifier] };
    Some(identifier.to_string())
}

/// `name` with the usual extension for the picture type `kind`, such as a
/// copied `IMG_1070.HEIC` whose bytes came as JPEG.
fn fitted_name(name: &str, kind: &str) -> String {
    let Some((_, extensions)) = PICTURES.iter().find(|(each, _)| *each == kind) else {
        return name.to_owned();
    };
    let path = Path::new(name);
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase);
    if extension.is_some_and(|extension| extensions.contains(&extension.as_str())) {
        return name.to_owned();
    }
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(name);
    format!("{stem}.{}", extensions[0])
}

/// Whether a file is in a group container, so it belongs to another app, as
/// Universal Clipboard's do, and maxd can't open it.
fn in_group_container(path: &Path) -> bool {
    let names: Vec<_> = path.components().map(|part| part.as_os_str()).collect();
    names
        .windows(2)
        .any(|pair| pair[0] == "Library" && pair[1] == "Group Containers")
}

/// Whether the system refuses to open a file.
fn refused(path: &Path) -> bool {
    matches!(File::open(path), Err(err) if err.kind() == ErrorKind::PermissionDenied)
}

/// Writes a file called `name` with `write` into a new folder of its own
/// in `copies`, so two copies of the same name never meet. Gives the
/// file's path, or none when it can't, and then leaves nothing behind.
fn copy_into(
    copies: &Path,
    name: &str,
    write: impl FnOnce(&Path) -> io::Result<()>,
) -> Option<PathBuf> {
    let folder = match new_folder(copies) {
        Ok(folder) => folder,
        Err(error) => {
            tracing::warn!(%error, "couldn't make a folder for a pasted file");
            return None;
        }
    };
    let copy = folder.join(name);
    match write(&copy) {
        Ok(()) => Some(copy),
        Err(error) => {
            tracing::warn!(%error, "couldn't copy a pasted file from the clipboard");
            let _ = fs::remove_dir_all(&folder);
            None
        }
    }
}

/// A new, empty folder in `copies`.
fn new_folder(copies: &Path) -> io::Result<PathBuf> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    fs::create_dir_all(copies)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    loop {
        let folder = copies.join(format!("{now}-{}", NEXT.fetch_add(1, Ordering::Relaxed)));
        match fs::create_dir(&folder) {
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            made => return made.map(|()| folder),
        }
    }
}

/// Deletes the copies made over [`KEEP_COPIES`] ago, which nothing reads
/// anymore.
fn prune(copies: &Path) {
    let Ok(entries) = fs::read_dir(copies) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .is_ok_and(|at| at.elapsed().is_ok_and(|age| age > KEEP_COPIES));
        if old {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// The first of `kinds` the pasteboard holds, without fetching its bytes.
fn held<'a>(pasteboard: &NSPasteboard, kinds: &[&'a str]) -> Option<&'a str> {
    let types: Vec<String> = pasteboard
        .types()?
        .iter()
        .map(|kind| kind.to_string())
        .collect();
    kinds
        .iter()
        .copied()
        .find(|kind| types.iter().any(|held| held == kind))
}

/// A pasteboard's image as PNG, JPEG or HEIC bytes as it came, or TIFF
/// turned into PNG. Screenshots arrive as PNG, and images copied from most
/// apps arrive as TIFF.
fn image(pasteboard: &NSPasteboard) -> Option<Vec<u8>> {
    if let Some(kind) = held(pasteboard, &["public.png", "public.jpeg", "public.heic"]) {
        return Some(pasteboard.dataForType(&NSString::from_str(kind))?.to_vec());
    }
    // SAFETY: AppKit's own type constant.
    let tiff = pasteboard.dataForType(unsafe { NSPasteboardTypeTIFF })?;
    let bitmap = NSBitmapImageRep::imageRepWithData(&tiff)?;
    // SAFETY: An empty dictionary asks for no encoder properties.
    let encoded = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    Some(encoded.to_vec())
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{NSPasteboardTypePNG, NSPasteboardWriting};
    use objc2_foundation::NSData;

    use super::*;

    /// A private pasteboard that doesn't touch your clipboard, released
    /// when dropped.
    struct Scratch(Retained<NSPasteboard>);

    impl Scratch {
        fn new() -> Self {
            Self(NSPasteboard::pasteboardWithUniqueName())
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            // SAFETY: `releaseGlobally` takes no arguments and returns
            // nothing.
            let () = unsafe { msg_send![&*self.0, releaseGlobally] };
        }
    }

    /// A folder of its own under the system's temporary folder, deleted
    /// when dropped.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("maxhq-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// A tiny PNG, one red pixel.
    const PIXEL: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8,
        0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    const JPEG: &[u8] = b"\xff\xd8\xff\xe0 a photo";

    /// Where Universal Clipboard puts a file copied on a phone.
    fn phone(name: &str) -> PathBuf {
        PathBuf::from(format!(
            "/Users/someone/Library/Group Containers/group.example/shared-pasteboard/items/1F2E/{name}"
        ))
    }

    /// An item that holds `bytes` under each of `kinds`, and remembers
    /// what it was asked for.
    struct Fake {
        kinds: Vec<String>,
        bytes: Option<&'static [u8]>,
        asked: RefCell<Vec<String>>,
    }

    impl Fake {
        fn new(kinds: &[&str], bytes: Option<&'static [u8]>) -> Self {
            Self {
                kinds: kinds.iter().map(|kind| (*kind).to_owned()).collect(),
                bytes,
                asked: RefCell::default(),
            }
        }
    }

    impl Held for Fake {
        fn kinds(&self) -> Vec<String> {
            self.kinds.clone()
        }

        fn write(&self, kind: &str, to: &Path) -> io::Result<()> {
            self.asked.borrow_mut().push(kind.to_owned());
            let bytes = self
                .bytes
                .ok_or_else(|| io::Error::new(ErrorKind::NotFound, "gone"))?;
            fs::write(to, bytes)
        }
    }

    #[test]
    fn copies_each_file_out_of_reach_from_the_bytes_its_item_holds() {
        let copies = Folder::new("pasted-copies");
        let readable = Folder::new("pasted-readable");
        let mine = readable.0.join("IMG_1071.jpeg");
        fs::write(&mine, JPEG).unwrap();
        let paths = vec![
            phone("IMG_1113.png"),
            phone("IMG_1114.HEIC"),
            mine.clone(),
            phone("notes.pdf"),
            phone("IMG_1115.tiff"),
        ];
        let items = HashMap::from([
            (
                phone("IMG_1113.png"),
                Fake::new(&["public.file-url", "public.png"], Some(PIXEL)),
            ),
            // A phone may send a HEIC photo as JPEG, and the copy's name
            // then says so.
            (
                phone("IMG_1114.HEIC"),
                Fake::new(&["public.file-url", "public.jpeg"], Some(JPEG)),
            ),
            (
                mine.clone(),
                Fake::new(&["public.file-url", "public.jpeg"], Some(JPEG)),
            ),
            (
                phone("notes.pdf"),
                Fake::new(&["public.file-url", "com.adobe.pdf"], Some(b"%PDF-1.7")),
            ),
            // Only an icon, as Finder hands over, which is no copy of the file.
            (
                phone("IMG_1115.tiff"),
                Fake::new(&["public.file-url", "public.tiff"], Some(PIXEL)),
            ),
        ]);

        let pasted = within_reach(paths, &items, &copies.0);

        assert_eq!(pasted.len(), 5);
        let copied = |at: usize, name: &str, bytes: &[u8]| {
            let path = &pasted[at];
            assert!(
                path.starts_with(&copies.0),
                "{} isn't a copy",
                path.display()
            );
            assert_eq!(path.file_name().unwrap(), name);
            assert_eq!(fs::read(path).unwrap(), bytes);
        };
        copied(0, "IMG_1113.png", PIXEL);
        copied(1, "IMG_1114.jpg", JPEG);
        // A file the app can open goes by its path, and nothing reads its
        // bytes from the clipboard.
        assert_eq!(pasted[2], mine);
        assert!(items[&mine].asked.borrow().is_empty());
        copied(3, "notes.pdf", b"%PDF-1.7");
        assert_eq!(pasted[4], phone("IMG_1115.tiff"));
        assert!(items[&phone("IMG_1115.tiff")].asked.borrow().is_empty());
        // Each copy has a folder of its own.
        assert_ne!(pasted[0].parent(), pasted[1].parent());
    }

    /// Universal Clipboard gives several photos as files alone.
    #[test]
    fn copies_a_file_in_a_group_container_whose_item_holds_only_its_path() {
        let copies = Folder::new("pasted-file-copies");
        let home = Folder::new("pasted-file-home");
        let items = home
            .0
            .join("Library/Group Containers/group.example/shared-pasteboard/items");
        let paths = ["1F2E/IMG_1117.png", "3A4B/IMG_1118.png"].map(|name| items.join(name));
        for path in &paths {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, PIXEL).unwrap();
        }
        // The second has no item at all.
        let items = HashMap::from([(
            paths[0].clone(),
            Fake::new(
                &["public.file-url", "com.apple.is-remote-clipboard"],
                Some(JPEG),
            ),
        )]);

        let pasted = within_reach(paths.to_vec(), &items, &copies.0);

        assert_eq!(pasted.len(), 2);
        for (copy, path) in pasted.iter().zip(&paths) {
            assert!(
                copy.starts_with(&copies.0),
                "{} isn't a copy",
                copy.display()
            );
            assert_eq!(copy.file_name(), path.file_name());
            assert_eq!(fs::read(copy).unwrap(), PIXEL);
        }
        assert!(items[&paths[0]].asked.borrow().is_empty());
    }

    #[test]
    fn a_file_out_of_reach_without_bytes_keeps_its_path_and_leaves_nothing_behind() {
        let copies = Folder::new("pasted-gone");
        let paths = vec![
            phone("IMG_1116.png"),
            phone("IMG_1117.png"),
            phone("other.png"),
        ];
        let items = HashMap::from([
            // The clipboard changed after the paste asked for it.
            (phone("IMG_1116.png"), Fake::new(&["public.png"], None)),
            (
                phone("IMG_1117.png"),
                Fake::new(&["public.file-url"], Some(PIXEL)),
            ),
        ]);

        let pasted = within_reach(paths.clone(), &items, &copies.0);

        assert_eq!(pasted, paths);
        assert_eq!(
            *items[&phone("IMG_1116.png")].asked.borrow(),
            ["public.png"]
        );
        assert_eq!(fs::read_dir(&copies.0).unwrap().count(), 0);
    }

    #[test]
    fn copies_made_over_a_day_ago_are_deleted() {
        let copies = Folder::new("pasted-prune");
        let old = copies.0.join("1-0");
        let new = copies.0.join("2-0");
        for folder in [&old, &new] {
            fs::create_dir(folder).unwrap();
            fs::write(folder.join("IMG_1.png"), PIXEL).unwrap();
        }
        let then = SystemTime::now() - KEEP_COPIES - Duration::from_secs(60);
        File::open(&old).unwrap().set_modified(then).unwrap();

        prune(&copies.0);

        assert!(!old.exists());
        assert!(new.join("IMG_1.png").exists());
    }

    #[test]
    fn names_a_file_type_from_its_extension() {
        assert_eq!(own_kind("png").as_deref(), Some("public.png"));
        assert_eq!(own_kind("heic").as_deref(), Some("public.heic"));
        assert_eq!(own_kind("pdf").as_deref(), Some("com.adobe.pdf"));
        assert_eq!(own_kind(""), None);
        assert_eq!(fitted_name("IMG_1070.HEIC", "public.jpeg"), "IMG_1070.jpg");
        assert_eq!(fitted_name("IMG_1070.JPEG", "public.jpeg"), "IMG_1070.JPEG");
        assert_eq!(fitted_name("IMG_1070", "public.png"), "IMG_1070.png");
    }

    #[test]
    #[ignore = "talks to the macOS pasteboard server"]
    fn reads_file_urls() {
        let scratch = Scratch::new();
        let url = NSURL::from_file_path("/tmp/a b.txt").unwrap();
        scratch.0.clearContents();
        // SAFETY: An AppKit type constant.
        let file_url = unsafe { NSPasteboardTypeFileURL };
        assert!(scratch
            .0
            .setString_forType(&url.absoluteString().unwrap(), file_url));
        assert_eq!(file_paths(&scratch.0), [PathBuf::from("/tmp/a b.txt")]);
    }

    #[test]
    #[ignore = "talks to the macOS pasteboard server"]
    fn reads_png_and_jpeg_as_they_are_and_turns_tiff_into_png() {
        let scratch = Scratch::new();
        // SAFETY: AppKit type constants.
        let (png, tiff) = unsafe { (NSPasteboardTypePNG, NSPasteboardTypeTIFF) };

        scratch.0.clearContents();
        assert!(scratch
            .0
            .setData_forType(Some(&NSData::with_bytes(PIXEL)), png));
        assert_eq!(image(&scratch.0).as_deref(), Some(PIXEL));

        scratch.0.clearContents();
        assert!(scratch.0.setData_forType(
            Some(&NSData::with_bytes(JPEG)),
            &NSString::from_str("public.jpeg")
        ));
        assert_eq!(image(&scratch.0).as_deref(), Some(JPEG));

        let bitmap = NSBitmapImageRep::imageRepWithData(&NSData::with_bytes(PIXEL)).unwrap();
        let tiff_data = bitmap.TIFFRepresentation().unwrap();
        scratch.0.clearContents();
        assert!(scratch.0.setData_forType(Some(&tiff_data), tiff));
        let converted = image(&scratch.0).expect("the TIFF converts");
        assert!(converted.starts_with(b"\x89PNG"));

        scratch.0.clearContents();
        assert!(scratch
            .0
            .setString_forType(&NSString::from_str("words"), unsafe {
                objc2_app_kit::NSPasteboardTypeString
            }));
        assert_eq!(image(&scratch.0), None);
        assert!(file_paths(&scratch.0).is_empty());
    }

    #[test]
    #[ignore = "talks to the macOS pasteboard server"]
    fn copies_photos_copied_on_a_phone_from_each_pasteboard_item() {
        let scratch = Scratch::new();
        let copies = Folder::new("pasteboard-copies");
        // SAFETY: An AppKit type constant.
        let file_url = unsafe { NSPasteboardTypeFileURL };
        let item = |path: &Path, kind: &str, bytes: &[u8]| {
            let item = NSPasteboardItem::new();
            let url = NSURL::from_file_path(path).unwrap();
            assert!(item.setString_forType(&url.absoluteString().unwrap(), file_url));
            assert!(item.setData_forType(&NSData::with_bytes(bytes), &NSString::from_str(kind)));
            ProtocolObject::<dyn NSPasteboardWriting>::from_retained(item)
        };
        let first = phone("IMG_1113.png");
        let second = phone("IMG_1114.HEIC");
        scratch.0.clearContents();
        assert!(scratch.0.writeObjects(&NSArray::from_retained_slice(&[
            item(&first, "public.png", PIXEL),
            item(&second, "public.jpeg", JPEG),
        ])));

        let pasted = within_reach(file_paths(&scratch.0), &file_items(&scratch.0), &copies.0);

        assert_eq!(pasted.len(), 2);
        assert_eq!(pasted[0].file_name().unwrap(), "IMG_1113.png");
        assert_eq!(fs::read(&pasted[0]).unwrap(), PIXEL);
        assert_eq!(pasted[1].file_name().unwrap(), "IMG_1114.jpg");
        assert_eq!(fs::read(&pasted[1]).unwrap(), JPEG);
    }

    #[test]
    fn tells_a_group_container_and_a_file_it_may_not_open() {
        assert!(in_group_container(&phone("IMG_1070.jpeg")));
        assert!(!in_group_container(Path::new(
            "/Users/someone/Group Containers/a.jpeg"
        )));

        let dir = Folder::new("reach");
        let open = dir.0.join("open.png");
        fs::write(&open, PIXEL).unwrap();
        assert!(!refused(&open));
        assert!(!refused(&dir.0.join("gone.png")));

        let locked = dir.0.join("locked.png");
        fs::write(&locked, PIXEL).unwrap();
        fs::set_permissions(&locked, std::os::unix::fs::PermissionsExt::from_mode(0o000)).unwrap();
        // Root opens anything, so the check only means something for you.
        let denied = File::open(&locked).is_err();
        assert_eq!(refused(&locked), denied);
    }
}
