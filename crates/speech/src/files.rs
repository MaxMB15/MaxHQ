// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What speech to text keeps on this computer, under one folder: the
//! engine, the voice detection model and the speech model when MaxHQ
//! downloaded it. A model you had already stays where it is and is only
//! read, and nothing here ever deletes a file outside this folder.
//!
//! The Mac app carries the engine and the voice detection model itself,
//! signed with the rest of it, since macOS lets a signed program load only
//! libraries its own team signed. There only the speech model downloads.

use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use maxhq_fetch::{fetch, have, room, Wanted};

use crate::pins::{self, Build, Pin};
use crate::wire::Load;

/// The folder under the home folder.
pub const DIR: &str = ".local/share/maxhq/speech";

/// The engine and the voice detection model an app carries.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bundled {
    /// The folder with the engine's libraries.
    pub engine: PathBuf,
    /// The voice detection model's file.
    pub voice: PathBuf,
}

impl Bundled {
    /// What the Mac app that `program` is in carries, where
    /// `package-macos.sh` puts it. None in a dev build and on other
    /// systems, which download it.
    pub fn beside(program: &Path) -> Option<Self> {
        let contents = program.parent()?.parent()?;
        let bundled = Self {
            engine: contents.join("Frameworks"),
            voice: contents
                .join("Resources/speech")
                .join(pins::pins().voice.name()),
        };
        let whole = bundled.engine.join(pins::ENGINE_LIBRARY).is_file() && bundled.voice.is_file();
        (cfg!(target_os = "macos") && whole).then_some(bundled)
    }
}

/// The folder speech to text keeps its files in.
#[derive(Clone, Debug)]
pub struct Files {
    root: PathBuf,
    bundled: Option<Bundled>,
}

/// How far a download is: the bytes so far and in all.
pub type Progress<'a> = &'a (dyn Fn(u64, u64) + Send + Sync);

impl Files {
    /// Keeps files under `root`, except what the app carries.
    pub fn new(root: PathBuf, bundled: Option<Bundled>) -> Self {
        Self { root, bundled }
    }

    /// The engine's folder. A downloaded one has a folder per version, so
    /// an update never writes over libraries a helper has loaded.
    pub fn engine(&self) -> PathBuf {
        match &self.bundled {
            Some(bundled) => bundled.engine.clone(),
            None => self.root.join("engine").join(&pins::pins().engine.version),
        }
    }

    fn voice(&self) -> PathBuf {
        match &self.bundled {
            Some(bundled) => bundled.voice.clone(),
            None => self.root.join(pins::pins().voice.name()),
        }
    }

    /// The folder downloaded models are in.
    pub fn models(&self) -> PathBuf {
        self.root.join("models")
    }

    /// Where a downloaded model goes.
    pub fn model(&self, pin: &Pin) -> PathBuf {
        self.models().join(pin.name())
    }

    /// Whether MaxHQ downloaded the file at `path`, so it may delete it.
    pub fn owns(&self, path: &Path) -> bool {
        path.starts_with(&self.root)
    }

    /// What the helper loads to run the model at `model`.
    pub fn load(&self, model: &Path) -> Load {
        Load {
            engine: self.engine(),
            model: model.to_owned(),
            voice: self.voice(),
        }
    }

    /// Whether the engine is there and whole. One that lost a library to a
    /// virus scanner, or gained one, counts as missing and downloads again.
    /// macOS checks the one an app carries.
    fn has_engine(&self, build: &Build) -> bool {
        match &self.bundled {
            Some(bundled) => bundled.engine.is_dir(),
            None => match build.check(&self.engine()) {
                Ok(()) => true,
                Err(reason) => {
                    if self.engine().exists() {
                        tracing::warn!(reason, "getting the speech engine again");
                    }
                    false
                }
            },
        }
    }

    /// Whether the voice detection model is there and whole.
    fn has_voice(&self) -> bool {
        let voice = self.voice();
        match &self.bundled {
            Some(_) => voice.is_file(),
            None => pins::sha256(&voice).is_ok_and(|hash| hash == pins::pins().voice.sha256),
        }
    }

    /// The downloads still needed to run `model`, or a model already here
    /// for none.
    fn missing(&self, build: &Build, model: Option<&Pin>) -> Vec<Wanted> {
        let wanted = |pin: &Pin, path: PathBuf| Wanted {
            url: pin.url.clone(),
            path,
            size: pin.bytes,
            sha256: pin.sha256.clone(),
        };
        let mut missing = Vec::new();
        if !self.has_engine(build) {
            let archive = self.root.join(build.archive.name());
            missing.push(wanted(&build.archive, archive));
        }
        if !self.has_voice() {
            missing.push(wanted(&pins::pins().voice, self.voice()));
        }
        if let Some(pin) = model
            && !self.model(pin).is_file()
        {
            missing.push(wanted(pin, self.model(pin)));
        }
        missing
    }

