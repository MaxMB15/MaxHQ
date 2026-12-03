// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Fits a picture to what agents take as `maxd` stages it, so one sent from
//! the Mac, the phone or anywhere else reaches every agent the same way.
//!
//! - Agents take PNG, JPEG, GIF and WebP. HEIC, HEIF, TIFF and BMP become a
//!   JPEG, or a PNG when parts of the picture can be seen through.
//! - Each vendor's agents get their own [`Target`], a long edge and a byte
//!   cap, from the device's settings (see
//!   [`maxhq_protocol::pictures::PictureSettings`]). With fitting off a
//!   picture goes as it came, and nothing here is called.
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
use maxhq_os::picture::{self as system, Heif, Saved};
pub use maxhq_protocol::pictures::PictureTarget as Target;
use maxhq_protocol::timeline::PictureFit;
use thiserror::Error;

use crate::thumbnail;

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
        match system::heif(bytes) {
            Some(Heif::Heic) => return Some(Self::Heic),
            Some(Heif::Heif) => return Some(Self::Heif),
            None => {}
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

/// The picture in `bytes` saved again to fit `target`, or none when it
/// goes as it is: it fits already, it's no picture known here, or it's in
/// a format agents take and won't decode, so they get the same chance at it
/// they always had. A format agents don't take must convert, or it's
/// refused.
pub fn fit(bytes: &[u8], target: Target) -> Result<Option<Fitted>, FitError> {
    let Some(from) = Format::detect(bytes) else {
        return Ok(None);
    };
    if from.taken() {
        return Ok(shrink(bytes, from, target));
    }
    convert(bytes, from, target).map(Some)
}

/// A picture in a format agents take, shrunk when it's past the long edge
/// or the byte cap. Only the header is read to tell.
fn shrink(bytes: &[u8], from: Format, target: Target) -> Option<Fitted> {
    let fitted = long_edge(bytes).and_then(|long| {
        if long <= target.long_edge && bytes.len() <= cap(target) {
            return Ok(None);
        }
        let (picture, profile) = decode(bytes)?;
        let lossless = matches!(from, Format::Png | Format::Gif);
        save(&picture, profile, lossless, long, target).map(Some)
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

/// The target's byte cap.
fn cap(target: Target) -> usize {
    usize::try_from(target.bytes).unwrap_or(usize::MAX)
}

/// A picture in a format agents don't take, as a JPEG or PNG.
fn convert(bytes: &[u8], from: Format, target: Target) -> Result<Fitted, FitError> {
    let failed = |reason: String| FitError::Failed {
        format: from.name(),
        reason,
    };
    let (picture, profile, long) = match from {
        Format::Heic | Format::Heif => by_system(bytes, from, target)?,
        _ => match decode(bytes) {
            Ok((picture, profile)) => {
                let long = picture.width().max(picture.height());
                (picture, profile, long)
            }
            // The system reads what the decoders here don't, such as a
            // TIFF compressed in a way they lack.
            Err(_) if cfg!(target_os = "macos") => by_system(bytes, from, target)?,
            Err(error) => return Err(failed(error.to_string())),
        },
    };
    let (bytes, format, long_edge) =
        save(&picture, profile, false, long, target).map_err(|error| failed(error.to_string()))?;
    Ok(Fitted {
        bytes,
        format,
        from,
        long_edge,
    })
}

/// The picture decoded by the system, already within the target's long
/// edge, with the long edge it had. Only a Mac has a decoder for HEIC.
fn by_system(
    bytes: &[u8],
    from: Format,
    target: Target,
) -> Result<(DynamicImage, Option<Vec<u8>>, u32), FitError> {
    let failed = |reason: String| FitError::Failed {
        format: from.name(),
        reason,
    };
    let (png, long) =
        system::convert(bytes, Some(target.long_edge), Saved::Png).map_err(|error| match error
            .kind()
        {
            std::io::ErrorKind::Unsupported => FitError::Unsupported(from.name()),
            _ => failed(error.to_string()),
        })?;
    let (picture, profile) = decode(&png).map_err(|error| failed(error.to_string()))?;
    Ok((picture, profile, long))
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

/// The picture saved within the target's long edge and bytes: its bytes,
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
    target: Target,
) -> ImageResult<(Vec<u8>, Format, Option<u32>)> {
    let cap = cap(target);
    let clear = thumbnail::see_through(picture);
    let own = picture.width().max(picture.height());
    let mut edge = own.min(target.long_edge);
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

#[cfg(test)]
mod tests {
    use super::*;
    use image::codecs::bmp::BmpEncoder;
    use image::codecs::tiff::TiffEncoder;
    use image::{GenericImageView, Rgb, RgbImage, Rgba, RgbaImage};

    /// The target for a vendor whose documentation gives none.
    const SHARED: Target = Target {
        long_edge: 2000,
        bytes: 3_750_000,
    };

    /// The shared long edge with a byte cap of `bytes`.
    fn capped(bytes: usize) -> Target {
        Target {
            long_edge: SHARED.long_edge,
            bytes: u32::try_from(bytes).unwrap(),
        }
    }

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
        assert!(fit(&png, SHARED).unwrap().is_none());
        let photo = jpeg(&gradient(1200, 900));
        assert!(fit(&photo, SHARED).unwrap().is_none());
        assert!(fit(b"not a picture", SHARED).unwrap().is_none());
        // One in a format agents take that won't decode goes as it is too.
        let mut broken = saved(&gradient(3000, 10), ImageFormat::Png);
        broken.truncate(60);
        assert!(fit(&broken, SHARED).unwrap().is_none());
    }

    #[test]
    fn a_large_picture_shrinks_to_the_long_edge_keeping_its_shape() {
        let wide = fit(&saved(&gradient(2400, 300), ImageFormat::Png), SHARED)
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

        let tall = fit(&jpeg(&gradient(150, 2400)), SHARED)
            .unwrap()
            .expect("shrunk");
        assert_eq!(shape(&tall.bytes), (Format::Jpeg, (125, 2000)));
        assert_eq!(tall.from, Format::Jpeg);
    }

    #[test]
    fn each_vendor_gets_a_picture_at_its_own_long_edge() {
        use maxhq_protocol::pictures::{PictureSettings, PictureVendor};
        let settings = PictureSettings::default();
        let png = saved(&gradient(2400, 300), ImageFormat::Png);
        let to = |vendor| fit(&png, settings.target(vendor).unwrap()).unwrap();
        // Claude takes up to 2576 pixels, so it goes as it came.
        assert!(to(PictureVendor::Claude).is_none());
        let codex = to(PictureVendor::Codex).expect("shrunk");
        assert_eq!(shape(&codex.bytes), (Format::Png, (2048, 256)));
        let cursor = to(PictureVendor::Cursor).expect("shrunk");
        assert_eq!(shape(&cursor.bytes), (Format::Png, (2000, 250)));
    }

    #[test]
    fn a_picture_past_the_byte_cap_tries_a_png_then_a_jpeg() {
        let picture = waves(600, 400);
        let png = saved(&picture, ImageFormat::Png);
        let photo = jpeg(&picture);
        assert!(photo.len() < png.len());
        // A PNG within the cap stays one.
        let (bytes, format, long_edge) =
            save(&picture, None, true, 600, capped(png.len())).unwrap();
        assert_eq!((format, long_edge), (Format::Png, None));
        assert_eq!(shape(&bytes), (Format::Png, (600, 400)));
        // Past it, an opaque picture goes as a JPEG of the same size.
        let cap = (png.len() + photo.len()) / 2;
        let (bytes, format, long_edge) = save(&picture, None, true, 600, capped(cap)).unwrap();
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
        let (bytes, format, long_edge) = save(&picture, None, false, 800, capped(cap)).unwrap();
        assert_eq!((format, long_edge), (Format::Jpeg, Some(600)));
        assert!(bytes.len() <= cap, "{} past {cap}", bytes.len());
        assert_eq!(shape(&bytes), (Format::Jpeg, (600, 450)));
    }

    #[test]
    fn a_see_through_picture_stays_a_png_and_shrinks_to_fit() {
        let picture = noise(800, 600, true);
        let png = saved(&picture, ImageFormat::Png);
        let cap = png.len() * 3 / 4;
        let (bytes, format, long_edge) = save(&picture, None, false, 800, capped(cap)).unwrap();
        assert_eq!((format, long_edge), (Format::Png, Some(600)));
        assert!(bytes.len() <= cap, "{} past {cap}", bytes.len());
        assert!(image::load_from_memory(&bytes).unwrap().color().has_alpha());
        // At the smallest edge it goes whatever its size.
        let (_, format, long_edge) = save(&picture, None, false, 800, capped(10)).unwrap();
        assert_eq!((format, long_edge), (Format::Png, Some(SMALLEST_EDGE)));
    }

    #[test]
    fn tiff_and_bmp_become_jpeg_or_png_when_see_through() {
        let opaque = gradient(64, 48);
        let mut tiff = Cursor::new(Vec::new());
        opaque
            .write_with_encoder(TiffEncoder::new(&mut tiff))
            .unwrap();
        let fitted = fit(tiff.get_ref(), SHARED).unwrap().expect("converted");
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
        let fitted = fit(&bmp, SHARED).unwrap().expect("converted");
        assert_eq!(shape(&fitted.bytes), (Format::Jpeg, (64, 48)));
        assert_eq!(fitted.from, Format::Bmp);

        let clear = DynamicImage::ImageRgba8(RgbaImage::from_fn(40, 30, |x, _| {
            Rgba([200, 10, 10, if x < 20 { 255 } else { 0 }])
        }));
        let fitted = fit(&saved(&clear, ImageFormat::Tiff), SHARED)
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

        let fitted = fit(&photo, SHARED).unwrap().expect("shrunk");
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
        let fitted = fit(&png, SHARED).unwrap().expect("shrunk");
        let mut decoder = thumbnail::open(&fitted.bytes, DECODE_CAP).unwrap();
        assert_eq!(decoder.icc_profile().unwrap(), Some(profile));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_heic_photo_converts_through_the_system() {
        let png = saved(&gradient(2100, 1050), ImageFormat::Png);
        let Ok(heic) = system::save_as(&png, "public.heic") else {
            eprintln!("skipped: this Mac can't write HEIC");
            return;
        };
        assert_eq!(Format::detect(&heic), Some(Format::Heic));
        let fitted = fit(&heic, SHARED).unwrap().expect("converted");
        assert_eq!(shape(&fitted.bytes), (Format::Jpeg, (2000, 1000)));
        assert_eq!(
            fitted.note(),
            PictureFit {
                from: Some("HEIC".into()),
                long_edge: Some(2000)
            }
        );
        assert!(!fitted.bytes.windows(6).any(|window| window == b"Exif\0\0"));

        let small = system::save_as(&saved(&gradient(300, 200), ImageFormat::Png), "public.heic")
            .expect("written as above");
        let fitted = fit(&small, SHARED).unwrap().expect("converted");
        assert_eq!(shape(&fitted.bytes), (Format::Jpeg, (300, 200)));
        assert_eq!(fitted.note().long_edge, None);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn heic_is_refused_where_nothing_decodes_it() {
        let heic = ftyp(b"heic", &[b"mif1", b"heic"]);
        let error = fit(&heic, SHARED).unwrap_err();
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
            fit(&bmp, SHARED),
            Err(FitError::Failed { format: "BMP", .. })
        ));
    }

    #[test]
    fn a_very_large_photo_is_within_the_decode_cap() {
        // A JPEG's start, with 16320 by 12240 pixels in three components.
        let mut bytes = vec![0xff, 0xd8, 0xff, 0xdb, 0, 67, 0];
        bytes.extend([1; 64]);
        bytes.extend([0xff, 0xc0, 0, 17, 8]);
        bytes.extend(12240u16.to_be_bytes());
        bytes.extend(16320u16.to_be_bytes());
        bytes.extend([3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
        bytes.extend([0xff, 0xc4, 0, 20, 0, 1]);
        bytes.extend([0; 16]);
        bytes.extend([0xff, 0xc4, 0, 20, 0x10, 1]);
        bytes.extend([0; 16]);
        bytes.extend([0xff, 0xda, 0, 12, 3, 1, 0, 2, 0, 3, 0, 0, 63, 0]);
        bytes.extend([0; 16]);
        bytes.extend([0xff, 0xd9]);
        assert!(crate::thumbnail::open(&bytes, DECODE_CAP).is_ok());
    }
}
