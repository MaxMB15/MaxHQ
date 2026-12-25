// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Pictures the system decodes where Rust decoders fall short. Pure-Rust
//! HEIC decoders are thin, so a Mac and an iPhone read HEIC and HEIF through
//! ImageIO, and elsewhere the calls return an error of kind
//! [`std::io::ErrorKind::Unsupported`]. Telling HEIC by its bytes works
//! everywhere.

use std::io;

#[cfg(any(target_os = "ios", target_os = "macos"))]
mod apple;
#[cfg(any(target_os = "ios", target_os = "macos"))]
use apple as imp;
#[cfg(not(any(target_os = "ios", target_os = "macos")))]
mod other;
#[cfg(not(any(target_os = "ios", target_os = "macos")))]
use other as imp;

/// A HEIF container's picture format.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heif {
    /// HEVC-coded, as a phone camera saves.
    Heic,
    /// Any other coding.
    Heif,
}

/// HEIC or HEIF, from the brands in the file's first box, or none for
/// anything else. AVIF shares the container and is neither.
#[must_use]
pub fn heif(bytes: &[u8]) -> Option<Heif> {
    const HEIC: [&[u8; 4]; 8] = [
        b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs",
    ];
    if bytes.get(4..8)? != b"ftyp" {
        return None;
    }
    let size = usize::try_from(u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?)).ok()?;
    let major: &[u8; 4] = bytes.get(8..12)?.try_into().ok()?;
    if HEIC.contains(&major) {
        return Some(Heif::Heic);
    }
    if major != b"mif1" && major != b"msf1" {
        return None;
    }
    let compatible = bytes.get(16..size.min(bytes.len()).max(16))?;
    let (brands, _) = compatible.as_chunks::<4>();
    if brands.iter().any(|brand| HEIC.contains(&brand)) {
        Some(Heif::Heic)
    } else if brands
        .iter()
        .any(|brand| brand == b"avif" || brand == b"avis")
    {
        None
    } else {
        Some(Heif::Heif)
    }
}

/// What the system saves a picture as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Saved {
    /// A PNG, which keeps every pixel.
    Png,
    /// A JPEG at this quality, out of 100.
    Jpeg(u8),
}

/// The picture in `bytes`, turned the way the camera held it and within
/// `long_edge` when there is one, saved as `saved`, with the long edge it
/// had. Nothing the camera noted, such as where it was, goes with it.
///
/// # Errors
///
/// When the system can't read, decode or save it, or of kind
/// [`io::ErrorKind::Unsupported`] off a Mac and an iPhone.
pub fn convert(bytes: &[u8], long_edge: Option<u32>, saved: Saved) -> io::Result<(Vec<u8>, u32)> {
    imp::convert(bytes, long_edge, saved)
}

/// The picture in `bytes` saved as `kind`, a type such as `public.heic`,
/// as it is. Tests make their HEIC photos with it.
///
/// # Errors
///
/// When the system can't read it or write that type, or of kind
/// [`io::ErrorKind::Unsupported`] off a Mac and an iPhone.
pub fn save_as(bytes: &[u8], kind: &str) -> io::Result<Vec<u8>> {
    imp::save_as(bytes, kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The first box of an ISO media file with these brands.
    fn ftyp(major: &[u8; 4], compatible: &[&[u8; 4]]) -> Vec<u8> {
        let size = 16 + 4 * compatible.len();
        let mut bytes = u32::try_from(size).unwrap().to_be_bytes().to_vec();
        bytes.extend(b"ftyp");
        bytes.extend(major);
        bytes.extend([0, 0, 0, 0]);
        for brand in compatible {
            bytes.extend(*brand);
        }
        bytes.extend([0; 32]);
        bytes
    }

    #[test]
    fn tells_heic_and_heif_by_their_brands() {
        assert_eq!(heif(&ftyp(b"heic", &[b"mif1", b"heic"])), Some(Heif::Heic));
        assert_eq!(heif(&ftyp(b"mif1", &[b"mif1", b"heic"])), Some(Heif::Heic));
        assert_eq!(heif(&ftyp(b"mif1", &[b"mif1"])), Some(Heif::Heif));
        assert_eq!(heif(&ftyp(b"mif1", &[b"mif1", b"avif"])), None);
        assert_eq!(heif(&ftyp(b"isom", &[b"mp41"])), None);
        assert_eq!(heif(b"just some words"), None);
        assert_eq!(heif(b""), None);
    }

    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    #[test]
    fn only_a_mac_and_an_iphone_convert() {
        let error = convert(&ftyp(b"heic", &[b"heic"]), None, Saved::Png).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Unsupported);
    }
}