    /// Whether anything is missing to run `model`, or a model already here
    /// for none.
    pub fn incomplete(&self, model: Option<&Pin>) -> bool {
        pins::engine().is_none_or(|build| !self.missing(build, model).is_empty())
    }

    /// The bytes still to download to run `model`, or a model already here
    /// for none.
    pub fn to_download(&self, model: Option<&Pin>) -> u64 {
        pins::engine().map_or(0, |build| {
            self.missing(build, model)
                .iter()
                .map(|wanted| wanted.size.saturating_sub(have(wanted)))
                .sum()
        })
    }

    /// Downloads what's missing to run `model`, or a model already here
    /// for none. What came before a failure or a pause is kept, and the
    /// next call carries on from it. Dropping the future pauses it.
    pub async fn install(
        &self,
        client: &reqwest::Client,
        model: Option<&Pin>,
        progress: Progress<'_>,
    ) -> Result<(), String> {
        let build = pins::engine().ok_or("There's no speech engine for this computer yet.")?;
        self.install_build(client, build, model, progress).await
    }

    async fn install_build(
        &self,
        client: &reqwest::Client,
        build: &Build,
        model: Option<&Pin>,
        progress: Progress<'_>,
    ) -> Result<(), String> {
        let missing = self.missing(build, model);
        let total = missing.iter().map(|wanted| wanted.size).sum();
        let free = maxhq_os::disk::free_space(existing(&self.root)).unwrap_or(u64::MAX);
        if let Some(largest) = missing.iter().max_by_key(|wanted| wanted.size) {
            room(free, largest, have(largest))?;
        }
        let done = AtomicU64::new(0);
        for wanted in &missing {
            let before = done.load(Ordering::Relaxed);
            let at = |now: u64, _: Option<u64>| progress(before + now, total);
            fetch(client, wanted, &at).await?;
            done.store(before + wanted.size, Ordering::Relaxed);
        }
        let archive = self.root.join(build.archive.name());
        if archive.is_file() {
            self.unpack(build, &archive)
                .map_err(|err| format!("Couldn't unpack the speech engine: {err}"))?;
        }
        Ok(())
    }

    /// Unpacks the engine's libraries out of `archive`, whose hash was
    /// checked, and then deletes it and every other version.
    fn unpack(&self, build: &Build, archive: &Path) -> io::Result<()> {
        let engines = self.root.join("engine");
        let fresh = engines.join("fresh");
        match std::fs::remove_dir_all(&fresh) {
            Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err),
            _ => std::fs::create_dir_all(&fresh)?,
        }
        let file = std::fs::File::open(archive)?;
        let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(file));
        for entry in tar.entries()? {
            let mut entry = entry?;
            // Only the name is used, so no entry can go outside the folder.
            let name = entry
                .path()?
                .file_name()
                .map(|name| name.to_string_lossy().into_owned());
            if let Some(library) = build
                .libraries
                .iter()
                .find(|library| Some(&library.name) == name.as_ref())
            {
                let mut bytes = Vec::new();
                entry.read_to_end(&mut bytes)?;
                std::fs::write(fresh.join(&library.name), bytes)?;
            }
        }
        build.check(&fresh).map_err(io::Error::other)?;
        // Nothing runs from another version by now: the helper that did
        // ended with the app that started it.
        for other in std::fs::read_dir(&engines)?.flatten() {
            if other.path() != fresh {
                let _ = std::fs::remove_dir_all(other.path());
            }
        }
        std::fs::rename(&fresh, self.engine())?;
        let _ = std::fs::remove_file(archive);
        Ok(())
    }

    /// Deletes everything speech to text downloaded.
    pub fn remove(&self) -> io::Result<()> {
        match std::fs::remove_dir_all(&self.root) {
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }
}

