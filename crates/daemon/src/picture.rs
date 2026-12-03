// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Fits a picture to what agents take as `maxd` stages it, so one sent from
//! the Mac, the phone or anywhere else reaches every agent the same way.
//!
//! - Agents take PNG, JPEG, GIF and WebP. HEIC, HEIF, TIFF and BMP become a
//!   JPEG, or a PNG when parts of the picture can be seen through.
//! - Claude takes up to 8000 pixels a side, shrinks anything past about
//!   1568 itself, takes 2000 a side when a message holds many pictures, and
//!   5 MB a picture once encoded on some of its hosts. Codex shrinks past
//!   2048, and Cursor says nothing. So one target fits them all: a long
//!   edge of [`LONG_EDGE`] and [`BYTE_CAP`] bytes.
//! - A picture within both goes as it came, byte for byte. One past either
//!   shrinks, keeping its shape, and a JPEG is saved at lower qualities and
//!   smaller sizes until it's within the byte cap.
//! - A copy saved here keeps the color profile and none of the rest of the
//!   camera's notes, so a phone photo's location never reaches the model.
//!   Its rotation goes into the pixels first.
//! - Pure-Rust HEIC decoders are thin, so HEIC goes through the system's
//!   ImageIO on a Mac. A `maxd` elsewhere refuses it with a reason the
//!   attachment card shows, rather than hand the agent a file it can't
//!   read. The phone's picker sends JPEG in the first place.

use std::borrow::Cow;
use std::io::Cursor;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader, ImageResult};
use maxhq_protocol::timeline::PictureFit;
use thiserror::Error;

use crate::thumbnail;

/// The longest edge a picture goes to an agent at, in pixels. A larger one
/// shrinks to it, keeping its shape.
pub const LONG_EDGE: u32 = 2000;

/// The most bytes a picture goes to an agent as: 5 MB once base64 adds a
/// third.
pub const BYTE_CAP: usize = 3_750_000;

/// How large a picture's file can be and still be read to fit it.
pub const READ_CAP: u64 = 64 * 1024 * 1024;

/// How much memory a picture's pixels can take and still be decoded. A
/// 200-megapixel photo's take 600 MB.
pub const DECODE_CAP: u64 = 640 * 1024 * 1024;

/// The qualities a JPEG is tried at, out of 100, before it shrinks further.
const QUALITIES: [u8; 3] = [90, 80, 70];

/// The long edge a picture stops shrinking at to meet the byte cap, in
/// pixels.
const SMALLEST_EDGE: u32 = 400;

/// A picture format `maxd` knows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Png,
    Jpeg,
    Gif,
    WebP,
    Heic,
    Heif,
    Tiff,
    Bmp,
}

impl Format {
    /// The format of the picture in `bytes`, from how it starts, or none when
    /// it's no picture known here.
    pub fn detect(bytes: &[u8]) -> Option<Self> {
        if let Some(format) = heif_brand(bytes) {
            return Some(format);
        }
        Some(match image::guess_format(bytes).ok()? {
            ImageFormat::Png => Self::Png,
            ImageFormat::Jpeg => Self::Jpeg,
            ImageFormat::Gif => Self::Gif,
            ImageFormat::WebP => Self::WebP,
            ImageFormat::Tiff => Self::Tiff,
            ImageFormat::Bmp => Self::Bmp,
            _ => return None,
        })
    }

    /// The format's name, as the attachment card shows it.
    pub fn name(self) -> &'static str {
        match self {
            Self::Png => "PNG",
            Self::Jpeg => "JPEG",
            Self::Gif => "GIF",
            Self::WebP => "WebP",
            Self::Heic => "HEIC",
            Self::Heif => "HEIF",
            Self::Tiff => "TIFF",
            Self::Bmp => "BMP",
        }
    }

    /// The format's media type.
    pub fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::WebP => "image/webp",
            Self::Heic => "image/heic",
            Self::Heif => "image/heif",
            Self::Tiff => "image/tiff",
            Self::Bmp => "image/bmp",
        }
    }

    /// The file extensions the format goes by, the usual one first.
    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Png => &["png"],
            Self::Jpeg => &["jpg", "jpeg"],
            Self::Gif => &["gif"],
            Self::WebP => &["webp"],
            Self::Heic => &["heic"],
            Self::Heif => &["heif", "hif"],
            Self::Tiff => &["tiff", "tif"],
            Self::Bmp => &["bmp"],
        }
    }

    /// Whether agents take the format as it is.
    fn taken(self) -> bool {
        matches!(self, Self::Png | Self::Jpeg | Self::Gif | Self::WebP)
    }
}

