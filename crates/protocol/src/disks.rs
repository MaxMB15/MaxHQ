// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The disks of a device that run short of room, since
//! [`crate::message::LOW_DISKS_SINCE`]. A full disk stops builds, agents and
//! `maxd` itself, so each device watches the one with MaxHQ's own data and
//! those its agents work on, and says so before that.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::time::Timestamp;

/// How short of room a disk is, the worse one last.
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Hash,
    Serialize,
    Deserialize,
    Type,
    JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum DiskLevel {
    /// The next large build or system update may not fit.
    Low,
    /// Anything that writes can fail soon.
    Full,
}

/// A disk that runs short of room.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct LowDisk {
    /// Its top folder, such as `/Volumes/Work`, or `Incus pool agents` for
    /// a storage pool of the device's containers. None for the one that
    /// holds MaxHQ's data, which is most devices' only one.
    pub at: Option<String>,
    /// How short it is.
    pub level: DiskLevel,
    /// Bytes free when the device last looked.
    #[specta(type = specta_typescript::Number)]
    pub free: u64,
    /// The bytes it holds in all.
    #[specta(type = specta_typescript::Number)]
    pub total: u64,
    /// When the device last alerted about this level. One that ran short
    /// again soon after shows without another alert, so this is then from
    /// before.
    pub alerted_at: Timestamp,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::model::Device;

    #[test]
    fn a_device_names_its_low_disks_and_an_older_one_none() {
        assert!(DiskLevel::Low < DiskLevel::Full);
        let disk = LowDisk {
            at: Some("/Volumes/Work".into()),
            level: DiskLevel::Full,
            free: 3_200_000_000,
            total: 494_000_000_000,
            alerted_at: Timestamp(7),
        };
        let sent = json!({
            "at": "/Volumes/Work",
            "level": "full",
            "free": 3_200_000_000_u64,
            "total": 494_000_000_000_u64,
            "alerted_at": 7,
        });
        assert_eq!(serde_json::to_value(&disk).unwrap(), sent);

        let mut device = json!({
            "id": "0199a7c2-0000-7000-8000-000000000007",
            "name": "devbox",
            "os": "linux",
            "boot_id": "a",
            "maxd_version": "1.0.0",
            "winding_down_until": null,
            "workspace_host": null,
        });
        let older: Device = serde_json::from_value(device.clone()).unwrap();
        assert_eq!(older.low_disks, []);
        let back = serde_json::to_value(&older).unwrap();
        assert!(back.get("low_disks").is_none(), "{back}");
        device["low_disks"] = json!([sent]);
        let device: Device = serde_json::from_value(device).unwrap();
        assert_eq!(device.low_disks, [disk]);
    }
}
