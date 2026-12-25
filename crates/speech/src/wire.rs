// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the app and the `maxhq-speech` helper say to each other. The app
//! writes frames to the helper's stdin: a kind byte, the length as a
//! little-endian `u32` and that many bytes, which are an [`Ask`] as JSON or
//! audio. The helper answers with one [`Said`] as JSON per line on stdout,
//! and exits once its stdin closes.
//!
//! Audio is 16-bit little-endian mono at [`RATE`]. Only this crate speaks
//! this, on both ends, and they ship together, so it has no version of its
//! own.

use std::io::{self, Read, Write};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// The helper's file name, next to the app's own.
pub const BINARY: &str = "maxhq-speech";

/// Samples per second of the audio the helper takes.
pub const RATE: usize = 16_000;

/// The most one frame may hold, about half a minute of audio.
const MOST: usize = 1 << 20;

const ASK: u8 = 0;
const AUDIO: u8 = 1;

/// What to load.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Load {
    /// The folder with the engine's libraries.
    pub engine: PathBuf,
    /// The speech model's file.
    pub model: PathBuf,
    /// The voice detection model's file.
    pub voice: PathBuf,
}

/// What a recording wants.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Wants {
    /// Words to get right, the most important first, such as `kubectl` or
    /// a file's name.
    pub words: Vec<String>,
    /// The language spoken, such as `nl`, or none to leave it to the
    /// model.
    pub language: Option<String>,
    /// Say [`Said::Quiet`] once nobody has spoken for this long.
    pub quiet_after_ms: Option<u32>,
}

/// What the app asks of the helper.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "ask", rename_all = "snake_case")]
pub enum Ask {
    /// Load the engine and its models. The first thing asked, once.
    Load(Load),
    /// Run the model on a second of silence and say [`Said::Tried`].
    TryOut,
    /// Take the audio that follows as recording `run`.
    Start {
        /// The recording's number, which every answer about it repeats.
        run: u32,
        /// What it wants.
        wants: Wants,
    },
    /// The recording is over: say its final text.
    Finish,
    /// Forget the recording.
    Cancel,
}

/// One frame from the app.
#[derive(Clone, Debug, PartialEq)]
pub enum Frame {
    /// Something asked.
    Ask(Ask),
    /// Audio of the recording that's on.
    Audio(Vec<f32>),
}

/// What the model the helper loaded can do.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Loaded {
    /// The languages it knows, as codes such as `en`.
    pub languages: Vec<String>,
    /// Whether it gives words while you speak.
    pub live: bool,
    /// Whether it takes [`Wants::words`].
    pub takes_words: bool,
    /// What runs it, such as `MTL0` or `CPU`.
    pub runs_on: String,
}

/// What the helper says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "said", rename_all = "snake_case")]
pub enum Said {
    /// The model is loaded.
    Loaded(Loaded),
    /// It couldn't load, and the helper exits.
    CouldntLoad {
        /// Why, in words.
        reason: String,
    },
    /// The model ran.
    Tried,
    /// The model didn't run.
    CouldntTry {
        /// Why, in words.
        reason: String,
    },
    /// The recording's text so far.
    Text {
        /// The recording.
        run: u32,
        /// The words that won't change any more.
        settled: String,
        /// The words after them, which the final text may change.
        live: String,
    },
    /// Nobody has spoken for as long as the recording asked to be told.
    Quiet {
        /// The recording.
        run: u32,
    },
    /// The recording's final text, empty when nobody spoke.
    Done {
        /// The recording.
        run: u32,
        /// The text.
        text: String,
    },
    /// The recording failed.
    Failed {
        /// The recording.
        run: u32,
        /// Why, in words.
        reason: String,
    },
}

/// Writes an [`Ask`].
pub fn write_ask(to: &mut impl Write, ask: &Ask) -> io::Result<()> {
    write_frame(to, ASK, &serde_json::to_vec(ask)?)
}

