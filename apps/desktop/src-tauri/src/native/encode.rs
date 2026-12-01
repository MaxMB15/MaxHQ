// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! PNG bytes for the webview, from a clipboard picture or a thumbnail. Off
//! macOS both arrive as plain pixels, and AppKit encodes its own.

/// `width` by `height` pixels of 8-bit RGBA as PNG bytes, or none when they
/// don't add up. Fast compression, since the bytes only go on to the
/// composer.
pub fn png(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let written = encoder.write_header().and_then(|mut writer| {
        writer.write_image_data(rgba)?;
        writer.finish()
    });
    match written {
        Ok(()) => Some(bytes),
        Err(error) => {
            tracing::debug!(%error, "couldn't make a PNG");
            None
        }
    }
}

/// 32-bit pixels from a Windows bitmap as plain RGBA. Windows keeps them as
/// BGRA with the color already multiplied by the alpha, and a bitmap
/// without transparency leaves every alpha at zero.
#[cfg_attr(
    not(windows),
    allow(dead_code, reason = "only Windows thumbnails arrive this way")
)]
pub fn rgba_from_windows(mut pixels: Vec<u8>) -> Vec<u8> {
    let opaque = pixels.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 0);
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
        if opaque {
            pixel[3] = 255;
        } else if let alpha @ 1..=254 = pixel[3] {
            let alpha = u16::from(alpha);
            for color in &mut pixel[..3] {
                let plain = (u16::from(*color) * 255 + alpha / 2) / alpha;
                *color = u8::try_from(plain).unwrap_or(u8::MAX);
            }
        }
    }
    pixels
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixels_become_a_png_of_the_same_size() {
        let pixels = [255, 0, 0, 255, 0, 255, 0, 128];
        let bytes = png(2, 1, &pixels).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(bytes))
            .read_info()
            .unwrap();
        let mut decoded = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut decoded).unwrap();
        assert_eq!((frame.width, frame.height), (2, 1));
        assert_eq!(&decoded[..frame.buffer_size()], pixels);
    }

    #[test]
    fn pixels_that_dont_add_up_make_nothing() {
        assert_eq!(png(2, 2, &[0; 4]), None);
    }

    #[test]
    fn windows_pixels_turn_round_and_lose_their_premultiplied_alpha() {
        let pixels = vec![
            10, 20, 30, 255, // opaque
            0, 0, 64, 128, // half see-through red
            9, 9, 9, 0, // fully see-through
        ];
        assert_eq!(
            rgba_from_windows(pixels),
            [30, 20, 10, 255, 128, 0, 0, 128, 9, 9, 9, 0]
        );
    }

    #[test]
    fn a_windows_bitmap_without_alpha_is_opaque() {
        assert_eq!(
            rgba_from_windows(vec![1, 2, 3, 0, 4, 5, 6, 0]),
            [3, 2, 1, 255, 6, 5, 4, 255]
        );
    }

    #[test]
    fn color_past_its_alpha_stays_in_range() {
        assert_eq!(rgba_from_windows(vec![200, 0, 0, 100]), [0, 0, 255, 100]);
    }
}
