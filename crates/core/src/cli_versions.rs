// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Comparing the versions agent CLIs report, such as "2.1.358" and
//! "0.180.0", as semver orders them.

use std::cmp::Ordering;

use semver::Version;

/// Reads a version, with or without a leading "v".
fn read(version: &str) -> Option<Version> {
    let version = version.trim();
    Version::parse(version.strip_prefix('v').unwrap_or(version)).ok()
}

/// Orders two versions, or none when either doesn't read as one.
#[must_use]
pub fn compare(a: &str, b: &str) -> Option<Ordering> {
    Some(read(a)?.cmp(&read(b)?))
}

/// Whether `version` is newer than `than`. Two that can't be compared count
/// as newer when they differ, since a CLI that changes how it writes its
/// version still has one to update to.
#[must_use]
pub fn is_newer(version: &str, than: &str) -> bool {
    compare(version, than).map_or(version != than, Ordering::is_gt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_order_by_number_not_by_text() {
        assert!(is_newer("2.1.100", "2.1.99"));
        assert!(is_newer("0.180.0", "0.179.0"));
        assert!(!is_newer("2.1.352", "2.1.358"), "the registry can lag");
        assert!(!is_newer("2.1.358", "2.1.358"));
        assert!(!is_newer("v2.1.358", "2.1.358"));
        assert!(is_newer("0.180.0", "0.180.0-alpha.3"));
        assert_eq!(compare(" 2.1.0 ", "2.1.1"), Some(Ordering::Less));
    }

    #[test]
    fn versions_that_dont_read_count_when_they_differ() {
        assert_eq!(compare("nightly", "2.1.0"), None);
        assert!(is_newer("nightly", "2.1.0"));
        assert!(!is_newer("nightly", "nightly"));
    }
}