/// Writes audio, in as many frames as it takes.
pub fn write_audio(to: &mut impl Write, samples: &[i16]) -> io::Result<()> {
    for piece in samples.chunks(MOST / 2) {
        let bytes: Vec<u8> = piece.iter().flat_map(|s| s.to_le_bytes()).collect();
        write_frame(to, AUDIO, &bytes)?;
    }
    Ok(())
}

fn write_frame(to: &mut impl Write, kind: u8, bytes: &[u8]) -> io::Result<()> {
    let length = u32::try_from(bytes.len())
        .ok()
        .filter(|length| *length as usize <= MOST)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "the frame is too long"))?;
    to.write_all(&[kind])?;
    to.write_all(&length.to_le_bytes())?;
    to.write_all(bytes)?;
    to.flush()
}

/// Reads the next frame, or none once the app closed its end.
pub fn read_frame(from: &mut impl Read) -> io::Result<Option<Frame>> {
    let bad = |what: &str| io::Error::new(io::ErrorKind::InvalidData, what.to_owned());
    let mut head = [0u8; 5];
    let mut got = 0;
    while got < head.len() {
        match from.read(&mut head[got..])? {
            0 if got == 0 => return Ok(None),
            0 => return Err(io::ErrorKind::UnexpectedEof.into()),
            n => got += n,
        }
    }
    let [kind, length @ ..] = head;
    let length = u32::from_le_bytes(length) as usize;
    if length > MOST {
        return Err(bad("the frame is too long"));
    }
    let mut bytes = vec![0u8; length];
    from.read_exact(&mut bytes)?;
    match kind {
        ASK => Ok(Some(Frame::Ask(serde_json::from_slice(&bytes)?))),
        AUDIO => {
            let (samples, _) = bytes.as_chunks::<2>();
            Ok(Some(Frame::Audio(
                samples
                    .iter()
                    .map(|s| f32::from(i16::from_le_bytes(*s)) / 32_768.0)
                    .collect(),
            )))
        }
        _ => Err(bad("the frame's kind is unknown")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_read_back_as_they_were_written() {
        let ask = Ask::Start {
            run: 3,
            wants: Wants {
                words: vec!["kubectl".into()],
                language: Some("nl".into()),
                quiet_after_ms: Some(15_000),
            },
        };
        let mut pipe = Vec::new();
        write_ask(&mut pipe, &ask).unwrap();
        write_audio(&mut pipe, &[0, 16_384, -32_768]).unwrap();
        write_ask(&mut pipe, &Ask::Finish).unwrap();
        let mut from = pipe.as_slice();
        assert_eq!(read_frame(&mut from).unwrap(), Some(Frame::Ask(ask)));
        assert_eq!(
            read_frame(&mut from).unwrap(),
            Some(Frame::Audio(vec![0.0, 0.5, -1.0]))
        );
        assert_eq!(
            read_frame(&mut from).unwrap(),
            Some(Frame::Ask(Ask::Finish))
        );
        assert_eq!(read_frame(&mut from).unwrap(), None);
    }

    #[test]
    fn long_audio_goes_in_several_frames() {
        let samples = vec![7i16; MOST];
        let mut pipe = Vec::new();
        write_audio(&mut pipe, &samples).unwrap();
        let mut from = pipe.as_slice();
        let mut got = 0;
        while let Some(Frame::Audio(piece)) = read_frame(&mut from).unwrap() {
            got += piece.len();
        }
        assert_eq!(got, samples.len());
    }

    #[test]
    fn a_broken_frame_is_an_error_and_never_a_huge_read() {
        let mut long = vec![AUDIO];
        long.extend(u32::MAX.to_le_bytes());
        assert!(read_frame(&mut long.as_slice()).is_err());
        assert!(read_frame(&mut [ASK, 4, 0].as_slice()).is_err());
        assert!(read_frame(&mut [9u8, 0, 0, 0, 0].as_slice()).is_err());
    }
}
