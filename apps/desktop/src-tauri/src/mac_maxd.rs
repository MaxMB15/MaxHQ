// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The `maxd` for a Mac this app carries none for: one with the other CPU,
//! or any Mac when the app runs on Windows or Linux. Setup and Update
//! everything fetch it from the release of the app's own version.
//!
//! The release lists it in `maxd-release-<target>.json`, which a release key
//! signed. The app checks that signature and the download's sha256 before it
//! sends the `maxd` anywhere, every time, since setup runs it over SSH with
//! no `maxd` there to check it first. What it fetched stays in the app's
//! cache for that version. A build from source knows no release, so it
//! fetches nothing.
//!
//! Each Mac has a list of its own, the one its app carries, rather than a
//! line in the release's `maxd-release.json`. Signing a Mac's `maxd` changes
//! its sha256, and the Windows and Linux apps carry that file from before
//! anything is signed, and take its signature only while the release's is
//! the very same text.

use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_app::fleet::{self, Binary};
use maxhq_app::setup::{MaxdSource, SetupBinary, SetupError};
use maxhq_core::fs::{write_atomic, Atomic};
use maxhq_core::release::{release_keys, Manifest};
use maxhq_protocol::message::SignedRelease;
use tauri::{AppHandle, Manager};

use crate::{fleet_signature, updater, App};

/// How long fetching the `maxd` itself may take. It's some 50 MB.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The folder in the app's cache with one folder for each version's.
const FOLDER: &str = "fleet";

/// The release's files, for the Macs this app carries no `maxd` for.
pub struct Release<'a>(pub &'a AppHandle);

impl MaxdSource for Release<'_> {
    async fn maxd(&self, target: &str) -> Result<Option<SetupBinary>, SetupError> {
        let found = find(self.0, target).await.map_err(SetupError)?;
        Ok(found.map(|binary| SetupBinary {
            path: binary.path,
            sha256: binary.sha256,
        }))
    }
}

/// Fetches the `maxd` of each connected Mac among `devices`, or of every
/// one when it's empty, that the app carries none for, so Update
/// everything can send it. One that can't be fetched is left out, and the
/// run then says the app has none for that Mac.
pub async fn add_missing(
    app: &AppHandle,
    devices: &[maxhq_protocol::ids::DeviceId],
    binaries: &mut fleet::BinaryDirs,
) {
    for target in app.state::<App>().targets_without(devices, binaries) {
        match find(app, &target).await {
            Ok(Some(binary)) => binaries.add(&target, binary),
            Ok(None) => {}
            Err(error) => tracing::warn!(%error, %target, "couldn't fetch a Mac's maxd"),
        }
    }
}

/// Learns which `maxd` the release has for Macs, when a connected Mac runs
/// one this app carries none for, so the app can tell it's behind.
pub async fn look(app: &AppHandle) {
    let missing = app
        .state::<App>()
        .targets_without(&[], &fleet::BinaryDirs::for_app());
    let Some(place) = Place::here(app) else {
        return;
    };
    for target in missing.iter().filter(|target| is_mac(target)) {
        if let Err(error) = place.release(target, release_keys()).await {
            tracing::warn!(%error, %target, "couldn't read the release's maxd build for a Mac");
        }
    }
}

/// The release's `maxd` for `target`, checked, or none when `target` isn't
/// a Mac's, this is a build from source, or the release has none for it.
async fn find(app: &AppHandle, target: &str) -> Result<Option<Binary>, String> {
    if !is_mac(target) {
        return Ok(None);
    }
    match Place::here(app) {
        Some(place) => place.maxd(target, release_keys()).await,
        None => Ok(None),
    }
}

/// Whether `target` is a Mac's. It comes from a device and goes in a file
/// name, so only these two count.
fn is_mac(target: &str) -> bool {
    matches!(target, "aarch64-apple-darwin" | "x86_64-apple-darwin")
}

/// Where a version's files are: on the release, and in the cache.
struct Place {
    /// The release's download folder.
    files: String,
    /// The app's version, which the manifest must be for.
    version: String,
    /// The cache's folder for all versions.
    cache: PathBuf,
}

impl Place {
    fn here(app: &AppHandle) -> Option<Self> {
        let version = app.package_info().version.to_string();
        Some(Self {
            files: updater::release_files(app, &version)?,
            cache: app.path().app_cache_dir().ok()?.join(FOLDER),
            version,
        })
    }

