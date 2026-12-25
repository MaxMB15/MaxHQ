// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What speech to text downloads: the engine for this computer, the voice
//! detection model and the speech models MaxHQ knows, each at a pinned
//! release or commit with its size and SHA-256. A model already on this
//! computer is recognized by the same hashes.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::sync::LazyLock;

use serde::Deserialize;
use sha2::{Digest, Sha256};

/// The engine's own library, which loads the others beside it.
pub const ENGINE_LIBRARY: &str = if cfg!(windows) {
    "transcribe.dll"
} else if cfg!(target_os = "macos") {
    "libtranscribe.dylib"
} else {
    "libtranscribe.so"
};

/// The model MaxHQ recommends, which knows English only.
pub const RECOMMENDED: &str = "parakeet-unified-en-0.6b";

/// The model for the languages the recommended one doesn't know.
pub const MULTILINGUAL: &str = "nemotron-labs-unified-asr-0.6b";

/// Everything pinned.
#[derive(Debug, Deserialize)]
pub struct Pins {
    /// The engine.
    pub engine: Engine,
    /// The voice detection model.
    pub voice: Pin,
    /// The speech models.
    pub models: Vec<Model>,
}

/// One file to download.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Pin {
    /// Where it comes from.
    pub url: String,
    /// Its size.
    pub bytes: u64,
    /// Its SHA-256, in lowercase hex.
    pub sha256: String,
}

impl Pin {
    /// Its file name.
    pub fn name(&self) -> &str {
        self.url.rsplit('/').next().unwrap_or(&self.url)
    }
}

/// The engine's release.
#[derive(Debug, Deserialize)]
pub struct Engine {
    /// Its version.
    pub version: String,
    /// Its builds, one per kind of computer.
    pub builds: Vec<Build>,
}

/// The engine for one kind of computer.
#[derive(Debug, Deserialize)]
pub struct Build {
    /// The computer, as a Rust target.
    pub target: String,
    /// The archive it comes in.
    pub archive: Pin,
    /// The libraries in it.
    pub libraries: Vec<Library>,
}

/// One of the engine's libraries.
#[derive(Debug, Deserialize)]
pub struct Library {
    /// Its file name.
    pub name: String,
    /// Its SHA-256, in lowercase hex.
    pub sha256: String,
}

/// A speech model.
#[derive(Debug, Deserialize)]
pub struct Model {
    /// Its name in this list.
    pub id: String,
    /// Its name as its maker writes it.
    pub name: String,
    /// Who made it.
    pub maker: String,
    /// Its license's name.
    pub license: String,
    /// Where the license is.
    pub license_url: String,
    /// The languages it knows, as codes such as `en`.
    pub languages: Vec<String>,
    /// Its files, the one MaxHQ downloads first. The others are the same
    /// model at another precision, which you may have already.
    pub files: Vec<File>,
}

/// One file of a speech model.
#[derive(Debug, Deserialize)]
pub struct File {
    /// The file.
    #[serde(flatten)]
    pub pin: Pin,
    /// Its precision, such as `Q8_0`.
    pub quant: String,
}

/// Everything pinned.
pub fn pins() -> &'static Pins {
    static PINS: LazyLock<Pins> = LazyLock::new(|| {
        serde_json::from_str(include_str!("pins.json")).expect("a test reads the shipped pins")
    });
    &PINS
}

/// The engine for this computer, or none where it has no build.
pub fn engine() -> Option<&'static Build> {
    build_for(std::env::consts::OS, std::env::consts::ARCH)
}

fn build_for(os: &str, arch: &str) -> Option<&'static Build> {
    let system = match os {
        "macos" => "apple-darwin",
        "windows" => "pc-windows-msvc",
        "linux" => "unknown-linux-gnu",
        _ => return None,
    };
    let target = format!("{arch}-{system}");
    pins()
        .engine
        .builds
        .iter()
        .find(|build| build.target == target)
}

/// The model called `id`.
pub fn model(id: &str) -> Option<&'static Model> {
    pins().models.iter().find(|model| model.id == id)
}

