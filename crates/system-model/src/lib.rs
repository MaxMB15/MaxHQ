// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The language model built into macOS 26 and later, which Apple
//! Intelligence brings. It runs on this Mac, needs no download, and macOS
//! loads and unloads it itself. The app uses it for short texts, such as a
//! suggested reply. Elsewhere, and on older Macs, there's [`ModelState::None`].
//!
//! The model's framework loads with a library of its own, the first time
//! [`state`] or [`reply`] needs it. [`supported`] never opens it, so an app
//! whose user doesn't want the model pays nothing for it.

use serde::{Deserialize, Serialize};
use specta::Type;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as imp;

/// Whether this computer has a model of its own, ready to use.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ModelState {
    /// Ready.
    Ready,
    /// There's none: another system, an older macOS, or a Mac without
    /// Apple Intelligence.
    None,
    /// It's there once you turn on Apple Intelligence.
    Off,
    /// macOS is still getting it ready.
    Preparing,
}

/// Who wrote one text of a conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ModelRole {
    /// What the model should do.
    System,
    /// What the model answers.
    User,
    /// What the model answered.
    Assistant,
}

/// One text of the conversation the model goes on from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ModelTurn {
    /// Who wrote it.
    pub role: ModelRole,
    /// The text.
    pub content: String,
}

/// Whether this computer may have a model: a Mac with Apple silicon and
/// macOS 26 or later, and an app that carries the library. It reads the
/// system's version and looks for the file, and loads nothing.
pub fn supported() -> bool {
    #[cfg(target_os = "macos")]
    return imp::supported();
    #[cfg(not(target_os = "macos"))]
    false
}

/// Whether the model can run now. It opens the library where there's a model.
pub fn state() -> ModelState {
    #[cfg(target_os = "macos")]
    return imp::state();
    #[cfg(not(target_os = "macos"))]
    ModelState::None
}

/// The model's answer to a conversation that ends with a user's turn, in at
/// most `tokens` tokens, or None when it gave none. A `seed` of 0 gives the
/// likeliest answer, the same one each time, and any other seed another one.
/// Dropping the future stops the model.
pub async fn reply(turns: &[ModelTurn], tokens: u16, seed: u32) -> Option<String> {
    #[cfg(target_os = "macos")]
    return imp::reply(turns, tokens, seed).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (turns, tokens, seed);
        None
    }
}
