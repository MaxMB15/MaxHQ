// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Speech to text on this computer. The app records from the microphone and
//! sends the audio to a helper process, `maxhq-speech`, which runs a speech
//! model and answers with the words. Nothing leaves the computer, and the
//! audio is never written to disk.
//!
//! - [`pins`]: the engine and the models MaxHQ knows, with their hashes.
//! - [`find`] and [`gguf`]: models already here, and what a file is.
//! - [`files`]: what's downloaded, and removing it.
//! - `mic` and [`recorder`]: the microphone, only in the app, and the one
//!   owner that decides when it's on.
//! - [`helper`] and [`wire`]: the app's end of the helper, and what the two
//!   say to each other.
//! - [`service`]: all of it together, as the app has it.
//! - [`dictation`], [`engine`] and [`sandbox`]: the helper's own part.

pub mod dictation;
pub mod engine;
pub mod files;
pub mod find;
pub mod gguf;
pub mod helper;
#[cfg(feature = "mic")]
pub mod mic;
pub mod pins;
pub mod recorder;
pub mod resample;
pub mod sandbox;
pub mod service;
pub mod wire;

#[cfg(test)]
mod testing;