/// Whether a file with this extension may be a picture to fit.
pub fn is_picture_extension(extension: &str) -> bool {
    const ALL: [Format; 8] = [
        Format::Png,
        Format::Jpeg,
        Format::Gif,
        Format::WebP,
        Format::Heic,
        Format::Heif,
        Format::Tiff,
        Format::Bmp,
    ];
    ALL.iter().any(|format| {
        format
            .extensions()
            .iter()
            .any(|known| known.eq_ignore_ascii_case(extension))
    })
}

/// HEIC or HEIF, from the brands in the file's first box. AVIF shares the
/// container and is neither.
fn heif_brand(bytes: &[u8]) -> Option<Format> {
    const HEIC: [&[u8; 4]; 8] = [
        b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs",
    ];
    if bytes.get(4..8)? != b"ftyp" {
        return None;
    }
    let size = usize::try_from(u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?)).ok()?;
    let major: &[u8; 4] = bytes.get(8..12)?.try_into().ok()?;
    if HEIC.contains(&major) {
        return Some(Format::Heic);
    }
    if major != b"mif1" && major != b"msf1" {
        return None;
    }
    let compatible = bytes.get(16..size.min(bytes.len()).max(16))?;
    let brands: Vec<&[u8]> = compatible.chunks_exact(4).collect();
    if brands
        .iter()
        .any(|brand| HEIC.iter().any(|heic| brand == heic))
    {
        Some(Format::Heic)
    } else if brands
        .iter()
        .any(|brand| *brand == b"avif" || *brand == b"avis")
    {
        None
    } else {
        Some(Format::Heif)
    }
}

/// A picture saved again to fit what agents take.
#[derive(Debug)]
pub struct Fitted {
    /// Its bytes.
    pub bytes: Vec<u8>,
    /// Their format.
    pub format: Format,
    /// The format it came in.
    pub from: Format,
    /// The long edge it shrank to, in pixels, when it did.
    pub long_edge: Option<u32>,
}

impl Fitted {
    /// What the attachment card says happened.
    pub fn note(&self) -> PictureFit {
        PictureFit {
            from: (self.from != self.format).then(|| self.from.name().to_owned()),
            long_edge: self.long_edge,
        }
    }
}

