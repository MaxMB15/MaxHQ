// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Files and images on the clipboard, read straight from `NSPasteboard`.
//! The webview's paste event names copied files without their paths, and
//! Tauri's clipboard plugin hands over images as raw pixels.

// Reading objects of a class and encoding a bitmap take untyped arguments.
#![allow(unsafe_code)]

use std::fs::File;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2::ClassType;
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSPasteboard, NSPasteboardTypeTIFF,
    NSPasteboardURLReadingFileURLsOnlyKey,
};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSURL};

/// The picture types a pasteboard holds as they are, each with the
/// extensions of a file of that type.
const PICTURES: [(&str, &[&str]); 6] = [
    ("public.jpeg", &["jpg", "jpeg"]),
    ("public.heic", &["heic"]),
    ("public.png", &["png"]),
    ("public.heif", &["heif", "hif"]),
    ("com.compuserve.gif", &["gif"]),
    ("org.webmproject.webp", &["webp"]),
];

/// The files on the general clipboard.
pub fn clipboard_files() -> Vec<PathBuf> {
    autoreleasepool(|_| file_paths(&NSPasteboard::generalPasteboard()))
}

/// The image on the general clipboard, in its own format where that's PNG,
/// JPEG or HEIC. A clipboard holding files has none, since Finder puts
/// their icons there too, with one exception: Universal Clipboard hands
/// over a photo copied on a phone as one file only the system may read, so
/// its bytes come from the clipboard instead.
pub fn clipboard_image() -> Option<Vec<u8>> {
    autoreleasepool(|_| {
        let pasteboard = NSPasteboard::generalPasteboard();
        match file_paths(&pasteboard).as_slice() {
            [] => image(&pasteboard),
            [path] => picture_of(&pasteboard, path),
            _ => None,
        }
    })
}

/// The file paths on a pasteboard.
fn file_paths(pasteboard: &NSPasteboard) -> Vec<PathBuf> {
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
        .filter_map(|url| url.to_file_path())
        .collect()
}

/// A copied picture file's bytes from the pasteboard when the file is out
/// of reach: its own type first, then JPEG, HEIC or PNG, since a phone may
/// send a photo in another format than its name says. Never TIFF, which is
/// how Finder hands over a file's icon.
fn picture_of(pasteboard: &NSPasteboard, path: &Path) -> Option<Vec<u8>> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    let own = PICTURES
        .iter()
        .find(|(_, extensions)| extensions.contains(&extension.as_str()))?
        .0;
    let kind = held(
        pasteboard,
        &[own, "public.jpeg", "public.heic", "public.png"],
    )?;
    if !out_of_reach(path) {
        return None;
    }
    Some(pasteboard.dataForType(&NSString::from_str(kind))?.to_vec())
}

/// Whether a copied file is one the app, and so maxd, can't open. A file
/// in a group container belongs to another app, as Universal Clipboard's
/// do, and opening it could ask you for access, so it counts without
/// trying.
fn out_of_reach(path: &Path) -> bool {
    let names: Vec<_> = path.components().map(|part| part.as_os_str()).collect();
    names
        .windows(2)
        .any(|pair| pair[0] == "Library" && pair[1] == "Group Containers")
        || matches!(File::open(path), Err(err) if err.kind() == ErrorKind::PermissionDenied)
}

/// The first of `kinds` the pasteboard holds, without fetching its bytes,
/// which a phone sends only when asked.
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
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2_app_kit::{NSPasteboardTypeFileURL, NSPasteboardTypePNG};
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

    /// A tiny PNG, one red pixel.
    const PIXEL: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8,
        0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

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

        let jpeg: &[u8] = b"\xff\xd8\xff\xe0 a photo";
        scratch.0.clearContents();
        assert!(scratch.0.setData_forType(
            Some(&NSData::with_bytes(jpeg)),
            &NSString::from_str("public.jpeg")
        ));
        assert_eq!(image(&scratch.0).as_deref(), Some(jpeg));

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
    fn hands_over_a_phone_photo_only_the_system_may_read() {
        let scratch = Scratch::new();
        let jpeg: &[u8] = b"\xff\xd8\xff\xe0 a photo";
        let copy = |path: &str| {
            let url = NSURL::from_file_path(path).unwrap();
            scratch.0.clearContents();
            // SAFETY: An AppKit type constant.
            let file_url = unsafe { NSPasteboardTypeFileURL };
            assert!(scratch
                .0
                .setString_forType(&url.absoluteString().unwrap(), file_url));
            assert!(scratch.0.setData_forType(
                Some(&NSData::with_bytes(jpeg)),
                &NSString::from_str("public.jpeg")
            ));
        };

        let phone = "/Users/someone/Library/Group Containers/group.example/items/IMG_1070.jpeg";
        copy(phone);
        assert_eq!(
            picture_of(&scratch.0, Path::new(phone)).as_deref(),
            Some(jpeg)
        );
        // A phone may send a HEIC photo as JPEG.
        let heic = phone.replace(".jpeg", ".HEIC");
        copy(&heic);
        assert_eq!(
            picture_of(&scratch.0, Path::new(&heic)).as_deref(),
            Some(jpeg)
        );

        // A file the app can read goes by its path, and so does one that
        // isn't a picture.
        let dir = std::env::temp_dir().join(format!("maxhq-pasteboard-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let readable = dir.join("IMG_1071.jpeg");
        std::fs::write(&readable, jpeg).unwrap();
        copy(readable.to_str().unwrap());
        assert_eq!(picture_of(&scratch.0, &readable), None);
        let notes = phone.replace("IMG_1070.jpeg", "notes.txt");
        copy(&notes);
        assert_eq!(picture_of(&scratch.0, Path::new(&notes)), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_in_a_group_container_or_one_it_may_not_open_is_out_of_reach() {
        assert!(out_of_reach(Path::new(
            "/Users/someone/Library/Group Containers/group.example/shared/IMG_1070.jpeg"
        )));
        assert!(!out_of_reach(Path::new(
            "/Users/someone/Group Containers/a.jpeg"
        )));

        let dir = std::env::temp_dir().join(format!("maxhq-reach-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let open = dir.join("open.png");
        std::fs::write(&open, PIXEL).unwrap();
        assert!(!out_of_reach(&open));
        assert!(!out_of_reach(&dir.join("gone.png")));

        let locked = dir.join("locked.png");
        std::fs::write(&locked, PIXEL).unwrap();
        std::fs::set_permissions(&locked, std::os::unix::fs::PermissionsExt::from_mode(0o000))
            .unwrap();
        // Root opens anything, so the check only means something for you.
        let denied = File::open(&locked).is_err();
        assert_eq!(out_of_reach(&locked), denied);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
