// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Thumbnails on Linux. File managers keep the thumbnails they draw in the
//! cache freedesktop.org describes, so a file they've shown costs nothing
//! here. Otherwise a picture is scaled down from the file itself, and any
//! other file gets none. MaxHQ only reads the cache and never writes to it.

#![cfg_attr(
    not(target_os = "linux"),
    allow(
        dead_code,
        reason = "only Linux reads this cache; the tests run on any Unix"
    )
)]

use std::ffi::OsString;
use std::fmt::Write as _;
use std::io::Cursor;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};

use super::{encode, fit};

/// The cache's folders, by the longest side of the thumbnails in them.
const SIZES: [(&str, usize); 4] = [
    ("normal", 128),
    ("large", 256),
    ("x-large", 512),
    ("xx-large", 1024),
];

/// The most memory decoding a picture may take. A photo from a phone needs
/// a tenth of it.
const MAX_ALLOC: u64 = 256 * 1024 * 1024;

/// The file's address the way GLib writes it, which is what the cache is
/// keyed on: `file://` and the path, with any byte outside a small safe set
/// escaped as `%XX`.
pub fn uri(path: &Path) -> String {
    let mut uri = String::from("file://");
    for &byte in path.as_os_str().as_bytes() {
        if byte.is_ascii_alphanumeric() || b"!$&'()*+,-./:=@_~".contains(&byte) {
            uri.push(char::from(byte));
        } else {
            let _ = write!(uri, "%{byte:02X}");
        }
    }
    uri
}

/// The name of a file's thumbnail in the cache: the MD5 of its address.
pub fn file_name(uri: &str) -> String {
    format!("{:x}.png", md5::compute(uri))
}

/// The cache's folder: `thumbnails` in `XDG_CACHE_HOME`, or in `~/.cache`
/// when that's unset or relative.
pub fn cache(var: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let base = var("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|base| base.is_absolute())
        .or_else(|| {
            var("HOME")
                .filter(|home| !home.is_empty())
                .map(|home| PathBuf::from(home).join(".cache"))
        })?;
    Some(base.join("thumbnails"))
}

/// The cache folders to look in for a thumbnail `largest` pixels across:
/// first those with thumbnails that big, smallest first, then those with
/// smaller ones, largest first. A picture is better scaled from the file
/// than taken from the second list.
fn folders(largest: usize) -> (Vec<&'static str>, Vec<&'static str>) {
    let big = SIZES
        .iter()
        .filter(|(_, size)| *size >= largest)
        .map(|(name, _)| *name)
        .collect();
    let small = SIZES
        .iter()
        .rev()
        .filter(|(_, size)| *size < largest)
        .map(|(name, _)| *name)
        .collect();
    (big, small)
}

/// A text the thumbnail carries under `keyword`, compressed or not.
fn text(info: &png::Info<'_>, keyword: &str) -> Option<String> {
    let plain = info
        .uncompressed_latin1_text
        .iter()
        .find(|chunk| chunk.keyword == keyword)
        .map(|chunk| chunk.text.clone());
    plain
        .or_else(|| {
            info.compressed_latin1_text
                .iter()
                .find(|chunk| chunk.keyword == keyword)
                .and_then(|chunk| chunk.get_text().ok())
        })
        .or_else(|| {
            info.utf8_text
                .iter()
                .find(|chunk| chunk.keyword == keyword)
                .and_then(|chunk| chunk.get_text().ok())
        })
}

/// Whether a thumbnail was drawn from the file as it is now: it was last
/// changed at the second the thumbnail says, and the thumbnail, if it says,
/// is of the same address.
fn is_fresh(info: &png::Info<'_>, uri: &str, changed: u64) -> bool {
    let drawn_at = text(info, "Thumb::MTime").and_then(|drawn_at| drawn_at.trim().parse().ok());
    drawn_at == Some(changed) && text(info, "Thumb::URI").is_none_or(|from| from == uri)
}

/// The thumbnail in `file` when it's fresh, scaled down to `largest`
/// pixels across if it's bigger.
fn cached(file: &Path, uri: &str, changed: u64, largest: usize) -> Option<Vec<u8>> {
    let bytes = std::fs::read(file).ok()?;
    let (width, height) = {
        let reader = png::Decoder::new(Cursor::new(bytes.as_slice()))
            .read_info()
            .ok()?;
        let info = reader.info();
        if !is_fresh(info, uri, changed) {
            return None;
        }
        (info.width, info.height)
    };
    if fit::fit(width as usize, height as usize, largest).is_none() {
        return Some(bytes);
    }
    let image = image::load_from_memory_with_format(&bytes, ImageFormat::Png).ok()?;
    shrink(image, largest)
}

/// A picture file scaled down to `largest` pixels across, turned the way
/// its camera says, or none when it isn't a picture this build can read.
fn picture(path: &Path, largest: usize) -> Option<Vec<u8>> {
    let mut reader = ImageReader::open(path).ok()?.with_guessed_format().ok()?;
    reader.format()?;
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_ALLOC);
    reader.limits(limits);
    let decoded = reader.into_decoder().and_then(|mut decoder| {
        let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
        let mut image = DynamicImage::from_decoder(decoder)?;
        image.apply_orientation(orientation);
        Ok(image)
    });
    match decoded {
        Ok(image) => shrink(image, largest),
        Err(error) => {
            tracing::debug!(%error, "couldn't read a picture for its thumbnail");
            None
        }
    }
}

