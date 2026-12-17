// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a release of MaxHQ signs, and how that's checked.
//!
//! A release carries `maxd-release.json`, which lists its version and the
//! sha256 of each `maxd-<target>`, and `maxd-release.json.sig`, a minisign
//! signature over it made with the release key. Each Mac's `maxd` is in a
//! list of its own in the same form, `maxd-release-<target>.json`. `maxd`
//! checks a list and its signature before it installs an upload, and the app
//! before it sends a `maxd` it fetched from the release.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use base64::Engine;
use minisign_verify::{PublicKey, Signature};
use serde::Deserialize;

/// The release key's public half: base64 of the minisign public key text,
/// as `tauri signer generate` writes it. It must equal
/// `plugins.updater.pubkey` in `apps/desktop/src-tauri/tauri.conf.json`,
/// since one key signs both the app's own updates and the fleet manifest.
pub const RELEASE_PUBLIC_KEY: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEY2NkZENzhDMUZBQzU5NUMKUldSY1dhd2ZqTmR2OWs3dStvNGt1RE05K0RtTjYvMk16MnhXUis1ZXhpTG1kMjF1YkFIQUR1bzUK";

/// `next-release-key.pub`: the next release key during a change of the
/// update key, in the same form, under comment lines. Only comments until
/// a change starts. It's beside `maxd`'s fleet code, where the release
/// workflow reads it too.
const NEXT_RELEASE_KEY_FILE: &str = include_str!("../../daemon/src/fleet/next-release-key.pub");

/// The key in a key file: its first line that isn't blank or a `#`
/// comment, or nothing.
pub fn key_in(file: &str) -> &str {
    file.lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with('#'))
        .unwrap_or("")
}

/// The keys a release may be signed with: [`RELEASE_PUBLIC_KEY`], and the
/// next key while a change of the update key runs, so a device takes a
/// release signed with either.
pub fn release_keys() -> &'static [&'static str] {
    static KEYS: LazyLock<Vec<&'static str>> = LazyLock::new(|| {
        let next = key_in(NEXT_RELEASE_KEY_FILE);
        std::iter::once(RELEASE_PUBLIC_KEY)
            .chain((!next.is_empty()).then_some(next))
            .collect()
    });
    &KEYS
}

/// Why a signature didn't check out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum BadSignature {
    /// A key it's checked against doesn't read.
    #[error("this maxd's release key doesn't read")]
    Key,
    /// The signature doesn't read.
    #[error("the signature doesn't read")]
    Unreadable,
    /// None of the keys made it, or what it signed has changed since.
    #[error("no release key signed it")]
    Wrong,
}

/// Checks that `signature`, base64 as a `.sig` file holds it, signs `data`
/// with one of `keys`, as `tauri signer sign` and the release make them.
pub fn signed_by(data: &[u8], signature: &str, keys: &[&str]) -> Result<(), BadSignature> {
    let keys = keys
        .iter()
        .map(|key| decode_text(key).and_then(|text| PublicKey::decode(&text).ok()))
        .collect::<Option<Vec<_>>>()
        .filter(|keys| !keys.is_empty())
        .ok_or(BadSignature::Key)?;
    let signature = decode_text(signature)
        .and_then(|text| Signature::decode(&text).ok())
        .ok_or(BadSignature::Unreadable)?;
    if keys
        .iter()
        .any(|key| key.verify(data, &signature, false).is_ok())
    {
        Ok(())
    } else {
        Err(BadSignature::Wrong)
    }
}

/// `maxd-release.json`.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Manifest {
    /// The release's version, such as `0.2.0`.
    pub version: String,
    /// The sha256 in hex of each binary, by `maxd-<target>`.
    pub binaries: BTreeMap<String, String>,
}

/// Why a release's manifest can't be used.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum BadManifest {
    /// No release key signed it.
    #[error(transparent)]
    Signature(#[from] BadSignature),
    /// It's signed, but doesn't read.
    #[error("it doesn't read: {0}")]
    Unreadable(String),
}