    /// The release's manifest for the Mac `target` with its signature, and
    /// what it lists, once one of `keys` is shown to have signed it for this
    /// version. The cache is tried first, and checked the same way.
    async fn release(
        &self,
        target: &str,
        keys: &[&str],
    ) -> Result<(SignedRelease, Manifest), String> {
        let name = fleet::mac_manifest(target);
        let signature_name = format!("{name}.sig");
        let dir = self.cache.join(&self.version);
        let kept = || -> Option<SignedRelease> {
            Some(SignedRelease {
                manifest: std::fs::read_to_string(dir.join(&name)).ok()?,
                signature: std::fs::read_to_string(dir.join(&signature_name)).ok()?,
            })
        };
        if let Some(release) = kept()
            && let Ok(manifest) = self.checked(&release, keys)
        {
            return Ok((release, manifest));
        }
        let client = fleet_signature::client(fleet_signature::FETCH_TIMEOUT).map_err(words)?;
        let get = async |name: &str| {
            fleet_signature::text(&client, &self.files, name)
                .await
                .map_err(words)
        };
        let release = SignedRelease {
            manifest: get(&name).await?,
            signature: get(&signature_name).await?,
        };
        let manifest = self.checked(&release, keys)?;
        self.keep(&name, release.manifest.as_bytes())?;
        self.keep(&signature_name, release.signature.as_bytes())?;
        Ok((release, manifest))
    }

    /// Reads a manifest one of `keys` signed, and passes on its Mac builds.
    /// One for another version is refused, so an older release signed with
    /// the same key can't stand in for this one.
    fn checked(&self, release: &SignedRelease, keys: &[&str]) -> Result<Manifest, String> {
        let manifest = Manifest::signed(&release.manifest, &release.signature, keys)
            .map_err(|bad| format!("The release's list of maxd builds isn't usable: {bad}"))?;
        if manifest.version != self.version {
            return Err(format!(
                "The release's list of maxd builds is for version {}, not {}",
                manifest.version, self.version
            ));
        }
        fleet::publish_mac_builds(&manifest);
        Ok(manifest)
    }

    /// The `maxd` for `target`, from the cache or else the release, with
    /// the sha256 the signed manifest lists.
    async fn maxd(&self, target: &str, keys: &[&str]) -> Result<Option<Binary>, String> {
        let (release, manifest) = self.release(target, keys).await?;
        let Some(listed) = manifest.maxd(target) else {
            return Ok(None);
        };
        let name = format!("maxd-{target}");
        let path = self.cache.join(&self.version).join(&name);
        if !matches(&path, listed) {
            let client = fleet_signature::client(DOWNLOAD_TIMEOUT).map_err(words)?;
            let bytes = fleet_signature::bytes(&client, &self.files, &name)
                .await
                .map_err(words)?;
            self.keep(&name, &bytes)?;
            if !matches(&path, listed) {
                let _ = std::fs::remove_file(&path);
                return Err(format!(
                    "The release's maxd for {target} doesn't match the sum the release signed"
                ));
            }
            self.forget_others();
            tracing::info!(%target, version = %self.version, "fetched a Mac's maxd from the release");
        }
        Ok(Some(Binary {
            path,
            sha256: listed.to_ascii_lowercase(),
            release: Some(release),
        }))
    }

    /// Keeps `bytes` in the cache as `name`.
    fn keep(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let dir = self.cache.join(&self.version);
        std::fs::create_dir_all(&dir)
            .and_then(|()| write_atomic(&dir.join(name), bytes, Atomic::PRIVATE))
            .map_err(|error| format!("Couldn't keep {name}: {error}"))
    }

