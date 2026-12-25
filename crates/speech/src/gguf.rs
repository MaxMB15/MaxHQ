// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a model file says about itself. A GGUF file starts with its
//! metadata, so a file is recognized without loading it, or refused with a
//! reason you can act on. The engine still has the last word when it loads
//! the file.

use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use thiserror::Error;

/// The most text one value may hold. Model names are far shorter.
const MOST_TEXT: u64 = 1 << 20;
/// The most values a file may name. Real ones have fewer than 200.
const MOST_VALUES: u64 = 10_000;
/// The most items a list may hold. A tokenizer has up to a few hundred
/// thousand.
const MOST_ITEMS: u64 = 10_000_000;

/// The kinds of model the engine runs that hear speech and write none of
/// it down: who speaks, whether somebody does, and in which language.
const WITHOUT_TEXT: [&str; 6] = [
    "silero_vad",
    "smart_turn",
    "sava",
    "sortformer",
    "nemotron3_diar",
    "ecapa_tdnn",
];

/// What a speech model's file says.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct About {
    /// The model's name, when it gives one.
    pub name: Option<String>,
    /// The languages it knows, as codes such as `en`. Empty when it
    /// doesn't say.
    pub languages: Vec<String>,
}

/// Why a file isn't a speech model.
#[derive(Debug, Error)]
pub enum NotSpeech {
    /// It isn't a GGUF file.
    #[error("This isn't a GGUF file.")]
    NotGguf,
    /// It's a GGUF file of another kind of model.
    #[error("{0} is a GGUF file, but not a speech model this engine can run.")]
    Other(String),
    /// It couldn't be read.
    #[error("Couldn't read the file: {0}")]
    Unreadable(#[from] io::Error),
}

/// Reads what the file at `path` says about itself.
pub fn read(path: &Path) -> Result<About, NotSpeech> {
    let mut from = BufReader::new(File::open(path)?);
    let mut magic = [0u8; 4];
    if from.read_exact(&mut magic).is_err() || &magic != b"GGUF" {
        return Err(NotSpeech::NotGguf);
    }
    let version = u32_of(&mut from)?;
    if !(2..=3).contains(&version) {
        return Err(NotSpeech::NotGguf);
    }
    let _tensors = u64_of(&mut from)?;
    let values = u64_of(&mut from)?;
    if values > MOST_VALUES {
        return Err(NotSpeech::NotGguf);
    }
    let mut about = About::default();
    let mut kind = None;
    let mut speech = false;
    for _ in 0..values {
        let key = text_of(&mut from)?;
        // Every model this engine runs has settings named `stt.`.
        speech |= key.starts_with("stt.");
        match (key.as_str(), value_of(&mut from)?) {
            ("general.architecture", Value::Text(text)) => kind = Some(text),
            ("general.name", Value::Text(text)) => about.name = Some(text),
            ("general.languages", Value::Texts(texts)) => about.languages = texts,
            _ => {}
        }
    }
    let writes = kind
        .as_deref()
        .is_some_and(|kind| !WITHOUT_TEXT.contains(&kind));
    if speech && writes {
        Ok(about)
    } else {
        let name = about.name.or(kind).unwrap_or_else(|| "This".to_owned());
        Err(NotSpeech::Other(name))
    }
}

/// A value this reader keeps. It steps over the others.
enum Value {
    Text(String),
    Texts(Vec<String>),
    Other,
}

const TEXT: u32 = 8;
const LIST: u32 = 9;

/// The bytes a number of this type takes.
fn size_of_number(kind: u32) -> io::Result<u64> {
    match kind {
        0 | 1 | 7 => Ok(1),
        2 | 3 => Ok(2),
        4..=6 => Ok(4),
        10..=12 => Ok(8),
        _ => Err(broken()),
    }
}

fn value_of(from: &mut (impl Read + Seek)) -> io::Result<Value> {
    match u32_of(from)? {
        TEXT => Ok(Value::Text(text_of(from)?)),
        LIST => {
            let kind = u32_of(from)?;
            let count = u64_of(from)?;
            if count > MOST_ITEMS {
                return Err(broken());
            }
            if kind != TEXT {
                skip(from, count * size_of_number(kind)?)?;
                return Ok(Value::Other);
            }
            // A short list is worth keeping. A long one is the tokenizer.
            if count <= 200 {
                return (0..count)
                    .map(|_| text_of(from))
                    .collect::<io::Result<_>>()
                    .map(Value::Texts);
            }
            for _ in 0..count {
                let length = u64_of(from)?;
                skip(from, length)?;
            }
            Ok(Value::Other)
        }
        kind => {
            skip(from, size_of_number(kind)?)?;
            Ok(Value::Other)
        }
    }
}

fn skip(from: &mut impl Seek, bytes: u64) -> io::Result<()> {
    let bytes = i64::try_from(bytes).map_err(|_| broken())?;
    from.seek(SeekFrom::Current(bytes)).map(drop)
}

fn text_of(from: &mut impl Read) -> io::Result<String> {
    let length = u64_of(from)?;
    if length > MOST_TEXT {
        return Err(broken());
    }
    let mut bytes = vec![0u8; length as usize];
    from.read_exact(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn u32_of(from: &mut impl Read) -> io::Result<u32> {
    let mut bytes = [0u8; 4];
    from.read_exact(&mut bytes)?;
    Ok(u32::from_le_bytes(bytes))
}

fn u64_of(from: &mut impl Read) -> io::Result<u64> {
    let mut bytes = [0u8; 8];
    from.read_exact(&mut bytes)?;
    Ok(u64::from_le_bytes(bytes))
}

fn broken() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "its header is broken")
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::testing::Scratch;

    fn text(out: &mut Vec<u8>, text: &str) {
        out.extend((text.len() as u64).to_le_bytes());
        out.extend(text.as_bytes());
    }

    /// A GGUF header with these texts, a list of `languages`, and a long
    /// list as a tokenizer has.
    pub fn header(texts: &[(&str, &str)], languages: &[&str]) -> Vec<u8> {
        let mut out = b"GGUF".to_vec();
        out.extend(3u32.to_le_bytes());
        out.extend(0u64.to_le_bytes());
        out.extend((texts.len() as u64 + 3).to_le_bytes());
        text(&mut out, "tokenizer.ggml.tokens");
        out.extend(LIST.to_le_bytes());
        out.extend(TEXT.to_le_bytes());
        out.extend(1_000u64.to_le_bytes());
        for n in 0..1_000 {
            text(&mut out, &format!("t{n}"));
        }
        text(&mut out, "general.file_type");
        out.extend(4u32.to_le_bytes());
        out.extend(7u32.to_le_bytes());
        for (key, value) in texts {
            text(&mut out, key);
            out.extend(TEXT.to_le_bytes());
            text(&mut out, value);
        }
        text(&mut out, "general.languages");
        out.extend(LIST.to_le_bytes());
        out.extend(TEXT.to_le_bytes());
        out.extend((languages.len() as u64).to_le_bytes());
        for language in languages {
            text(&mut out, language);
        }
        out
    }

    fn read_bytes(bytes: &[u8]) -> Result<About, NotSpeech> {
        let dir = Scratch::new();
        let path = dir.path().join("model.gguf");
        std::fs::write(&path, bytes).unwrap();
        read(&path)
    }

    #[test]
    fn a_speech_model_gives_its_name_and_languages() {
        let bytes = header(
            &[
                ("general.architecture", "parakeet"),
                ("general.name", "Parakeet Unified EN 0.6B"),
                ("stt.variant", "unified-en-0.6b"),
            ],
            &["en"],
        );
        assert_eq!(
            read_bytes(&bytes).unwrap(),
            About {
                name: Some("Parakeet Unified EN 0.6B".into()),
                languages: vec!["en".into()],
            }
        );
    }

    #[test]
    fn other_files_are_refused_with_the_reason() {
        let chat = header(
            &[
                ("general.architecture", "qwen3"),
                ("general.name", "Qwen3 8B"),
            ],
            &["en"],
        );
        let refused = read_bytes(&chat).unwrap_err().to_string();
        assert!(refused.starts_with("Qwen3 8B is a GGUF file"), "{refused}");
        let voice = header(
            &[
                ("general.architecture", "silero_vad"),
                ("stt.variant", "v6"),
            ],
            &[],
        );
        assert!(matches!(read_bytes(&voice), Err(NotSpeech::Other(_))));
        assert!(matches!(read_bytes(b"ID3 song"), Err(NotSpeech::NotGguf)));
        assert!(matches!(read_bytes(b""), Err(NotSpeech::NotGguf)));
    }

    #[test]
    fn a_broken_header_is_an_error_and_never_a_huge_read() {
        let whole = header(&[("general.architecture", "parakeet")], &["en"]);
        for cut in [5, 20, 30, whole.len() - 1] {
            assert!(read_bytes(&whole[..cut]).is_err(), "cut at {cut}");
        }
        let mut long = whole[..24].to_vec();
        long.extend(u64::MAX.to_le_bytes());
        assert!(read_bytes(&long).is_err());
    }
}