/// `image` as PNG bytes, scaled down to `largest` pixels across if it's
/// bigger.
fn shrink(image: DynamicImage, largest: usize) -> Option<Vec<u8>> {
    let image = match fit::fit(image.width() as usize, image.height() as usize, largest) {
        Some((width, height)) => {
            image.thumbnail_exact(u32::try_from(width).ok()?, u32::try_from(height).ok()?)
        }
        None => image,
    };
    let pixels = image.into_rgba8();
    encode::png(pixels.width(), pixels.height(), pixels.as_raw())
}

/// A thumbnail of the file at `path`, at most `largest` pixels across, as
/// PNG bytes.
pub fn thumbnail(path: &Path, largest: usize) -> Option<Vec<u8>> {
    thumbnail_in(
        cache(|name| std::env::var_os(name)).as_deref(),
        path,
        largest,
    )
}

/// [`thumbnail`] with the cache in `cache`.
fn thumbnail_in(cache: Option<&Path>, path: &Path, largest: usize) -> Option<Vec<u8>> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || largest == 0 {
        return None;
    }
    let changed = metadata
        .modified()
        .ok()
        .and_then(|changed| changed.duration_since(UNIX_EPOCH).ok())
        .map(|changed| changed.as_secs());
    // The cache is keyed on absolute paths and needs the time to know
    // whether a thumbnail is fresh.
    let lookup = cache
        .zip(changed)
        .filter(|_| path.is_absolute())
        .map(|(cache, changed)| {
            let uri = uri(path);
            let name = file_name(&uri);
            (cache, changed, uri, name)
        });
    let look = |folders: &[&str]| {
        let (cache, changed, uri, name) = lookup.as_ref()?;
        folders
            .iter()
            .find_map(|folder| cached(&cache.join(folder).join(name), uri, *changed, largest))
    };
    let (big, small) = folders(largest);
    look(&big)
        .or_else(|| picture(path, largest))
        .or_else(|| look(&small))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    #[test]
    fn addresses_escape_like_glib() {
        assert_eq!(
            uri(Path::new("/home/someone/My Files/naïve#1 (copy).png")),
            "file:///home/someone/My%20Files/na%C3%AFve%231%20(copy).png"
        );
        assert_eq!(
            uri(Path::new("/tmp/a+b,c=d@e~f;g?h%i[j]")),
            "file:///tmp/a+b,c=d@e~f%3Bg%3Fh%25i%5Bj%5D"
        );
    }

    #[test]
    fn the_cache_names_a_thumbnail_by_the_md5_of_its_address() {
        // The example in the freedesktop.org thumbnail specification.
        assert_eq!(
            file_name("file:///home/jens/photos/me.png"),
            "c6ee772d9e49320e97ec29a7eb5b1697.png"
        );
    }

    fn cache_with(vars: &[(&str, &str)]) -> Option<PathBuf> {
        let vars: HashMap<&str, &str> = vars.iter().copied().collect();
        cache(|name| vars.get(name).map(OsString::from))
    }

    #[test]
    fn the_cache_lives_in_the_cache_home() {
        assert_eq!(
            cache_with(&[
                ("XDG_CACHE_HOME", "/var/cache/someone"),
                ("HOME", "/home/someone")
            ]),
            Some(PathBuf::from("/var/cache/someone/thumbnails"))
        );
        assert_eq!(
            cache_with(&[("XDG_CACHE_HOME", "relative"), ("HOME", "/home/someone")]),
            Some(PathBuf::from("/home/someone/.cache/thumbnails"))
        );
        assert_eq!(cache_with(&[("HOME", "")]), None);
        assert_eq!(cache_with(&[]), None);
    }

    #[test]
    fn big_enough_folders_come_first() {
        assert_eq!(
            folders(96),
            (vec!["normal", "large", "x-large", "xx-large"], vec![])
        );
        assert_eq!(
            folders(300),
            (vec!["x-large", "xx-large"], vec!["large", "normal"])
        );
        assert_eq!(
            folders(2000),
            (vec![], vec!["xx-large", "x-large", "large", "normal"])
        );
    }

    /// A folder of its own under the temporary folder, removed on drop.
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir()
                .join(format!("maxhq-thumbnails-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A gray PNG `width` by `height` pixels with the texts given, the
    /// last one compressed.
    fn png_with(width: u32, height: u32, texts: &[(&str, String)]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        for (index, (keyword, text)) in texts.iter().enumerate() {
            if index + 1 == texts.len() {
                encoder
                    .add_ztxt_chunk((*keyword).to_owned(), text.clone())
                    .unwrap();
            } else {
                encoder
                    .add_text_chunk((*keyword).to_owned(), text.clone())
                    .unwrap();
            }
        }
        let mut writer = encoder.write_header().unwrap();
        let pixels = vec![128; width as usize * height as usize * 4];
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        bytes
    }

    fn size_of(bytes: &[u8]) -> (u32, u32) {
        let reader = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
        (reader.info().width, reader.info().height)
    }

    fn changed(path: &Path) -> u64 {
        std::fs::metadata(path)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    #[test]
    fn a_fresh_cached_thumbnail_is_used_and_a_stale_one_is_not() {
        let folder = Folder::new("cache");
        let cache = folder.0.join("thumbnails");
        let file = folder.0.join("clip.mp4");
        std::fs::write(&file, b"not a picture").unwrap();
        let uri = uri(&file);
        let normal = cache.join("normal");
        std::fs::create_dir_all(&normal).unwrap();
        let thumbnail = normal.join(file_name(&uri));

        let fresh = png_with(
            128,
            72,
            &[
                ("Thumb::MTime", changed(&file).to_string()),
                ("Thumb::URI", uri.clone()),
            ],
        );
        std::fs::write(&thumbnail, &fresh).unwrap();
        // It fits, so it comes back as it is.
        assert_eq!(thumbnail_in(Some(&cache), &file, 128), Some(fresh));
        // Smaller, it's scaled down.
        let smaller = thumbnail_in(Some(&cache), &file, 64).unwrap();
        assert_eq!(size_of(&smaller), (64, 36));

        let stale = png_with(
            128,
            72,
            &[
                ("Thumb::URI", uri.clone()),
                ("Thumb::MTime", (changed(&file) + 1).to_string()),
            ],
        );
        std::fs::write(&thumbnail, stale).unwrap();
        assert_eq!(thumbnail_in(Some(&cache), &file, 128), None);

        let elsewhere = png_with(
            128,
            72,
            &[
                ("Thumb::MTime", changed(&file).to_string()),
                ("Thumb::URI", "file:///somewhere/else.mp4".to_owned()),
            ],
        );
        std::fs::write(&thumbnail, elsewhere).unwrap();
        assert_eq!(thumbnail_in(Some(&cache), &file, 128), None);
    }

    #[test]
    fn a_picture_without_a_cached_thumbnail_is_scaled_from_the_file() {
        let folder = Folder::new("picture");
        let file = folder.0.join("wide.png");
        std::fs::write(&file, png_with(300, 150, &[])).unwrap();
        let thumbnail = thumbnail_in(Some(&folder.0.join("thumbnails")), &file, 100).unwrap();
        assert_eq!(size_of(&thumbnail), (100, 50));
        // A small picture stays as it is.
        let thumbnail = thumbnail_in(None, &file, 400).unwrap();
        assert_eq!(size_of(&thumbnail), (300, 150));
    }

    #[test]
    fn a_smaller_cached_thumbnail_beats_nothing() {
        let folder = Folder::new("small");
        let cache = folder.0.join("thumbnails");
        let file = folder.0.join("report.pdf");
        std::fs::write(&file, b"%PDF-1.7").unwrap();
        let normal = cache.join("normal");
        std::fs::create_dir_all(&normal).unwrap();
        let small = png_with(
            128,
            128,
            &[
                ("Thumb::URI", uri(&file)),
                ("Thumb::MTime", changed(&file).to_string()),
            ],
        );
        std::fs::write(normal.join(file_name(&uri(&file))), &small).unwrap();
        assert_eq!(thumbnail_in(Some(&cache), &file, 512), Some(small));
    }

    #[test]
    fn folders_and_missing_files_have_none() {
        let folder = Folder::new("none");
        assert_eq!(thumbnail_in(None, &folder.0, 128), None);
        assert_eq!(thumbnail_in(None, &folder.0.join("gone.png"), 128), None);
        let text = folder.0.join("notes.txt");
        std::fs::write(&text, b"hello").unwrap();
        assert_eq!(thumbnail_in(None, &text, 128), None);
    }
}