impl Build {
    /// Checks that `dir` holds exactly these libraries. The engine loads
    /// every backend it finds there, so one more is refused as well.
    pub fn check(&self, dir: &Path) -> Result<(), String> {
        let altered =
            |name: &str| format!("the speech engine's {name} isn't the one MaxHQ installed");
        let mut left: BTreeMap<&str, &str> = self
            .libraries
            .iter()
            .map(|library| (library.name.as_str(), library.sha256.as_str()))
            .collect();
        let entries =
            std::fs::read_dir(dir).map_err(|_| "the speech engine isn't installed".to_owned())?;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let expected = left.remove(name.as_str()).ok_or_else(|| altered(&name))?;
            let found = sha256(&entry.path()).map_err(|err| format!("{name}: {err}"))?;
            if found != expected {
                return Err(altered(&name));
            }
        }
        match left.keys().next() {
            Some(name) => Err(format!("the speech engine's {name} is missing")),
            None => Ok(()),
        }
    }
}

/// A file's SHA-256, in lowercase hex.
pub fn sha256(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        match file.read(&mut buffer)? {
            0 => return Ok(format!("{:x}", hash.finalize())),
            n => hash.update(&buffer[..n]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::Scratch;

    fn hex(text: &str) -> bool {
        text.len() == 64
            && text
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }

    #[test]
    fn everything_pinned_can_be_checked() {
        let pins = pins();
        let files = pins
            .models
            .iter()
            .flat_map(|model| model.files.iter().map(|file| &file.pin))
            .chain(pins.engine.builds.iter().map(|build| &build.archive))
            .chain([&pins.voice]);
        for pin in files {
            assert!(pin.url.starts_with("https://"), "{}", pin.url);
            assert!(hex(&pin.sha256), "{}", pin.url);
            assert!(pin.bytes > 0, "{}", pin.url);
            // A branch could change under the hash.
            assert!(!pin.url.contains("/main/"), "{}", pin.url);
        }
        for build in &pins.engine.builds {
            assert!(build.archive.url.contains(&pins.engine.version));
            assert!(build.libraries.iter().all(|library| hex(&library.sha256)));
        }
        let english = model(RECOMMENDED).unwrap();
        assert_eq!(english.languages, ["en"]);
        let many = model(MULTILINGUAL).unwrap();
        for language in ["en", "nl", "de", "fr", "es"] {
            assert!(many.languages.iter().any(|known| known == language));
        }
    }

    #[test]
    fn each_kind_of_computer_gets_its_own_engine() {
        for (os, arch, library) in [
            ("macos", "aarch64", "libtranscribe.dylib"),
            ("linux", "x86_64", "libtranscribe.so"),
            ("linux", "aarch64", "libtranscribe.so"),
            ("windows", "x86_64", "transcribe.dll"),
        ] {
            let build = build_for(os, arch).unwrap();
            assert!(build.libraries.iter().any(|found| found.name == library));
        }
        // On the processor alone, a sentence would take longer to write
        // down than to say, so an Intel Mac has none.
        assert!(build_for("macos", "x86_64").is_none());
        assert!(build_for("windows", "aarch64").is_none());
        assert!(build_for("ios", "aarch64").is_none());
    }

    #[test]
    fn an_engine_with_a_changed_missing_or_added_library_is_refused() {
        let dir = Scratch::new();
        let build = Build {
            target: String::new(),
            archive: pins().voice.clone(),
            libraries: ["a.so", "b.so"]
                .map(|name| Library {
                    name: name.to_owned(),
                    sha256: format!("{:x}", Sha256::digest(name)),
                })
                .into(),
        };
        let write = |name: &str, text: &str| std::fs::write(dir.path().join(name), text).unwrap();
        write("a.so", "a.so");
        assert!(build
            .check(dir.path())
            .unwrap_err()
            .contains("b.so is missing"));
        write("b.so", "b.so");
        assert_eq!(build.check(dir.path()), Ok(()));
        write("c.so", "c.so");
        assert!(build.check(dir.path()).unwrap_err().contains("c.so"));
        std::fs::remove_file(dir.path().join("c.so")).unwrap();
        write("a.so", "something else");
        assert!(build.check(dir.path()).unwrap_err().contains("a.so"));
        assert!(build.check(&dir.path().join("none")).is_err());
    }
}
