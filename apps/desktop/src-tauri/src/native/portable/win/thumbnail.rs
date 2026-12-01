// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Thumbnails on Windows, the ones Explorer shows: a picture or document's
//! preview where the shell has one, and the file's icon where it doesn't.

#![allow(
    unsafe_code,
    reason = "the shell's thumbnails come through COM and GDI"
)]

use std::path::Path;

use windows::core::HSTRING;
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows::Win32::UI::Shell::{
    IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_RESIZETOFIT,
};

use crate::native::encode;

/// A thumbnail of the file at `path`, at most `largest` pixels across, as
/// PNG bytes.
pub fn thumbnail(path: &Path, largest: usize) -> Option<Vec<u8>> {
    let side = i32::try_from(largest).ok().filter(|side| *side > 0)?;
    let _apartment = Apartment::join();
    // SAFETY: plain COM calls with a path that outlives them.
    let factory: IShellItemImageFactory =
        match unsafe { SHCreateItemFromParsingName(&HSTRING::from(path), None) } {
            Ok(factory) => factory,
            Err(error) => {
                tracing::debug!(%error, "the shell has no item for a file");
                return None;
            }
        };
    // SAFETY: as above. The bitmap is ours to delete.
    let bitmap = match unsafe { factory.GetImage(SIZE { cx: side, cy: side }, SIIGBF_RESIZETOFIT) }
    {
        Ok(bitmap) => bitmap,
        Err(error) => {
            tracing::debug!(%error, "the shell has no thumbnail for a file");
            return None;
        }
    };
    let pixels = pixels(bitmap);
    // SAFETY: the bitmap came from GetImage and nothing else holds it.
    let _ = unsafe { DeleteObject(bitmap.into()) };
    let (width, height, bgra) = pixels?;
    encode::png(width, height, &encode::rgba_from_windows(bgra))
}

/// The pixels of a bitmap, top row first, as 32-bit BGRA.
fn pixels(bitmap: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
    let mut found = BITMAP::default();
    // SAFETY: `found` is a BITMAP of the size given.
    let read = unsafe {
        GetObjectW(
            bitmap.into(),
            i32::try_from(size_of::<BITMAP>()).ok()?,
            Some((&raw mut found).cast()),
        )
    };
    if read == 0 {
        return None;
    }
    let width = u32::try_from(found.bmWidth).ok()?;
    let height = found.bmHeight.unsigned_abs();
    let rows = i32::try_from(height).ok()?;
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: u32::try_from(size_of::<BITMAPINFOHEADER>()).ok()?,
            biWidth: found.bmWidth,
            // A negative height asks for the top row first.
            biHeight: -rows,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bgra = vec![0_u8; usize::try_from(width).ok()? * usize::try_from(height).ok()? * 4];
    // SAFETY: a memory DC for GetDIBits, deleted below.
    let dc = unsafe { CreateCompatibleDC(None) };
    if dc.is_invalid() {
        return None;
    }
    // SAFETY: `bgra` holds `height` rows of `width` 32-bit pixels, as
    // `info` describes.
    let copied = unsafe {
        GetDIBits(
            dc,
            bitmap,
            0,
            height,
            Some(bgra.as_mut_ptr().cast()),
            &raw mut info,
            DIB_RGB_COLORS,
        )
    };
    // SAFETY: the DC came from CreateCompatibleDC above.
    let _ = unsafe { DeleteDC(dc) };
    (copied == rows).then_some((width, height, bgra))
}

/// The calling thread in a single-threaded apartment, as the shell wants,
/// for as long as this lives. A thread already in the other apartment
/// stays there.
struct Apartment {
    joined: bool,
}

impl Apartment {
    fn join() -> Self {
        // SAFETY: balanced by the drop when it succeeds.
        let result =
            unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
        Self {
            joined: result.is_ok(),
        }
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        if self.joined {
            // SAFETY: balances the CoInitializeEx in `join`.
            unsafe { CoUninitialize() };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_gets_a_thumbnail_of_the_size_asked() {
        let path = std::env::temp_dir().join(format!("maxhq-thumbnail-{}.txt", std::process::id()));
        std::fs::write(&path, b"hello").unwrap();
        let png = thumbnail(&path, 48);
        let _ = std::fs::remove_file(&path);
        // Every file has at least its icon.
        let png = png.expect("a thumbnail");
        let reader = png::Decoder::new(std::io::Cursor::new(png))
            .read_info()
            .unwrap();
        let (width, height) = (reader.info().width, reader.info().height);
        assert!(width <= 48 && height <= 48 && width > 0, "{width}x{height}");
    }
}
