// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Domain logic and storage shared by `maxd` and the desktop app, so both
//! apply the same rules.

#![warn(missing_docs)]

pub mod agents;
pub mod attached;
pub mod authorized_keys;
pub mod bounded;
pub mod cli_versions;
pub mod clone_problem;
pub mod clone_progress;
pub mod clone_url;
pub mod context;
pub mod conversation_find;
pub mod db;
pub mod device_words;
pub mod dpop;
pub mod escapes;
pub mod excerpt;
pub mod find;
pub mod forge;
pub mod fs;
pub mod fs_ext;
pub mod git;
pub mod git_items;
pub mod github_activity;
pub mod github_events;
pub mod gitlab_events;
pub mod handoff;
pub mod hooks;
pub mod host_spec;
pub mod ignored_files;
pub mod inbox;
pub mod leases;
pub mod line;
pub mod mask;
pub mod moving;
pub mod names;
pub mod notes;
pub mod notify;
pub mod pair_code;
pub mod paths;
pub mod pill_text;
pub mod project_commands;
pub mod prove;
pub mod pulls;
pub mod quote_span;
pub mod release;
pub mod rewind;
pub mod routing;
pub mod schedule;
pub mod secret_names;
pub mod service;
pub mod shell;
pub mod skills;
pub mod store;
pub mod task_check;
#[cfg(test)]
mod test_dir;
pub mod timeline_find;
pub mod tools;
pub mod xml;
