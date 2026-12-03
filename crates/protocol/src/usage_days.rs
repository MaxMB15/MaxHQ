// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a device's agents did each day, for the usage calendar at the top
//! of Settings, since [`crate::message::USAGE_DAYS_SINCE`]. A client sends
//! where its own days start with [`crate::ClientMessage::UsageDays`], so a
//! day is the user's local day wherever the device is, and adds up what
//! each device answers.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

/// The most days one [`crate::ClientMessage::UsageDays`] asks for: a
/// calendar's 53 weeks and some to spare. A device keeps its turns about
/// this long.
pub const USAGE_DAYS_MAX: usize = 400;

/// One day's counts on a device. Since protocol 73.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct DayUsage {
    /// The turns its lead agents started: each time one went from waiting
    /// to working.
    pub turns: u32,
    /// How many agents started at least one.
    pub agents: u32,
}

/// A device's days, or why the app has none. Since protocol 73.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum UsageDayList {
    /// One entry for each day asked for, oldest first.
    Listed {
        /// The days.
        days: Vec<DayUsage>,
    },
    /// The device's `maxd` is too old to count turns.
    TooOld,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::ids::{DeviceId, IdempotencyKey};
    use crate::message::{ActionOutcome, USAGE_DAYS_SINCE};
    use crate::time::Timestamp;
    use crate::ClientMessage;

    const KEY: &str = "0199a7c2-0000-7000-8000-00000000000a";
    const DEVICE: &str = "0199a7c2-0000-7000-8000-000000000007";

    #[test]
    fn a_request_reads_back_and_waits_for_its_version() {
        let key: IdempotencyKey = KEY.parse().unwrap();
        let message = ClientMessage::UsageDays {
            key,
            device: DEVICE.parse::<DeviceId>().unwrap(),
            bounds: vec![Timestamp(1_000), Timestamp(2_000), Timestamp(3_000)],
        };
        let wire = json!({
            "type": "usage_days",
            "key": KEY,
            "device": DEVICE,
            "bounds": [1_000, 2_000, 3_000],
        });
        assert_eq!(serde_json::to_value(&message).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<ClientMessage>(wire).unwrap(),
            message
        );
        assert_eq!(message.since(), USAGE_DAYS_SINCE);
        assert!(!message.reaches(Some(USAGE_DAYS_SINCE - 1)));
        assert!(message.reaches(Some(USAGE_DAYS_SINCE)));
        assert_eq!(message.action_key(), Some(key));
        const { assert!(USAGE_DAYS_SINCE <= crate::PROTOCOL_VERSION) };
    }

    #[test]
    fn days_read_back() {
        let days = vec![
            DayUsage::default(),
            DayUsage {
                turns: 42,
                agents: 7,
            },
        ];
        let outcome = ActionOutcome::UsageDays { days: days.clone() };
        let wire = json!({
            "status": "usage_days",
            "days": [{ "turns": 0, "agents": 0 }, { "turns": 42, "agents": 7 }],
        });
        assert_eq!(serde_json::to_value(&outcome).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<ActionOutcome>(wire).unwrap(),
            outcome
        );
        assert_eq!(
            serde_json::to_value(UsageDayList::Listed { days }).unwrap()["status"],
            "listed"
        );
        assert_eq!(
            serde_json::to_value(UsageDayList::TooOld).unwrap(),
            json!({ "status": "too_old" })
        );
    }
}