/// Why a picture can't be fitted to what agents take.
#[derive(Debug, Error)]
pub enum FitError {
    /// Nothing on this device decodes the format. A Mac decodes them all.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    #[error("{0} pictures can't be converted on this device. Save it as JPEG or PNG and attach it again")]
    Unsupported(&'static str),
    /// The picture didn't decode.
    #[error("the {format} picture couldn't be converted: {reason}")]
    Failed {
        /// The format's name.
        format: &'static str,
        /// Why.
        reason: String,
    },
}

/// The picture in `bytes` saved again to fit what agents take, or none when
/// it goes as it is: it fits already, it's no picture known here, or it's in
/// a format agents take and won't decode, so they get the same chance at it
/// they always had. A format agents don't take must convert, or it's
/// refused.
pub fn fit(bytes: &[u8]) -> Result<Option<Fitted>, FitError> {
    let Some(from) = Format::detect(bytes) else {
        return Ok(None);
    };
    if from.taken() {
        return Ok(shrink(bytes, from));
    }
    convert(bytes, from).map(Some)
}

/// A picture in a format agents take, shrunk when it's past the long edge
/// or the byte cap. Only the header is read to tell.
fn shrink(bytes: &[u8], from: Format) -> Option<Fitted> {
    let fitted = long_edge(bytes).and_then(|long| {
        if long <= LONG_EDGE && bytes.len() <= BYTE_CAP {
            return Ok(None);
        }
        let (picture, profile) = decode(bytes)?;
        let lossless = matches!(from, Format::Png | Format::Gif);
        save(&picture, profile, lossless, long, BYTE_CAP).map(Some)
    });
    match fitted {
        Ok(saved) => saved.map(|(bytes, format, long_edge)| Fitted {
            bytes,
            format,
            from,
            long_edge,
        }),
        Err(error) => {
            tracing::debug!(%error, format = from.name(), "sending a picture as it is, since it couldn't be fitted");
            None
        }
    }
}

/// A picture in a format agents don't take, as a JPEG or PNG.
fn convert(bytes: &[u8], from: Format) -> Result<Fitted, FitError> {
    let failed = |reason: String| FitError::Failed {
        format: from.name(),
        reason,
    };
    let (picture, profile, long) = match from {
        Format::Heic | Format::Heif => by_system(bytes, from)?,
        _ => match decode(bytes) {
            Ok((picture, profile)) => {
                let long = picture.width().max(picture.height());
                (picture, profile, long)
            }
            // The system reads what the decoders here don't, such as a
            // TIFF compressed in a way they lack.
            Err(_) if cfg!(target_os = "macos") => by_system(bytes, from)?,
            Err(error) => return Err(failed(error.to_string())),
        },
    };
    let (bytes, format, long_edge) = save(&picture, profile, false, long, BYTE_CAP)
        .map_err(|error| failed(error.to_string()))?;
    Ok(Fitted {
        bytes,
        format,
        from,
        long_edge,
    })
}

/// The picture decoded by the system, already within [`LONG_EDGE`], with
/// the long edge it had.
#[cfg(target_os = "macos")]
fn by_system(bytes: &[u8], from: Format) -> Result<(DynamicImage, Option<Vec<u8>>, u32), FitError> {
    let failed = |reason: String| FitError::Failed {
        format: from.name(),
        reason,
    };
    let (png, long) = system::png(bytes, LONG_EDGE).map_err(failed)?;
    let (picture, profile) = decode(&png).map_err(|error| failed(error.to_string()))?;
    Ok((picture, profile, long))
}

#[cfg(not(target_os = "macos"))]
fn by_system(
    _bytes: &[u8],
    from: Format,
) -> Result<(DynamicImage, Option<Vec<u8>>, u32), FitError> {
    Err(FitError::Unsupported(from.name()))
}

/// The long edge the picture in `bytes` says it has, from its header.
pub fn long_edge(bytes: &[u8]) -> ImageResult<u32> {
    let (width, height) = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()?
        .into_dimensions()?;
    Ok(width.max(height))
}

/// The picture in `bytes`, decoded within [`DECODE_CAP`] and turned the
/// way the camera held it, with its color profile.
pub fn decode(bytes: &[u8]) -> ImageResult<(DynamicImage, Option<Vec<u8>>)> {
    let mut decoder = thumbnail::open(bytes, DECODE_CAP)?;
    // A camera's photo stores its rotation apart from its pixels, and a copy
    // made here keeps no such note, so the rotation goes in the pixels.
    let orientation = decoder.orientation()?;
    let profile = decoder.icc_profile().ok().flatten();
    let mut picture = DynamicImage::from_decoder(decoder)?;
    picture.apply_orientation(orientation);
    Ok((picture, profile))
}

/// Encodes a picture, with its color profile where the format holds one.
/// Nothing else the camera noted goes with it.
pub fn encode(
    picture: &DynamicImage,
    mut encoder: impl ImageEncoder,
    profile: Option<Vec<u8>>,
) -> ImageResult<()> {
    if let Some(profile) = profile {
        // A format without color profiles still takes the picture.
        encoder.set_icc_profile(profile).ok();
    }
    picture.write_with_encoder(encoder)
}

/// The picture saved within [`LONG_EDGE`] and `cap` bytes: its bytes,
/// their format, and the long edge it shrank to from `long`, if it did.
/// One with see-through parts stays a PNG. `lossless` tries a PNG first for
/// an opaque one too, as for a screenshot, before a JPEG at falling
/// qualities. Each round past the cap shrinks it by a quarter, down to
/// [`SMALLEST_EDGE`], where the last try goes whatever its size.
fn save(
    picture: &DynamicImage,
    profile: Option<Vec<u8>>,
    lossless: bool,
    long: u32,
    cap: usize,
) -> ImageResult<(Vec<u8>, Format, Option<u32>)> {
    let clear = thumbnail::see_through(picture);
    let own = picture.width().max(picture.height());
    let mut edge = own.min(LONG_EDGE);
    loop {
        let last = edge <= SMALLEST_EDGE;
        let sized = if edge < own {
            Cow::Owned(picture.resize(edge, edge, FilterType::CatmullRom))
        } else {
            Cow::Borrowed(picture)
        };
        let shrunk = (edge < long).then_some(edge);
        if clear || lossless {
            let png = if clear {
                DynamicImage::ImageRgba8(sized.to_rgba8())
            } else {
                DynamicImage::ImageRgb8(sized.to_rgb8())
            };
            let mut bytes = Vec::new();
            encode(&png, PngEncoder::new(&mut bytes), profile.clone())?;
            if bytes.len() <= cap || (clear && last) {
                return Ok((bytes, Format::Png, shrunk));
            }
        }
        if !clear {
            let rgb = DynamicImage::ImageRgb8(sized.to_rgb8());
            for (at, quality) in QUALITIES.into_iter().enumerate() {
                let mut bytes = Vec::new();
                let encoder = JpegEncoder::new_with_quality(&mut bytes, quality);
                encode(&rgb, encoder, profile.clone())?;
                if bytes.len() <= cap || (last && at + 1 == QUALITIES.len()) {
                    return Ok((bytes, Format::Jpeg, shrunk));
                }
            }
        }
        edge = (edge * 3 / 4).max(SMALLEST_EDGE);
    }
}

/// The calls into ImageIO, which decodes HEIC on a Mac.
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod system {
    use std::ptr;

    use core_foundation::base::{kCFAllocatorDefault, CFType, CFTypeRef, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::data::{CFData, CFDataCreateMutable, CFDataRef, CFMutableDataRef};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};

    #[link(name = "ImageIO", kind = "framework")]
    unsafe extern "C" {
        static kCGImageSourceCreateThumbnailFromImageAlways: CFStringRef;
        static kCGImageSourceCreateThumbnailWithTransform: CFStringRef;
        static kCGImageSourceThumbnailMaxPixelSize: CFStringRef;
        static kCGImagePropertyPixelWidth: CFStringRef;
        static kCGImagePropertyPixelHeight: CFStringRef;
        fn CGImageSourceCreateWithData(data: CFDataRef, options: CFDictionaryRef) -> CFTypeRef;
        fn CGImageSourceGetPrimaryImageIndex(source: CFTypeRef) -> usize;
        fn CGImageSourceCopyPropertiesAtIndex(
            source: CFTypeRef,
            index: usize,
            options: CFDictionaryRef,
        ) -> CFDictionaryRef;
        fn CGImageSourceCreateThumbnailAtIndex(
            source: CFTypeRef,
            index: usize,
            options: CFDictionaryRef,
        ) -> CFTypeRef;
        #[cfg(test)]
        fn CGImageSourceCreateImageAtIndex(
            source: CFTypeRef,
            index: usize,
            options: CFDictionaryRef,
        ) -> CFTypeRef;
        fn CGImageDestinationCreateWithData(
            data: CFMutableDataRef,
            kind: CFStringRef,
            count: usize,
            options: CFDictionaryRef,
        ) -> CFTypeRef;
        fn CGImageDestinationAddImage(
            destination: CFTypeRef,
            image: CFTypeRef,
            properties: CFDictionaryRef,
        );
        fn CGImageDestinationFinalize(destination: CFTypeRef) -> bool;
    }

    /// The picture in `bytes`, upright and within `long_edge`, as a PNG,
    /// with the long edge it had. Nothing the camera noted goes with it.
    pub fn png(bytes: &[u8], long_edge: u32) -> Result<(Vec<u8>, u32), String> {
        let source = source(bytes).ok_or("the system can't read it")?;
        // SAFETY: `source` is a live image source.
        let index = unsafe { CGImageSourceGetPrimaryImageIndex(source.as_CFTypeRef()) };
        let long = long_side(&source, index).ok_or("the system can't tell its size")?;
        let options = CFDictionary::from_CFType_pairs(&[
            (key(Key::Always), CFBoolean::true_value().as_CFType()),
            (key(Key::Transform), CFBoolean::true_value().as_CFType()),
            (
                key(Key::MaxSize),
                CFNumber::from(i64::from(long.min(long_edge))).as_CFType(),
            ),
        ]);
        // SAFETY: `source` is a live image source and `options` a live
        // dictionary. A Create call's result is the caller's to release.
        let image = unsafe {
            CGImageSourceCreateThumbnailAtIndex(
                source.as_CFTypeRef(),
                index,
                options.as_concrete_TypeRef(),
            )
        };
        if image.is_null() {
            return Err("the system can't decode it".to_owned());
        }
        // SAFETY: as above, released once when `image` drops.
        let image = unsafe { CFType::wrap_under_create_rule(image) };
        let png = write(&image, "public.png").ok_or("the system can't save it as a PNG")?;
        Ok((png, long))
    }

    /// The picture in `bytes` saved as `kind`, a type such as `public.heic`,
    /// or none when the system can't write that type here.
    #[cfg(test)]
    pub fn saved_as(bytes: &[u8], kind: &str) -> Option<Vec<u8>> {
        let source = source(bytes)?;
        // SAFETY: `source` is a live image source, and null options are
        // allowed. A Create call's result is the caller's to release.
        let image =
            unsafe { CGImageSourceCreateImageAtIndex(source.as_CFTypeRef(), 0, ptr::null()) };
        if image.is_null() {
            return None;
        }
        // SAFETY: as above, released once when `image` drops.
        let image = unsafe { CFType::wrap_under_create_rule(image) };
        write(&image, kind)
    }

    /// An image source over `bytes`.
    fn source(bytes: &[u8]) -> Option<CFType> {
        let data = CFData::from_buffer(bytes);
        // SAFETY: `data` is a live CFData, and null options are allowed.
        let source =
            unsafe { CGImageSourceCreateWithData(data.as_concrete_TypeRef(), ptr::null()) };
        // SAFETY: a Create call's result is the caller's to release, which
        // the create rule does on drop. The source keeps its own hold on
        // `data`.
        (!source.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(source) })
    }

