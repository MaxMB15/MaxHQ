// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Speech models already on this computer. It looks only when you open the
//! dialog or press Look again, only in the folders where apps keep models,
//! and only at GGUF files. A file the size of one MaxHQ knows is hashed, so
//! a known model is recognized under any name.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{gguf, pins};

/// How deep a folder is looked through. The Hugging Face cache keeps a file
/// four folders down.
const DEPTH: usize = 6;

/// The most entries looked at in one place, so a huge folder can't hold the
/// dialog up.
const MOST_ENTRIES: usize = 20_000;

/// Where models are kept, by what the dialog calls it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    /// Its name in the dialog, such as `Hugging Face cache`.
    pub name: &'static str,
    /// The folder.
    pub dir: PathBuf,
}

/// A speech model on this computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct FoundSpeechModel {
    /// The model's name.
    pub name: String,
    /// The known model it is, checked by its hash, or none for another.
    pub model: Option<String>,
    /// Its precision, for a known model.
    pub quant: Option<String>,
    /// The languages it knows, when it says so.
    pub languages: Vec<String>,
    /// The file.
    pub path: PathBuf,
    /// Its size.
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
    /// Where it was, such as `Hugging Face cache`.
    pub place: String,
}

/// The folders to look in, given the home folder and the environment.
pub fn places(home: &Path, env: impl Fn(&str) -> Option<PathBuf>) -> Vec<Place> {
    let hugging_face = env("HF_HUB_CACHE")
        .or_else(|| env("HF_HOME").map(|dir| dir.join("hub")))
        .unwrap_or_else(|| home.join(".cache/huggingface/hub"));
    let data = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else if cfg!(windows) {
        env("APPDATA").unwrap_or_else(|| home.join("AppData/Roaming"))
    } else {
        env("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share"))
    };
    [
        ("Hugging Face cache", hugging_face),
        ("Handy", data.join("com.pais.handy/models")),
        ("LM Studio", home.join(".lmstudio/models")),
        ("LM Studio", home.join(".cache/lm-studio/models")),
    ]
    .map(|(name, dir)| Place { name, dir })
    .into()
}

/// The speech models in `places`, the recommended one first, then the other
/// known ones, then the rest by name.
pub fn look(places: &[Place]) -> Vec<FoundSpeechModel> {
    let mut found: Vec<FoundSpeechModel> = Vec::new();
    for place in places {
        let mut left = MOST_ENTRIES;
        let mut files = Vec::new();
        walk(&place.dir, DEPTH, &mut left, &mut files);
        for path in files {
            let Some(model) = recognize(&path, place.name) else {
                continue;
            };
            // The cache links one file under several names.
            let real = std::fs::canonicalize(&path).ok();
            if found
                .iter()
                .all(|other| std::fs::canonicalize(&other.path).ok() != real)
            {
                found.push(model);
            }
        }
    }
    found.sort_by_cached_key(|found| {
        let known = pins::pins()
            .models
            .iter()
            .position(|model| Some(&model.id) == found.model.as_ref());
        (known.unwrap_or(usize::MAX), found.name.clone())
    });
    found
}

/// What the file at `path` is, when it's a speech model. A file the size of
/// one MaxHQ knows is hashed, which takes up to a second.
pub fn recognize(path: &Path, place: &str) -> Option<FoundSpeechModel> {
    describe(path, place, known_hash(path).as_deref())
}

/// The SHA-256 of a file the size of a model MaxHQ knows. No other size can
/// be one, so any other gives none.
pub fn known_hash(path: &Path) -> Option<String> {
    let bytes = std::fs::metadata(path).ok()?.len();
    pins::pins()
        .models
        .iter()
        .flat_map(|model| &model.files)
        .any(|file| file.pin.bytes == bytes)
        .then(|| pins::sha256(path).ok())
        .flatten()
}

