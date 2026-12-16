// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Pull requests: where each forge's are read from, what MaxHQ keeps of
//! them, the app's requests to list, read, open, merge and approve them, and the
//! watcher that keeps each agent's links current. The session manager owns
//! the links themselves. Only the forge's own source names its forge.

pub mod github;
pub mod gitlab;
pub mod open;
pub mod requests;
pub mod source;
pub mod watcher;

/// The refusal for every PR request this device doesn't run yet.
pub const NOT_YET: &str = "PRs aren't set up on this device yet.";
