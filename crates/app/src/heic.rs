// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! HEIC photos turned into JPEGs before they upload to a device whose `maxd`
//! can't read them. Only a Mac and an iPhone decode HEIC, through ImageIO, so
//! a Linux or Windows `maxd` would hand its agents a picture none of them
//! reads. The JPEG keeps the way the camera held the photo and drops what the
//! camera noted, such as where it was. A switch in the Mac app's settings
//! turns it off, and then the photo goes as it is. The iPhone has no switch:
//! its photo library gives each photo as it's kept, HEIC for most, and all of
//! them go as JPEGs, to a Mac too.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use maxhq_os::picture::{self, Saved};
use maxhq_protocol::message::UploadTarget;

use crate::registry::{Registry, RegistryError};

/// The setting the switch is saved under.
const SETTING: &str = "heic_to_jpeg";

/// The JPEG quality, out of 100: high enough that an agent sees what the
/// photo shows.
const QUALITY: u8 = 90;

/// What a converted photo uploads as.
pub const JPEG_MIME: &str = "image/jpeg";

/// How much of a file tells whether it's HEIF: its first box.
const HEAD: u64 = 64;

/// Whether the switch is on. It is until you turn it off.
pub fn enabled(registry: &Registry) -> bool {
    match registry.setting(SETTING) {
        Ok(saved) => saved.unwrap_or(true),
        Err(error) => {
            tracing::warn!(%error, "couldn't read the HEIC setting");
            true
        }
    }
}

/// Turns the switch on or off, for good.
pub fn set_enabled(registry: &Registry, on: bool) -> Result<(), RegistryError> {
    registry.set_setting(SETTING, &on)
}

/// Whether HEIC photos going to `target` on a device that runs `os` go as
/// JPEGs: always from an iPhone, and from a Mac only with the switch on, to a
/// device known not to be a Mac. Only into a staging folder: a skill keeps
/// its files as they are.
pub fn wanted(on: bool, os: Option<&str>, target: &UploadTarget) -> bool {
    let from_here = if cfg!(target_os = "ios") {
        true
    } else {
        cfg!(target_os = "macos") && on && os.is_some_and(|os| os != "macos")
    };
    from_here && !matches!(target, UploadTarget::SkillStore { .. })
}

/// The HEIC or HEIF photo in `bytes` as a JPEG, with `name` ending in
/// `.jpg`. None for anything else, or when the system can't convert it,
/// and then the photo goes as it is.
pub fn as_jpeg(name: &str, bytes: &[u8]) -> Option<(String, Vec<u8>)> {
    picture::heif(bytes)?;
    match picture::convert(bytes, None, Saved::Jpeg(QUALITY)) {
        Ok((jpeg, _)) => Some((jpeg_name(name), jpeg)),
        Err(error) => {
            tracing::warn!(%error, "couldn't turn a HEIC photo into a JPEG");
            None
        }
    }
}

/// The file at `path` as [`as_jpeg`] gives it. Only a HEIF file is read
/// whole, so a big file of another kind costs one small read.
pub fn file_as_jpeg(path: &Path) -> Option<(String, Vec<u8>)> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    let mut file = File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut head = Vec::new();
    (&mut file).take(HEAD).read_to_end(&mut head).ok()?;
    picture::heif(&head)?;
    let mut bytes = head;
    file.read_to_end(&mut bytes).ok()?;
    as_jpeg(&name, &bytes)
}

/// `name` ending in `.jpg` in place of its own extension.
fn jpeg_name(name: &str) -> String {
    let stem = Path::new(name).file_stem().map_or_else(
        || name.to_owned(),
        |stem| stem.to_string_lossy().into_owned(),
    );
    format!("{stem}.jpg")
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use maxhq_protocol::skills::TreeHash;
    use std::path::PathBuf;

    /// A folder under the system's temp folder, removed when dropped.
    pub(crate) struct Scratch(pub PathBuf);

    impl Scratch {
        pub(crate) fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("maxhq-heic-{}", uuid::Uuid::now_v7()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_switch_is_on_until_turned_off() {
        let registry = Registry::in_memory().unwrap();
        assert!(enabled(&registry));
        set_enabled(&registry, false).unwrap();
        assert!(!enabled(&registry));
        set_enabled(&registry, true).unwrap();
        assert!(enabled(&registry));
    }

    #[test]
    fn only_a_mac_converts_and_only_for_another_system() {
        let staging = UploadTarget::Device;
        let skill = UploadTarget::SkillStore {
            tree: TreeHash("t".into()),
        };
        let mac = cfg!(target_os = "macos");
        assert_eq!(wanted(true, Some("linux"), &staging), mac);
        assert_eq!(wanted(true, Some("windows"), &staging), mac);
        assert!(!wanted(true, Some("macos"), &staging));
        assert!(!wanted(true, None, &staging));
        assert!(!wanted(false, Some("linux"), &staging));
        assert!(!wanted(true, Some("linux"), &skill));
    }

    #[test]
    fn a_converted_photo_is_named_a_jpeg() {
        assert_eq!(jpeg_name("IMG_0001.HEIC"), "IMG_0001.jpg");
        assert_eq!(jpeg_name("photo.heif"), "photo.jpg");
        assert_eq!(jpeg_name("photo"), "photo.jpg");
        assert_eq!(jpeg_name("my.trip.heic"), "my.trip.jpg");
    }

    #[test]
    fn anything_but_heif_stays_as_it_is() {
        assert_eq!(as_jpeg("notes.txt", b"just some words"), None);
        let dir = Scratch::new();
        let path = dir.0.join("notes.txt");
        std::fs::write(&path, b"just some words").unwrap();
        assert_eq!(file_as_jpeg(&path), None);
        assert_eq!(file_as_jpeg(&dir.0), None);
        assert_eq!(file_as_jpeg(&dir.0.join("gone.heic")), None);
    }

    /// A HEIC photo of `width` by `height`, written through ImageIO, or
    /// none when this Mac can't write HEIC.
    #[cfg(target_os = "macos")]
    pub(crate) fn heic_photo(width: u32, height: u32) -> Option<Vec<u8>> {
        let pixels = image::RgbImage::from_fn(width, height, |x, y| {
            image::Rgb([(x % 256) as u8, (y % 256) as u8, 128])
        });
        let mut png = std::io::Cursor::new(Vec::new());
        pixels.write_to(&mut png, image::ImageFormat::Png).unwrap();
        picture::save_as(&png.into_inner(), "public.heic").ok()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_heic_photo_becomes_a_jpeg_of_the_same_size() {
        let Some(heic) = heic_photo(320, 200) else {
            eprintln!("skipped: this Mac can't write HEIC");
            return;
        };
        let dir = Scratch::new();
        let path = dir.0.join("IMG_0001.HEIC");
        std::fs::write(&path, &heic).unwrap();
        let (name, jpeg) = file_as_jpeg(&path).expect("converted");
        assert_eq!(name, "IMG_0001.jpg");
        assert!(jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
        let shape = image::load_from_memory(&jpeg).unwrap();
        assert_eq!((shape.width(), shape.height()), (320, 200));
        assert!(!jpeg.windows(6).any(|window| window == b"Exif\0\0"));
    }
}