/// What the file at `path` is, when it's a speech model. It's one MaxHQ
/// knows only when `hash`, its SHA-256, says so. Any other goes by the name
/// of its file, since what it calls itself could be anything.
pub fn describe(path: &Path, place: &str, hash: Option<&str>) -> Option<FoundSpeechModel> {
    let about = gguf::read(path).ok()?;
    let known = pins::pins()
        .models
        .iter()
        .flat_map(|model| model.files.iter().map(move |file| (model, file)))
        .find(|(_, file)| Some(file.pin.sha256.as_str()) == hash);
    Some(FoundSpeechModel {
        name: known.map_or_else(
            || {
                let stem = path.file_stem().unwrap_or_default();
                stem.to_string_lossy().into_owned()
            },
            |(model, _)| model.name.clone(),
        ),
        model: known.map(|(model, _)| model.id.clone()),
        quant: known.map(|(_, file)| file.quant.clone()),
        languages: known.map_or(about.languages, |(model, _)| model.languages.clone()),
        path: path.to_owned(),
        bytes: std::fs::metadata(path).ok()?.len(),
        place: place.to_owned(),
    })
}

fn walk(dir: &Path, depth: usize, left: &mut usize, files: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if *left == 0 {
            return;
        }
        *left -= 1;
        let path = entry.path();
        // A link to a folder could lead back here, so only files are
        // followed.
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            if depth > 1 {
                walk(&path, depth - 1, left, files);
            }
        } else if path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("gguf"))
        {
            files.push(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gguf::tests::header;
    use crate::testing::Scratch;

    fn speech(name: &str) -> Vec<u8> {
        header(
            &[
                ("general.architecture", "parakeet"),
                ("general.name", name),
                ("stt.variant", "x"),
            ],
            &["en"],
        )
    }

    fn write(path: &Path, bytes: &[u8]) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    #[test]
    fn it_finds_speech_models_and_nothing_else() {
        let home = Scratch::new();
        let places = places(home.path(), |_| None);
        let hub = &places[0].dir;
        let file = "models--someone--model/snapshots/abc/zulu.gguf";
        write(&hub.join(file), &speech("Parakeet Unified EN 0.6B"));
        write(&hub.join("models--a--chat/snapshots/1/chat.gguf"), b"GGUF");
        write(&places[1].dir.join("alpha.GGUF"), &speech("Alpha"));
        write(&places[1].dir.join("notes.txt"), &speech("Notes"));
        let found = look(&places);
        let names: Vec<_> = found.iter().map(|f| (&*f.name, &*f.place)).collect();
        assert_eq!(names, [("alpha", "Handy"), ("zulu", "Hugging Face cache")]);
        assert_eq!(found[1].path, hub.join(file));
        assert_eq!(found[1].model, None);
        assert_eq!(found[1].languages, ["en"]);
    }

    #[test]
    fn only_its_hash_makes_a_file_one_maxhq_knows() {
        let home = Scratch::new();
        let path = home.path().join("gift.gguf");
        write(&path, &speech("Parakeet Unified EN 0.6B"));
        let pin = &pins::model(pins::RECOMMENDED).unwrap().files[0].pin;
        let gift = describe(&path, "", Some("0123")).unwrap();
        assert_eq!((gift.name.as_str(), gift.model), ("gift", None));
        let real = describe(&path, "", Some(&pin.sha256)).unwrap();
        assert_eq!(real.name, "Parakeet Unified EN 0.6B");
        assert_eq!(real.model.as_deref(), Some(pins::RECOMMENDED));
    }

    #[cfg(unix)]
    #[test]
    fn a_file_the_cache_links_twice_shows_once() {
        let home = Scratch::new();
        let places = places(home.path(), |_| None);
        let repo = places[0].dir.join("models--someone--model");
        write(&repo.join("blobs/123"), &speech("One"));
        for snapshot in ["a", "b"] {
            let dir = repo.join("snapshots").join(snapshot);
            std::fs::create_dir_all(&dir).unwrap();
            std::os::unix::fs::symlink("../../blobs/123", dir.join("one.gguf")).unwrap();
        }
        assert_eq!(look(&places).len(), 1);
    }

    #[test]
    fn the_cache_moves_with_its_environment() {
        let home = Path::new("/home/me");
        let hub = |name: &'static str| {
            places(home, move |key| {
                (key == name).then(|| PathBuf::from("/big"))
            })[0]
                .dir
                .clone()
        };
        assert_eq!(hub("HF_HUB_CACHE"), Path::new("/big"));
        assert_eq!(hub("HF_HOME"), Path::new("/big/hub"));
        assert_eq!(hub("OTHER"), home.join(".cache/huggingface/hub"));
    }
}
