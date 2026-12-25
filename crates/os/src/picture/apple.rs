// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The calls into ImageIO, which decodes HEIC on a Mac and an iPhone.

#![allow(unsafe_code)]

use std::io;
use std::ptr;

use core_foundation::base::{kCFAllocatorDefault, CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::{CFData, CFDataCreateMutable, CFDataRef, CFMutableDataRef};
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};

use super::Saved;

#[link(name = "ImageIO", kind = "framework")]
unsafe extern "C" {
    static kCGImageSourceCreateThumbnailFromImageAlways: CFStringRef;
    static kCGImageSourceCreateThumbnailWithTransform: CFStringRef;
    static kCGImageSourceThumbnailMaxPixelSize: CFStringRef;
    static kCGImagePropertyPixelWidth: CFStringRef;
    static kCGImagePropertyPixelHeight: CFStringRef;
    static kCGImageDestinationLossyCompressionQuality: CFStringRef;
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

fn failed(reason: &str) -> io::Error {
    io::Error::other(reason)
}

pub fn convert(bytes: &[u8], long_edge: Option<u32>, saved: Saved) -> io::Result<(Vec<u8>, u32)> {
    let source = source(bytes).ok_or_else(|| failed("the system can't read it"))?;
    // SAFETY: `source` is a live image source.
    let index = unsafe { CGImageSourceGetPrimaryImageIndex(source.as_CFTypeRef()) };
    let long = long_side(&source, index).ok_or_else(|| failed("the system can't tell its size"))?;
    let edge = long_edge.map_or(long, |most| long.min(most));
    let options = CFDictionary::from_CFType_pairs(&[
        (key(Key::Always), CFBoolean::true_value().as_CFType()),
        (key(Key::Transform), CFBoolean::true_value().as_CFType()),
        (
            key(Key::MaxSize),
            CFNumber::from(i64::from(edge)).as_CFType(),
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
        return Err(failed("the system can't decode it"));
    }
    // SAFETY: as above, released once when `image` drops.
    let image = unsafe { CFType::wrap_under_create_rule(image) };
    let out = match saved {
        Saved::Png => write(&image, "public.png", None),
        Saved::Jpeg(quality) => write(&image, "public.jpeg", Some(quality)),
    };
    Ok((out.ok_or_else(|| failed("the system can't save it"))?, long))
}

pub fn save_as(bytes: &[u8], kind: &str) -> io::Result<Vec<u8>> {
    let source = source(bytes).ok_or_else(|| failed("the system can't read it"))?;
    // SAFETY: `source` is a live image source, and null options are
    // allowed. A Create call's result is the caller's to release.
    let image = unsafe { CGImageSourceCreateImageAtIndex(source.as_CFTypeRef(), 0, ptr::null()) };
    if image.is_null() {
        return Err(failed("the system can't decode it"));
    }
    // SAFETY: as above, released once when `image` drops.
    let image = unsafe { CFType::wrap_under_create_rule(image) };
    write(&image, kind, None).ok_or_else(|| failed("the system can't save it as that type"))
}

/// An image source over `bytes`.
fn source(bytes: &[u8]) -> Option<CFType> {
    let data = CFData::from_buffer(bytes);
    // SAFETY: `data` is a live CFData, and null options are allowed.
    let source = unsafe { CGImageSourceCreateWithData(data.as_concrete_TypeRef(), ptr::null()) };
    // SAFETY: a Create call's result is the caller's to release, which
    // the create rule does on drop. The source keeps its own hold on
    // `data`.
    (!source.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(source) })
}

/// The longer of the picture's width and height, in pixels.
fn long_side(source: &CFType, index: usize) -> Option<u32> {
    // SAFETY: `source` is a live image source, and null options are
    // allowed.
    let properties =
        unsafe { CGImageSourceCopyPropertiesAtIndex(source.as_CFTypeRef(), index, ptr::null()) };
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

/// `image` encoded as `kind`, at `quality` out of 100 for a lossy one. Only
/// the quality goes in its properties, so none of the source's metadata is
/// written.
fn write(image: &CFType, kind: &str, quality: Option<u8>) -> Option<Vec<u8>> {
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
    let properties = quality.map(|quality| {
        CFDictionary::from_CFType_pairs(&[(
            key(Key::Quality),
            CFNumber::from(f64::from(quality) / 100.0).as_CFType(),
        )])
    });
    let properties = properties
        .as_ref()
        .map_or(ptr::null(), TCFType::as_concrete_TypeRef);
    // SAFETY: `destination` and `image` are live, and `properties` is a
    // live dictionary or null.
    let done = unsafe {
        CGImageDestinationAddImage(destination.as_CFTypeRef(), image.as_CFTypeRef(), properties);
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
    Quality,
}

fn key(name: Key) -> CFString {
    // SAFETY: the keys are constants the framework keeps for the life of
    // the process, so taking them under the get rule retains them.
    unsafe {
        CFString::wrap_under_get_rule(match name {
            Key::Always => kCGImageSourceCreateThumbnailFromImageAlways,
            Key::Transform => kCGImageSourceCreateThumbnailWithTransform,
            Key::MaxSize => kCGImageSourceThumbnailMaxPixelSize,
            Key::Width => kCGImagePropertyPixelWidth,
            Key::Height => kCGImagePropertyPixelHeight,
            Key::Quality => kCGImageDestinationLossyCompressionQuality,
        })
    }
}
