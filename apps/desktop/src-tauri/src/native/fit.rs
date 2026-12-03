// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Thumbnail sizes, the same on every platform: how many pixels a thumbnail
//! may have on a side, and the size a larger picture shrinks to.

/// The most pixels a thumbnail may have on a side, for `size` CSS pixels at
/// `scale` pixels per CSS pixel.
pub fn largest(size: f64, scale: f64) -> usize {
    (size * scale).ceil() as usize
}

/// A `width` by `height` picture scaled down to at most `largest` pixels on
/// its longer side, keeping its shape, or none when it already fits.
#[cfg_attr(
    windows,
    allow(dead_code, reason = "the Windows shell scales its own thumbnails")
)]
pub fn fit(width: usize, height: usize, largest: usize) -> Option<(usize, usize)> {
    let longer = width.max(height);
    if longer <= largest || largest == 0 {
        return None;
    }
    let side = |side: usize| (side * largest).div_ceil(longer).max(1);
    Some((side(width), side(height)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_size_counts_device_pixels() {
        assert_eq!(largest(64.0, 2.0), 128);
        assert_eq!(largest(40.0, 1.25), 50);
        assert_eq!(largest(33.0, 1.5), 50);
    }

    #[test]
    fn a_larger_picture_shrinks_to_fit_and_keeps_its_shape() {
        assert_eq!(fit(1024, 768, 128), Some((128, 96)));
        assert_eq!(fit(768, 1024, 128), Some((96, 128)));
        // A thin strip keeps at least one pixel.
        assert_eq!(fit(4000, 3, 100), Some((100, 1)));
    }

    #[test]
    fn a_picture_that_fits_stays() {
        assert_eq!(fit(128, 96, 128), None);
        assert_eq!(fit(10, 10, 128), None);
        assert_eq!(fit(512, 512, 0), None);
    }
}