    /// Deletes what the cache keeps for other versions.
    fn forget_others(&self) {
        let Ok(entries) = std::fs::read_dir(&self.cache) else {
            return;
        };
        for entry in entries.flatten() {
            if entry.file_name() != self.version.as_str() {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}

/// Whether the file at `path` has the sha256 `listed`.
fn matches(path: &Path, listed: &str) -> bool {
    fleet::sha256_file(path).is_ok_and(|sum| sum.eq_ignore_ascii_case(listed))
}

fn words(error: reqwest::Error) -> String {
    format!("Couldn't fetch the Mac's maxd from the release: {error}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fleet_signature::tests::serve;

    /// A throwaway key, a manifest for version 0.2.0 and its signature by
    /// that key, made for tests alone.
    const KEY: &str = include_str!("../../../../crates/daemon/src/fleet/release/test-only/key.pub");
    const MANIFEST: &str =
        include_str!("../../../../crates/daemon/src/fleet/release/test-only/maxd-release.json");
    const SIGNATURE: &str =
        include_str!("../../../../crates/daemon/src/fleet/release/test-only/maxd-release.json.sig");

    /// What the manifest's sum for an Apple silicon Mac is of.
    const MAC: &str = "aarch64-apple-darwin";
    const MAC_MAXD: &str = "test-only maxd aarch64-apple-darwin";

    /// The names the release gives that Mac's manifest and its signature.
    const MAC_MANIFEST: &str = "maxd-release-aarch64-apple-darwin.json";
    const MAC_SIGNATURE: &str = "maxd-release-aarch64-apple-darwin.json.sig";

    struct Cache(PathBuf);

    impl Drop for Cache {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn place(files: String, version: &str) -> (Cache, Place) {
        let unique = maxhq_protocol::ids::IdempotencyKey::generate().0;
        let cache = std::env::temp_dir().join(format!("maxhq-mac-maxd-{unique}"));
        let place = Place {
            files,
            version: version.to_owned(),
            cache: cache.clone(),
        };
        (Cache(cache), place)
    }

    #[tokio::test]
    async fn a_macs_maxd_comes_from_the_signed_release_and_stays() {
        let files = serve(&[
            (MAC_MANIFEST, MANIFEST),
            (MAC_SIGNATURE, SIGNATURE),
            ("maxd-aarch64-apple-darwin", MAC_MAXD),
            // The Intel Mac's list, which here leaves its maxd out.
            ("maxd-release-x86_64-apple-darwin.json", MANIFEST),
            ("maxd-release-x86_64-apple-darwin.json.sig", SIGNATURE),
            // The Windows and Linux apps' list, which no Mac is looked up in.
            (fleet::RELEASE_MANIFEST, "another list"),
            (fleet::RELEASE_SIGNATURE, "its signature"),
        ]);
        let (cache, place) = place(files, "0.2.0");
        std::fs::create_dir_all(cache.0.join("0.1.0")).unwrap();
        let found = place.maxd(MAC, &[KEY]).await.unwrap().unwrap();
        assert_eq!(std::fs::read_to_string(&found.path).unwrap(), MAC_MAXD);
        assert_eq!(found.sha256, fleet::sha256_file(&found.path).unwrap());
        assert_eq!(found.release.as_ref().unwrap().manifest, MANIFEST);
        assert!(!cache.0.join("0.1.0").exists(), "an older version's goes");
        // A list that leaves a Mac's maxd out has none for it.
        assert_eq!(place.maxd("x86_64-apple-darwin", &[KEY]).await, Ok(None));

        // Offline it comes from the cache, checked again.
        let offline = Place {
            files: serve(&[]),
            version: place.version.clone(),
            cache: place.cache.clone(),
        };
        assert_eq!(offline.maxd(MAC, &[KEY]).await, Ok(Some(found.clone())));
        std::fs::write(&found.path, "something else").unwrap();
        assert!(offline.maxd(MAC, &[KEY]).await.is_err());
    }

    #[tokio::test]
    async fn one_the_release_didnt_sign_or_publish_is_refused() {
        let swapped = serve(&[
            (MAC_MANIFEST, MANIFEST),
            (MAC_SIGNATURE, SIGNATURE),
            ("maxd-aarch64-apple-darwin", "another maxd"),
        ]);
        let (cache, place_) = place(swapped, "0.2.0");
        let error = place_.maxd(MAC, &[KEY]).await.unwrap_err();
        assert!(error.contains("doesn't match the sum"), "{error}");
        assert!(!cache.0.join("0.2.0/maxd-aarch64-apple-darwin").exists());

        // Signed by another key than the release's.
        let error = place_.maxd(MAC, release_keys()).await.unwrap_err();
        assert!(error.contains("isn't usable"), "{error}");

        // A release from before Macs had a list of their own.
        let error = place_
            .maxd("x86_64-apple-darwin", &[KEY])
            .await
            .unwrap_err();
        assert!(error.contains("404"), "{error}");

        // A real release, but not this app's version.
        let (_cache, newer) = place(place_.files.clone(), "0.3.0");
        let error = newer.maxd(MAC, &[KEY]).await.unwrap_err();
        assert!(error.contains("version 0.2.0, not 0.3.0"), "{error}");
    }

    #[test]
    fn only_a_macs_target_is_fetched() {
        assert!(is_mac("aarch64-apple-darwin") && is_mac("x86_64-apple-darwin"));
        for other in ["x86_64-unknown-linux-musl", "../../x-apple-darwin", ""] {
            assert!(!is_mac(other), "{other}");
        }
    }
}
