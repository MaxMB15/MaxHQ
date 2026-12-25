// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::path::Path;
use std::ptr::{self, NonNull};

use objc2_core_foundation::{
    kCFURLVolumeAvailableCapacityForImportantUsageKey, CFNumber, CFRetained, CFType, CFURL,
};

/// Bytes free on `dir`'s volume for something the user asked for, which
/// macOS makes room for by dropping what it can get back. None when it
/// doesn't say, as on a network volume.
#[allow(unsafe_code)]
pub fn for_important_use(dir: &Path) -> Option<u64> {
    let url = CFURL::from_directory_path(dir)?;
    let mut value: *mut CFType = ptr::null_mut();
    // SAFETY: the key is a constant the system defines, and `value` is a
    // place for one value, which comes back retained.
    let read = unsafe {
        url.resource_property_for_key(
            kCFURLVolumeAvailableCapacityForImportantUsageKey,
            (&raw mut value).cast(),
            ptr::null_mut(),
        )
    };
    if !read {
        return None;
    }
    // SAFETY: a value that comes back is ours to release.
    let value = NonNull::new(value).map(|value| unsafe { CFRetained::from_raw(value) })?;
    let bytes = value.downcast_ref::<CFNumber>()?.as_i64()?;
    u64::try_from(bytes).ok()
}
