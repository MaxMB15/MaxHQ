// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Wire types shared by `maxd` and every MaxHQ client.
//!
//! The Rust types here are the only definition. Two copies are generated from
//! them and checked in, and a test fails when either is stale:
//!
//! - JSON Schema under `schema/`, for clients not written in Rust.
//! - TypeScript in `packages/shared/src/bindings.ts`, through tauri-specta,
//!   so the app's commands and these types share one file.
//!
//! Decision A-7 has TypeScript generated from the JSON Schema. Going through
//! specta instead keeps one generator for the app's IPC and the protocol
//! (TS-15). The schema is still the contract for Swift.
//!
//! Field names stay snake_case on the wire and in TypeScript, so a field has
//! one name everywhere.

#![warn(missing_docs)]
// A test writes all of a device's settings as one `json!`, which recurses
// for each of them.
#![cfg_attr(test, recursion_limit = "256")]

pub mod acp;
pub mod actions;
pub mod admission;
pub mod agents;
pub mod attention;
pub mod changes;
pub mod clean_up;
pub mod clis;
pub mod context;
pub mod conversations;
pub mod cursor_rules;
pub mod disks;
pub mod dispatch;
pub mod drafts;
pub mod files;
pub mod find;
pub mod folders;
pub mod forge;
pub mod frame;
pub mod gitlab;
pub mod guest;
pub mod hosts;
pub mod ids;
pub mod leases;
pub mod limits;
pub mod link;
pub mod local_models;
pub mod making;
pub mod mcp;
pub mod message;
pub mod model;
pub mod netaccess;
pub mod notes;
pub mod notices;
pub mod notify;
pub mod phones;
pub mod pictures;
pub mod processes;
pub mod project_commands;
pub mod pulls;
mod raw;
pub mod rewind;
pub mod routing;
pub mod run_gates;
pub mod saves;
pub mod schema;
pub mod secret;
pub mod skills;
pub mod slash;
pub mod spelling;
pub mod state;
pub mod switching;
pub mod tasks;
pub mod terminal;
pub mod time;
pub mod timeline;
mod tolerant;
pub mod usage_days;
pub mod work;
pub mod workflow;
pub mod worktrees;
pub mod yaml;

pub use message::{ClientMessage, ProtocolRange, ServerMessage};
pub use secret::Secret;

// When to bump which:
//
// - Additive: a new message, entity kind, change, timeline event, item body,
//   outcome or error code, or a new field with `#[serde(default)]` and a doc
//   line saying what an older peer leaving it out reads as. Bump
//   PROTOCOL_VERSION only. An older peer skips or stands in for what it
//   can't read (see `tolerant`), and a new client message returns the new
//   version from `ClientMessage::since`, so the app won't send it to an older
//   `maxd`.
// - Breaking: a renamed, retyped or removed field, a new field without a
//   default, or a new variant in any other enum. Bump OLDEST_PROTOCOL_VERSION
//   too. A new variant inside an entity drops the whole entity on an older
//   client, so it counts as breaking unless that's fine.
// - A renamed name both ends know: readers take both through
//   `#[serde(alias)]`, and writers send the old one to an older peer, as
//   `spelling` does for the names that took US spelling. Bump
//   PROTOCOL_VERSION only.
//
// The app shows when a device's `maxd` is newer or too old.

/// Protocol version this build speaks. Bump it for any change a peer on the
/// previous version can't read.
pub const PROTOCOL_VERSION: u32 = 137;

/// Oldest protocol version this build still speaks.
pub const OLDEST_PROTOCOL_VERSION: u32 = 20;