impl Manifest {
    /// Reads `manifest` once `signature` shows that one of `keys` signed
    /// it.
    pub fn signed(manifest: &str, signature: &str, keys: &[&str]) -> Result<Self, BadManifest> {
        signed_by(manifest.as_bytes(), signature, keys)?;
        serde_json::from_str(manifest).map_err(|err| BadManifest::Unreadable(err.to_string()))
    }

    /// The sha256 it lists for the `maxd` of `target`.
    pub fn maxd(&self, target: &str) -> Option<&str> {
        self.binaries
            .get(&format!("maxd-{target}"))
            .map(|sum| sum.trim())
    }
}

/// The text inside base64, as `tauri signer` wraps keys and signatures.
fn decode_text(base64: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64.trim())
        .ok()?;
    String::from_utf8(bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A throwaway key, a manifest for version 0.2.0 and its signature by
    /// that key, made for tests alone. They're no release's.
    const TEST_ONLY_KEY: &str = include_str!("../../daemon/src/fleet/release/test-only/key.pub");
    const TEST_ONLY_MANIFEST: &str =
        include_str!("../../daemon/src/fleet/release/test-only/maxd-release.json");
    const TEST_ONLY_SIGNATURE: &str =
        include_str!("../../daemon/src/fleet/release/test-only/maxd-release.json.sig");

    fn is_a_key(key: &str) -> bool {
        decode_text(key)
            .and_then(|text| PublicKey::decode(&text).ok())
            .is_some()
    }

    #[test]
    fn the_next_release_key_is_empty_or_a_key_other_than_the_release_key() {
        assert!(is_a_key(RELEASE_PUBLIC_KEY));
        let next = key_in(NEXT_RELEASE_KEY_FILE);
        if next.is_empty() {
            assert_eq!(release_keys(), [RELEASE_PUBLIC_KEY]);
            return;
        }
        assert!(
            is_a_key(next),
            "next-release-key.pub holds a line that isn't a minisign public key"
        );
        assert_ne!(next, RELEASE_PUBLIC_KEY);
        assert_eq!(release_keys(), [RELEASE_PUBLIC_KEY, next]);
    }

    #[test]
    fn a_key_file_gives_its_first_line_that_isnt_a_comment() {
        assert_eq!(key_in(""), "");
        assert_eq!(key_in("# only\n#  comments\n\n"), "");
        assert_eq!(key_in("# a comment\n\n  abc=  \nlater\n"), "abc=");
        assert_eq!(key_in(TEST_ONLY_KEY), TEST_ONLY_KEY.trim());
    }

    #[test]
    fn a_manifest_is_read_only_once_a_key_signed_it() {
        let keys = [TEST_ONLY_KEY];
        let read = Manifest::signed(TEST_ONLY_MANIFEST, TEST_ONLY_SIGNATURE, &keys).unwrap();
        assert_eq!(read.version, "0.2.0");
        assert_eq!(
            read.maxd("aarch64-apple-darwin"),
            Some("21c9b6ece5d75329cac9e198d20a1e886cb3574c61b591df900d720b728be2a0")
        );
        assert_eq!(read.maxd("x86_64-apple-darwin"), None);

        // Another version, another signer, and no signature at all.
        let other = TEST_ONLY_MANIFEST.replace("0.2.0", "9.9.9");
        let bad = |manifest: &str, signature: &str, keys: &[&str]| {
            Manifest::signed(manifest, signature, keys).unwrap_err()
        };
        assert_eq!(
            bad(&other, TEST_ONLY_SIGNATURE, &keys),
            BadManifest::Signature(BadSignature::Wrong)
        );
        assert_eq!(
            bad(TEST_ONLY_MANIFEST, TEST_ONLY_SIGNATURE, release_keys()),
            BadManifest::Signature(BadSignature::Wrong)
        );
        assert_eq!(
            bad(TEST_ONLY_MANIFEST, "", &keys),
            BadManifest::Signature(BadSignature::Unreadable)
        );
    }
}