/// The nearest folder of `path` that exists, whose disk it'll be on.
fn existing(path: &Path) -> &Path {
    path.ancestors()
        .find(|dir| dir.is_dir())
        .unwrap_or(Path::new("/"))
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use sha2::{Digest, Sha256};

    use super::*;
    use crate::pins::Library;
    use crate::testing::Scratch;

    /// An archive of `files` as the engine's, with the build that pins it.
    fn archive(files: &[(&str, &str)]) -> (Build, Vec<u8>) {
        let mut tar = tar::Builder::new(Vec::new());
        for (name, text) in files {
            let mut header = tar::Header::new_gnu();
            header.set_size(text.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            tar.append_data(&mut header, format!("engine/{name}"), text.as_bytes())
                .unwrap();
        }
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(&tar.into_inner().unwrap()).unwrap();
        let bytes = gz.finish().unwrap();
        let build = Build {
            target: String::new(),
            archive: Pin {
                url: "https://example.com/engine.tar.gz".into(),
                bytes: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(&bytes)),
            },
            libraries: files
                .iter()
                .filter(|(name, _)| name.ends_with(".so"))
                .map(|(name, text)| Library {
                    name: (*name).into(),
                    sha256: format!("{:x}", Sha256::digest(text)),
                })
                .collect(),
        };
        (build, bytes)
    }

    #[test]
    fn the_engine_unpacks_to_its_libraries_and_replaces_older_ones() {
        let home = Scratch::new();
        let files = Files::new(home.path().join("speech"), None);
        let (build, bytes) = archive(&[("a.so", "a"), ("b.so", "b"), ("README", "hello")]);
        let old = files.root.join("engine/0.1.0");
        std::fs::create_dir_all(&old).unwrap();
        let path = files.root.join("engine.tar.gz");
        std::fs::write(&path, bytes).unwrap();
        files.unpack(&build, &path).unwrap();
        assert_eq!(build.check(&files.engine()), Ok(()));
        assert!(!path.exists() && !old.exists());
    }

    #[test]
    fn an_archive_without_a_library_installs_nothing() {
        let home = Scratch::new();
        let files = Files::new(home.path().join("speech"), None);
        let (mut build, bytes) = archive(&[("a.so", "a")]);
        build.libraries[0].name = "c.so".into();
        std::fs::create_dir_all(&files.root).unwrap();
        let path = files.root.join("engine.tar.gz");
        std::fs::write(&path, bytes).unwrap();
        let failed = files.unpack(&build, &path).unwrap_err().to_string();
        assert!(failed.contains("c.so is missing"), "{failed}");
        assert!(!files.engine().exists());
    }

    #[test]
    fn a_damaged_engine_downloads_again_and_unpacks_over_the_old_one() {
        let home = Scratch::new();
        let files = Files::new(home.path().join("speech"), None);
        let (build, bytes) = archive(&[("a.so", "a"), ("b.so", "b")]);
        let path = files.root.join(build.archive.name());
        std::fs::create_dir_all(&files.root).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        files.unpack(&build, &path).unwrap();
        assert!(files.has_engine(&build));
        for damage in ["lose", "change", "add"] {
            match damage {
                "lose" => std::fs::remove_file(files.engine().join("a.so")).unwrap(),
                "change" => std::fs::write(files.engine().join("a.so"), "x").unwrap(),
                _ => std::fs::write(files.engine().join("c.so"), "c").unwrap(),
            }
            let missing = files.missing(&build, None);
            assert!(missing.iter().any(|wanted| wanted.path == path), "{damage}");
            std::fs::write(&path, &bytes).unwrap();
            files.unpack(&build, &path).unwrap();
            assert!(files.has_engine(&build), "{damage}");
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_app_that_carries_the_engine_downloads_only_the_model() {
        let home = Scratch::new();
        let contents = home.path().join("MaxHQ.app/Contents");
        let program = contents.join("MacOS/maxhq-desktop");
        assert_eq!(Bundled::beside(&program), None, "a dev build");
        for (dir, name) in [
            ("Frameworks", pins::ENGINE_LIBRARY),
            ("Resources/speech", pins::pins().voice.name()),
        ] {
            std::fs::create_dir_all(contents.join(dir)).unwrap();
            std::fs::write(contents.join(dir).join(name), "signed").unwrap();
        }
        let bundled = Bundled::beside(&program);
        assert!(bundled.is_some());
        let files = Files::new(home.path().join("speech"), bundled);
        assert!(!files.incomplete(None));
        let pin = &pins::model(pins::RECOMMENDED).unwrap().files[0].pin;
        assert_eq!(files.to_download(Some(pin)), pin.bytes);
        // Removing the download leaves the app whole.
        files.remove().unwrap();
        assert!(files.engine().is_dir());
    }

    #[test]
    fn a_model_you_had_needs_no_download_and_is_never_deleted() {
        let home = Scratch::new();
        let files = Files::new(home.path().join("speech"), None);
        let yours = home.path().join("yours.gguf");
        std::fs::write(&yours, "model").unwrap();
        let pin = &pins::model(pins::RECOMMENDED).unwrap().files[0].pin;
        if pins::engine().is_some() {
            let with = files.to_download(Some(pin));
            assert_eq!(with - files.to_download(None), pin.bytes);
        }
        assert!(!files.owns(&yours));
        assert!(files.owns(&files.model(pin)));
        std::fs::create_dir_all(files.models()).unwrap();
        std::fs::write(files.model(pin), "downloaded").unwrap();
        files.remove().unwrap();
        files.remove().unwrap();
        assert!(!files.root.exists() && yours.exists());
    }
}
