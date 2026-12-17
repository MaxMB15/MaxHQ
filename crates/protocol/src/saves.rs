// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files `maxd` saves before and after each turn of an agent, since
//! [`crate::message::SAVED_FILES_SINCE`], so a conversation that's taken
//! back can take them back too. They stay on the device that made them:
//! nothing on the wire carries one. An app sets how much is kept, asks what
//! it takes, and deletes it.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

/// The fewest and most files [`SavedFilesSettings::max_files`] takes.
pub const SAVED_FILES: (u32, u32) = (1_000, 1_000_000);

/// The fewest and most days [`SavedFilesSettings::keep_days`] takes.
pub const SAVED_DAYS: (u16, u16) = (1, 365);

/// The least and most [`SavedFilesSettings::max_mib`] takes.
pub const SAVED_MIB: (u32, u32) = (256, 102_400);

/// What a device saves around its agents' turns, and for how long.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct SavedFilesSettings {
    /// Whether it saves the files of an agent's checkout before and after
    /// each turn. Turned off, it keeps what it has until that's old.
    #[serde(default = "on")]
    pub on: bool,
    /// The most files a checkout may have to be saved, within
    /// [`SAVED_FILES`]. [`crate::model::ProjectSettings::save_large`] lifts
    /// it for a project.
    #[serde(default = "max_files")]
    pub max_files: u32,
    /// How many days a turn's files stay, within [`SAVED_DAYS`].
    #[serde(default = "keep_days")]
    pub keep_days: u16,
    /// The most MiB all of them together take, within [`SAVED_MIB`]. Past it
    /// the oldest go first.
    #[serde(default = "max_mib")]
    pub max_mib: u32,
}

impl Default for SavedFilesSettings {
    fn default() -> Self {
        Self {
            on: on(),
            max_files: max_files(),
            keep_days: keep_days(),
            max_mib: max_mib(),
        }
    }
}

impl SavedFilesSettings {
    /// Whether they're the defaults, so they're left out on the wire.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The same with each number brought into its range.
    #[must_use]
    pub fn in_range(self) -> Self {
        Self {
            on: self.on,
            max_files: self.max_files.clamp(SAVED_FILES.0, SAVED_FILES.1),
            keep_days: self.keep_days.clamp(SAVED_DAYS.0, SAVED_DAYS.1),
            max_mib: self.max_mib.clamp(SAVED_MIB.0, SAVED_MIB.1),
        }
    }
}

const fn on() -> bool {
    true
}

const fn max_files() -> u32 {
    50_000
}

const fn keep_days() -> u16 {
    30
}

const fn max_mib() -> u32 {
    2_048
}

/// What the files a device saved take now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct SavedSpace {
    /// How many bytes of its disk.
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
    /// How many agents have some.
    pub agents: u32,
    /// How many turns.
    pub turns: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_left_out_reads_as_the_defaults() {
        let left_out: SavedFilesSettings = serde_json::from_str("{}").unwrap();
        assert!(left_out.is_default());
        assert_eq!(left_out.in_range(), left_out);
        let some: SavedFilesSettings = serde_json::from_str(r#"{"on":false}"#).unwrap();
        assert!(!some.on && !some.is_default());
        assert_eq!(some.max_files, 50_000);
    }

    #[test]
    fn a_number_out_of_range_is_taken_as_the_nearest_in_range() {
        let low = SavedFilesSettings {
            on: true,
            max_files: 0,
            keep_days: 0,
            max_mib: 0,
        };
        let high = SavedFilesSettings {
            on: true,
            max_files: u32::MAX,
            keep_days: u16::MAX,
            max_mib: u32::MAX,
        };
        for (asked, files, days, mib) in [
            (low, SAVED_FILES.0, SAVED_DAYS.0, SAVED_MIB.0),
            (high, SAVED_FILES.1, SAVED_DAYS.1, SAVED_MIB.1),
        ] {
            let taken = asked.in_range();
            assert_eq!(
                (taken.max_files, taken.keep_days, taken.max_mib),
                (files, days, mib)
            );
        }
    }
}