    /// The longer of the picture's width and height, in pixels.
    fn long_side(source: &CFType, index: usize) -> Option<u32> {
        // SAFETY: `source` is a live image source, and null options are
        // allowed.
        let properties = unsafe {
            CGImageSourceCopyPropertiesAtIndex(source.as_CFTypeRef(), index, ptr::null())
        };
        if properties.is_null() {
            return None;
        }
        // SAFETY: a Copy call's result is the caller's to release, which the
        // create rule does on drop.
        let properties: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_create_rule(properties) };
        let side = |name| {
            properties
                .find(key(name))
                .and_then(|value| value.downcast::<CFNumber>())
                .and_then(|number| number.to_i64())
                .and_then(|number| u32::try_from(number).ok())
        };
        Some(side(Key::Width)?.max(side(Key::Height)?))
    }

    /// `image` encoded as `kind`, with no properties of its own.
    fn write(image: &CFType, kind: &str) -> Option<Vec<u8>> {
        // SAFETY: the default allocator, and no cap on the length.
        let raw = unsafe { CFDataCreateMutable(kCFAllocatorDefault, 0) };
        if raw.is_null() {
            return None;
        }
        // SAFETY: a Create call's result is the caller's to release, which
        // the create rule does on drop. `raw` stays valid while `out` lives.
        let out = unsafe { CFData::wrap_under_create_rule(raw as CFDataRef) };
        let kind = CFString::new(kind);
        // SAFETY: `raw` is a live mutable data and `kind` a live string, and
        // null options are allowed.
        let destination = unsafe {
            CGImageDestinationCreateWithData(raw, kind.as_concrete_TypeRef(), 1, ptr::null())
        };
        if destination.is_null() {
            return None;
        }
        // SAFETY: as above, released once when `destination` drops.
        let destination = unsafe { CFType::wrap_under_create_rule(destination) };
        // SAFETY: `destination` and `image` are live, and no properties
        // means none of the source's metadata is written.
        let done = unsafe {
            CGImageDestinationAddImage(
                destination.as_CFTypeRef(),
                image.as_CFTypeRef(),
                ptr::null(),
            );
            CGImageDestinationFinalize(destination.as_CFTypeRef())
        };
        done.then(|| out.bytes().to_vec())
    }

    /// Which constant the framework names a key with.
    #[derive(Clone, Copy)]
    enum Key {
        Always,
        Transform,
        MaxSize,
        Width,
        Height,
    }

    fn key(name: Key) -> CFString {
        // SAFETY: the keys are constants the framework keeps for the life
        // of the process, so taking them under the get rule retains them.
        unsafe {
            CFString::wrap_under_get_rule(match name {
                Key::Always => kCGImageSourceCreateThumbnailFromImageAlways,
                Key::Transform => kCGImageSourceCreateThumbnailWithTransform,
                Key::MaxSize => kCGImageSourceThumbnailMaxPixelSize,
                Key::Width => kCGImagePropertyPixelWidth,
                Key::Height => kCGImagePropertyPixelHeight,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::codecs::bmp::BmpEncoder;
    use image::codecs::tiff::TiffEncoder;
    use image::{GenericImageView, Rgb, RgbImage, Rgba, RgbaImage};

    /// A picture with a gradient, so a resize has something to blend.
    fn gradient(width: u32, height: u32) -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_fn(width, height, |x, y| {
            Rgb([(x % 256) as u8, (y % 256) as u8, 128])
        }))
    }

    /// A picture of noise, which compresses badly, with see-through
    /// pixels when `clear`.
    fn noise(width: u32, height: u32, clear: bool) -> DynamicImage {
        let mut seed = 7u32;
        DynamicImage::ImageRgba8(RgbaImage::from_fn(width, height, |_, _| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let [a, b, c, d] = seed.to_le_bytes();
            Rgba([a, b, c, if clear { d } else { u8::MAX }])
        }))
    }

    /// Smooth waves that never repeat, which a JPEG holds in far fewer
    /// bytes than a PNG.
    fn waves(width: u32, height: u32) -> DynamicImage {
        let level = |phase: f32| (128.0 + 100.0 * phase.sin()) as u8;
        DynamicImage::ImageRgb8(RgbImage::from_fn(width, height, |x, y| {
            let (x, y) = (x as f32, y as f32);
            Rgb([
                level(x / 9.0 + 3.0 * (y / 17.0).sin()),
                level(y / 7.0 + 2.0 * (x / 23.0).sin()),
                level((x + 2.0 * y) / 15.0 + (x * y / 4000.0).sin()),
            ])
        }))
    }

    fn saved(picture: &DynamicImage, format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        picture.write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    fn jpeg(picture: &DynamicImage) -> Vec<u8> {
        let mut out = Vec::new();
        let encoder = JpegEncoder::new_with_quality(&mut out, 90);
        encode(&DynamicImage::ImageRgb8(picture.to_rgb8()), encoder, None).unwrap();
        out
    }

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

    fn shape(bytes: &[u8]) -> (Format, (u32, u32)) {
        let format = Format::detect(bytes).expect("a known format");
        let decoded = image::load_from_memory(bytes).expect("a picture");
        (format, decoded.dimensions())
    }

    #[test]
    fn detects_each_format_by_its_bytes() {
        let small = gradient(4, 3);
        assert_eq!(
            Format::detect(&saved(&small, ImageFormat::Png)),
            Some(Format::Png)
        );
        assert_eq!(Format::detect(&jpeg(&small)), Some(Format::Jpeg));
        assert_eq!(
            Format::detect(&saved(&small, ImageFormat::Gif)),
            Some(Format::Gif)
        );
        assert_eq!(
            Format::detect(&saved(&small, ImageFormat::WebP)),
            Some(Format::WebP)
        );
        assert_eq!(
            Format::detect(&saved(&small, ImageFormat::Tiff)),
            Some(Format::Tiff)
        );
        assert_eq!(
            Format::detect(&saved(&small, ImageFormat::Bmp)),
            Some(Format::Bmp)
        );
        assert_eq!(
            Format::detect(&ftyp(b"heic", &[b"mif1", b"heic"])),
            Some(Format::Heic)
        );
        assert_eq!(
            Format::detect(&ftyp(b"mif1", &[b"mif1", b"heic"])),
            Some(Format::Heic)
        );
        assert_eq!(
            Format::detect(&ftyp(b"mif1", &[b"mif1"])),
            Some(Format::Heif)
        );
        assert_eq!(Format::detect(&ftyp(b"mif1", &[b"mif1", b"avif"])), None);
        assert_eq!(Format::detect(&ftyp(b"isom", &[b"mp41"])), None);
        assert_eq!(Format::detect(b"just some words"), None);
        assert_eq!(Format::detect(b""), None);
        assert!(is_picture_extension("HEIC"));
        assert!(is_picture_extension("tif"));
        assert!(!is_picture_extension("txt"));
    }

    #[test]
    fn a_picture_that_fits_goes_as_it_came() {
        let png = saved(&gradient(2000, 40), ImageFormat::Png);
        assert!(fit(&png).unwrap().is_none());
        let photo = jpeg(&gradient(1200, 900));
        assert!(fit(&photo).unwrap().is_none());
        assert!(fit(b"not a picture").unwrap().is_none());
        // One in a format agents take that won't decode goes as it is too.
        let mut broken = saved(&gradient(3000, 10), ImageFormat::Png);
        broken.truncate(60);
        assert!(fit(&broken).unwrap().is_none());
    }

    #[test]
    fn a_large_picture_shrinks_to_the_long_edge_keeping_its_shape() {
        let wide = fit(&saved(&gradient(2400, 300), ImageFormat::Png))
            .unwrap()
            .expect("shrunk");
        assert_eq!(shape(&wide.bytes), (Format::Png, (2000, 250)));
        assert_eq!(
            wide.note(),
            PictureFit {
                from: None,
                long_edge: Some(2000)
            }
        );

        let tall = fit(&jpeg(&gradient(150, 2400))).unwrap().expect("shrunk");
        assert_eq!(shape(&tall.bytes), (Format::Jpeg, (125, 2000)));
        assert_eq!(tall.from, Format::Jpeg);
    }

    #[test]
    fn a_picture_past_the_byte_cap_tries_a_png_then_a_jpeg() {
        let picture = waves(600, 400);
        let png = saved(&picture, ImageFormat::Png);
        let photo = jpeg(&picture);
        assert!(photo.len() < png.len());
        // A PNG within the cap stays one.
        let (bytes, format, long_edge) = save(&picture, None, true, 600, png.len()).unwrap();
        assert_eq!((format, long_edge), (Format::Png, None));
        assert_eq!(shape(&bytes), (Format::Png, (600, 400)));
        // Past it, an opaque picture goes as a JPEG of the same size.
        let cap = (png.len() + photo.len()) / 2;
        let (bytes, format, long_edge) = save(&picture, None, true, 600, cap).unwrap();
        assert_eq!((format, long_edge), (Format::Jpeg, None));
        assert!(bytes.len() <= cap);
        assert_eq!(shape(&bytes), (Format::Jpeg, (600, 400)));
    }

    #[test]
    fn the_byte_cap_shrinks_a_jpeg_until_it_fits() {
        let picture = noise(800, 600, false);
        let mut lowest = Vec::new();
        let encoder = JpegEncoder::new_with_quality(&mut lowest, QUALITIES[2]);
        encode(&DynamicImage::ImageRgb8(picture.to_rgb8()), encoder, None).unwrap();
        // No quality fits at full size, and a quarter smaller one does.
        let cap = lowest.len() * 3 / 4;
        let (bytes, format, long_edge) = save(&picture, None, false, 800, cap).unwrap();
        assert_eq!((format, long_edge), (Format::Jpeg, Some(600)));
        assert!(bytes.len() <= cap, "{} past {cap}", bytes.len());
        assert_eq!(shape(&bytes), (Format::Jpeg, (600, 450)));
    }

    #[test]
    fn a_see_through_picture_stays_a_png_and_shrinks_to_fit() {
        let picture = noise(800, 600, true);
        let png = saved(&picture, ImageFormat::Png);
        let cap = png.len() * 3 / 4;
        let (bytes, format, long_edge) = save(&picture, None, false, 800, cap).unwrap();
        assert_eq!((format, long_edge), (Format::Png, Some(600)));
        assert!(bytes.len() <= cap, "{} past {cap}", bytes.len());
        assert!(image::load_from_memory(&bytes).unwrap().color().has_alpha());
        // At the smallest edge it goes whatever its size.
        let (_, format, long_edge) = save(&picture, None, false, 800, 10).unwrap();
        assert_eq!((format, long_edge), (Format::Png, Some(SMALLEST_EDGE)));
    }

    #[test]
    fn tiff_and_bmp_become_jpeg_or_png_when_see_through() {
        let opaque = gradient(64, 48);
        let mut tiff = Cursor::new(Vec::new());
        opaque
            .write_with_encoder(TiffEncoder::new(&mut tiff))
            .unwrap();
        let fitted = fit(tiff.get_ref()).unwrap().expect("converted");
        assert_eq!(shape(&fitted.bytes), (Format::Jpeg, (64, 48)));
        assert_eq!(
            fitted.note(),
            PictureFit {
                from: Some("TIFF".into()),
                long_edge: None
            }
        );

        let mut bmp = Vec::new();
        opaque
            .write_with_encoder(BmpEncoder::new(&mut bmp))
            .unwrap();
        let fitted = fit(&bmp).unwrap().expect("converted");
        assert_eq!(shape(&fitted.bytes), (Format::Jpeg, (64, 48)));
        assert_eq!(fitted.from, Format::Bmp);

        let clear = DynamicImage::ImageRgba8(RgbaImage::from_fn(40, 30, |x, _| {
            Rgba([200, 10, 10, if x < 20 { 255 } else { 0 }])
        }));
        let fitted = fit(&saved(&clear, ImageFormat::Tiff))
            .unwrap()
            .expect("converted");
        assert_eq!(shape(&fitted.bytes), (Format::Png, (40, 30)));
        assert!(image::load_from_memory(&fitted.bytes)
            .unwrap()
            .color()
            .has_alpha());
    }

    #[test]
    fn a_copy_saved_again_drops_the_location_and_keeps_the_turn() {
        // EXIF with an orientation of 6, a quarter turn clockwise, and a GPS
        // entry pointing at a latitude.
        let exif: Vec<u8> = [
            &b"II*\0"[..],
            &[8, 0, 0, 0],
            // Two entries: Orientation, and the GPS block at offset 38.
            &[2, 0],
            &[0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0],
            &[0x25, 0x88, 4, 0, 1, 0, 0, 0, 38, 0, 0, 0],
            &[0, 0, 0, 0],
            // The GPS block: GPSLatitudeRef "N".
            &[1, 0],
            &[0x01, 0x00, 2, 0, 2, 0, 0, 0, b'N', 0, 0, 0],
            &[0, 0, 0, 0],
        ]
        .concat();
        let mut photo = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut photo, 90);
        encoder.set_exif_metadata(exif).expect("EXIF");
        DynamicImage::ImageRgb8(gradient(2100, 105).to_rgb8())
            .write_with_encoder(encoder)
            .unwrap();
        assert!(photo.windows(6).any(|window| window == b"Exif\0\0"));

        let fitted = fit(&photo).unwrap().expect("shrunk");
        assert!(!fitted.bytes.windows(6).any(|window| window == b"Exif\0\0"));
        // The turn is in the pixels now: it stands taller than wide.
        assert_eq!(shape(&fitted.bytes), (Format::Jpeg, (100, 2000)));
    }

    #[test]
    fn a_color_profile_stays_with_a_copy() {
        let profile = b"not really a profile, only bytes to carry".to_vec();
        let mut png = Vec::new();
        let mut encoder = PngEncoder::new(&mut png);
        encoder.set_icc_profile(profile.clone()).unwrap();
        gradient(2200, 100).write_with_encoder(encoder).unwrap();
        let fitted = fit(&png).unwrap().expect("shrunk");
        let mut decoder = thumbnail::open(&fitted.bytes, DECODE_CAP).unwrap();
        assert_eq!(decoder.icc_profile().unwrap(), Some(profile));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_heic_photo_converts_through_the_system() {
        let png = saved(&gradient(2100, 1050), ImageFormat::Png);
        let Some(heic) = system::saved_as(&png, "public.heic") else {
            eprintln!("skipped: this Mac can't write HEIC");
            return;
        };
        assert_eq!(Format::detect(&heic), Some(Format::Heic));
        let fitted = fit(&heic).unwrap().expect("converted");
        assert_eq!(shape(&fitted.bytes), (Format::Jpeg, (2000, 1000)));
        assert_eq!(
            fitted.note(),
            PictureFit {
                from: Some("HEIC".into()),
                long_edge: Some(2000)
            }
        );
        assert!(!fitted.bytes.windows(6).any(|window| window == b"Exif\0\0"));

        let small = system::saved_as(&saved(&gradient(300, 200), ImageFormat::Png), "public.heic")
            .expect("written as above");
        let fitted = fit(&small).unwrap().expect("converted");
        assert_eq!(shape(&fitted.bytes), (Format::Jpeg, (300, 200)));
        assert_eq!(fitted.note().long_edge, None);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn heic_is_refused_where_nothing_decodes_it() {
        let heic = ftyp(b"heic", &[b"mif1", b"heic"]);
        let error = fit(&heic).unwrap_err();
        assert!(matches!(error, FitError::Unsupported("HEIC")));
        assert_eq!(
            error.to_string(),
            "HEIC pictures can't be converted on this device. Save it as JPEG or PNG and attach it again"
        );
    }

    #[test]
    fn a_broken_picture_in_a_format_agents_dont_take_is_refused() {
        let mut bmp = Vec::new();
        gradient(64, 48)
            .write_with_encoder(BmpEncoder::new(&mut bmp))
            .unwrap();
        bmp.truncate(40);
        assert!(matches!(
            fit(&bmp),
            Err(FitError::Failed { format: "BMP", .. })
        ));
    }
}
