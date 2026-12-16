// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Things an agent asks you to do outside the chat, since
//! [`crate::message::ACTIONS_SINCE`]: plug a phone in, type an address or a
//! password, sign in somewhere. An agent asks with MaxHQ's `request_action`
//! tool. The action is an attention event of kind
//! [`crate::attention::AttentionKind::Action`] while it's open, with its
//! [`ActionMark`], and a card in the agent's timeline,
//! [`crate::timeline::ItemBody::Action`], that stays once it ends.
//!
//! `maxd` keeps every clock: the reminders, an optional action's fallback
//! and a required one's expiry, so every device alerts at the same moments.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ids::{AgentId, ClientId, DeviceId};
use crate::leases::TestKind;
use crate::time::Timestamp;
use crate::timeline::ItemId;

/// The most characters an action's title may have.
pub const MAX_TITLE: usize = 80;
/// The most characters its reason may have.
pub const MAX_WHY: usize = 200;
/// The most characters its steps may have.
pub const MAX_STEPS: usize = 2_000;
/// The most characters its fallback may have.
pub const MAX_FALLBACK: usize = 120;
/// The most characters a value's label or placeholder may have.
pub const MAX_LABEL: usize = 80;
/// The most characters a note or a reason you give may have.
pub const MAX_NOTE: usize = 2_000;
/// The most characters a value you type may have.
pub const MAX_VALUE: usize = 4_000;

/// Whether the agent can go on without you.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActionNeed {
    /// The agent can't go on without it. It ends its turn and waits, and
    /// never times out into guessing.
    #[default]
    Required,
    /// The agent has a fallback it takes at [`ActionClock::fallback_at`]
    /// if you haven't acted by then.
    Optional,
}

/// What kind of value an action asks for, which sets how it's checked,
/// the keyboard, and whether a push may take it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ValueKind {
    /// Any text.
    Text,
    /// An IPv4 or IPv6 address, with or without a port.
    Ip,
    /// An http or https URL.
    Url,
    /// An absolute path.
    Path,
    /// A number.
    Number,
    /// A password, key or token. It never goes into the agent's prompt or
    /// the timeline: `maxd` writes it to a file only your user can read
    /// and tells the agent the file's path. No push asks for one.
    Secret,
}

/// A value an action asks you to type.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ValueAsk {
    /// What the field is for, such as "Printer IP address".
    pub label: String,
    /// What it takes.
    pub kind: ValueKind,
    /// An example shown in the empty field, if the agent gave one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
}

/// Which phones a USB check looks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum UsbPlatform {
    /// An iPhone or iPad.
    Ios,
    /// An Android phone or tablet.
    Android,
}

/// One check `maxd` runs by itself, which finishes the action once it
/// passes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "check", rename_all = "snake_case")]
pub enum ActionCheck {
    /// A phone is plugged into the action's device over USB.
    UsbDevice {
        /// Which phones count.
        platform: UsbPlatform,
    },
    /// Another device's `maxd` answers.
    DeviceOnline {
        /// The device.
        device: DeviceId,
    },
    /// A test host of this kind is ready on the action's device.
    TestHost {
        /// The kind.
        kind: TestKind,
    },
    /// Something listens on this address.
    PortOpen {
        /// The host name or address.
        host: String,
        /// The port.
        port: u16,
    },
    /// A file or folder exists on the action's device.
    PathExists {
        /// The absolute path.
        path: String,
    },
}

/// What an agent asked you to do.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ActionAsk {
    /// A short imperative, such as "Plug your iPhone into this Mac".
    pub title: String,
    /// What it unblocks, shown as "Why: …".
    pub why: String,
    /// The steps or details, as Markdown. Empty when there are none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub steps: String,
    /// Whether the agent can go on without it.
    pub need: ActionNeed,
    /// What the agent does without it, for an optional action.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
    /// The machine you act on, which the card always names.
    pub device: DeviceId,
    /// That machine's name when the agent asked.
    pub device_name: String,
    /// The value it asks you to type, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<ValueAsk>,
    /// The check MaxHQ runs by itself, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<ActionCheck>,
    /// The sub-agent that asked, when it isn't the agent whose feed shows
    /// the card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked_by: Option<AgentId>,
    /// The name the agent gave it, so asking again finds it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
}

/// An action's clocks, as `maxd` keeps them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ActionClock {
    /// When an optional action's fallback starts, if it's optional.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_at: Option<Timestamp>,
    /// When a required action closes quietly, or none for never.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<Timestamp>,
    /// Until when you put it off with Later. Its reminders wait, and it
    /// leaves the badge until then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub later_until: Option<Timestamp>,
    /// When it last alerted: when it was asked, or its newest reminder.
    /// A client alerts once for each new value, and only while it's
    /// fresh, so a restart doesn't alert again.
    pub alerted_at: Timestamp,
    /// When its newest reminder went, if one did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reminded_at: Option<Timestamp>,
}

/// How MaxHQ's own check stands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ActionCheckState {
    /// It looks every few seconds and hasn't seen it yet.
    Watching,
    /// It can't look now, so you press Done when it's done.
    Unavailable {
        /// Why, such as "Can't reach build-box right now".
        why: String,
    },
}

/// How an action ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ActionState {
    /// You did it, or MaxHQ saw it done.
    Done,
    /// You said you can't.
    Cant,
    /// An optional action's agent took its fallback.
    FellBack,
    /// A required action nobody did closed quietly.
    Expired,
    /// The agent withdrew it, or stopped.
    Withdrawn,
    /// You closed it without an answer.
    Dismissed,
}

/// An action's end, as its card shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ActionEnd {
    /// How it ended.
    pub state: ActionState,
    /// When.
    pub at: Timestamp,
    /// The client whose answer ended it, if one did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<ClientId>,
    /// What that client runs on, as you named it: a phone's name, or the
    /// computer the app runs on, so a card can say "Done on iPhone". None
    /// when no answer ended it, `maxd` couldn't name the client, or a
    /// `maxd` from before [`crate::message::ANSWERED_ON_SINCE`] ended it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub on: Option<String>,
    /// Your note with Done, or your reason with Can't do this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// The value you typed, unless it was a secret.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// Set when you sent a secret, which the card shows only as sent.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub secret: bool,
    /// What MaxHQ's check saw, such as "an iPhone 16 Pro on USB".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saw: Option<String>,
    /// Why it was withdrawn, such as "the agent stopped".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// What an open action's attention event carries besides the summary.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ActionMark {
    /// What the agent asked.
    pub ask: ActionAsk,
    /// Its clocks.
    pub clock: ActionClock,
    /// Its card in the agent's timeline.
    pub item: ItemId,
    /// How MaxHQ's check stands, when the action has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checking: Option<ActionCheckState>,
}

/// Your answer to an action, in
/// [`crate::attention::AttentionAnswer::Action`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "did", rename_all = "snake_case")]
pub enum ActionResponse {
    /// You did it. An optional action that already took its fallback
    /// takes this for a while after, as Done anyway.
    Done {
        /// What you'd like the agent to know.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        /// The value the action asks for. `maxd` checks it against its
        /// kind and refuses it with a reason.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<crate::Secret>,
    },
    /// You can't, and why. The agent hears at once and doesn't ask again.
    Cant {
        /// Why not.
        reason: String,
    },
    /// Use the fallback now, for an optional action.
    Fallback,
}

/// A change to an open action that isn't an answer, sent with
/// [`crate::ClientMessage::ActionLater`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "change", rename_all = "snake_case")]
pub enum ActionChange {
    /// Puts the action off until then: its reminders wait, it leaves the
    /// badge, and it comes back with one reminder. An optional action's
    /// fallback doesn't move. The agent isn't told.
    Later {
        /// When it comes back.
        until: Timestamp,
    },
    /// Brings an action you put off back now.
    Back,
    /// Makes an optional action required, so the agent waits for you
    /// instead of taking its fallback.
    WaitForMe,
}

/// The values `maxd` acts on for actions, kept with the device's
/// settings. A `maxd` from before [`crate::message::ACTIONS_SINCE`] leaves
/// them out, which reads as the defaults.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ActionSettings {
    /// Minutes after it's asked at which a waiting action reminds you
    /// again, in order. Empty for no reminders.
    #[serde(default = "default_reminders")]
    pub reminders: Vec<u32>,
    /// Minutes an optional action waits for you before its fallback, when
    /// the agent doesn't say.
    #[serde(default = "default_fallback_minutes")]
    pub fallback_minutes: u16,
    /// Minutes before an optional action's fallback at which it reminds
    /// you once, when its wait is at least three times as long. 0 for
    /// none.
    #[serde(default = "default_fallback_reminder_minutes")]
    pub fallback_reminder_minutes: u16,
    /// Hours after which a required action nobody did closes quietly, or
    /// 0 for never.
    #[serde(default = "default_expiry_hours")]
    pub expiry_hours: u16,
    /// Seconds the agent's call waits for a quick answer when it asks for
    /// a value, so a typed value lands in the same turn. 0 answers at once.
    #[serde(default = "default_hold_seconds")]
    pub hold_seconds: u16,
    /// Hours a secret's file lasts. It goes sooner when the agent stops.
    #[serde(default = "default_secret_hours")]
    pub secret_hours: u16,
    /// Seconds between MaxHQ's own checks while an action that has one is
    /// open.
    #[serde(default = "default_check_seconds")]
    pub check_seconds: u16,
    /// How many actions one agent may have open at once.
    #[serde(default = "default_max_open")]
    pub max_open: u8,
    /// Hours an action with a key is remembered, so asking again returns
    /// its answer without a card.
    #[serde(default = "default_remember_hours")]
    pub remember_hours: u16,
}

/// The reminders' default: at 30 minutes and at 4 hours.
pub const DEFAULT_REMINDERS: [u32; 2] = [30, 240];
/// The default wait before an optional action's fallback, in minutes.
pub const DEFAULT_FALLBACK_MINUTES: u16 = 30;
/// The default reminder before a fallback, in minutes.
pub const DEFAULT_FALLBACK_REMINDER_MINUTES: u16 = 5;
/// The default life of a required action, in hours: 3 days.
pub const DEFAULT_EXPIRY_HOURS: u16 = 72;
/// The default hold for a quick answer, in seconds.
pub const DEFAULT_HOLD_SECONDS: u16 = 60;
/// The default life of a secret's file, in hours.
pub const DEFAULT_SECRET_HOURS: u16 = 24;
/// The default time between checks, in seconds.
pub const DEFAULT_CHECK_SECONDS: u16 = 5;
/// The default number of open actions per agent.
pub const DEFAULT_MAX_OPEN: u8 = 3;
/// The default memory of a keyed action, in hours.
pub const DEFAULT_REMEMBER_HOURS: u16 = 12;

/// The longest hold for a quick answer, in seconds: under Cursor's
/// 10-minute cap on a tool call.
pub const MAX_HOLD_SECONDS: u16 = 300;
/// The longest an optional action may wait before its fallback, in
/// minutes.
pub const MAX_FALLBACK_MINUTES: u16 = 1_440;
/// The most reminders an action may have.
pub const MAX_REMINDERS: usize = 8;
/// The most actions one agent may have open, whatever the setting says.
pub const MAX_OPEN: u8 = 10;
/// The range of seconds between checks.
pub const CHECK_SECONDS: (u16, u16) = (2, 300);

fn default_reminders() -> Vec<u32> {
    DEFAULT_REMINDERS.to_vec()
}

fn default_fallback_minutes() -> u16 {
    DEFAULT_FALLBACK_MINUTES
}

fn default_fallback_reminder_minutes() -> u16 {
    DEFAULT_FALLBACK_REMINDER_MINUTES
}

fn default_expiry_hours() -> u16 {
    DEFAULT_EXPIRY_HOURS
}

fn default_hold_seconds() -> u16 {
    DEFAULT_HOLD_SECONDS
}

fn default_secret_hours() -> u16 {
    DEFAULT_SECRET_HOURS
}

fn default_check_seconds() -> u16 {
    DEFAULT_CHECK_SECONDS
}

fn default_max_open() -> u8 {
    DEFAULT_MAX_OPEN
}

fn default_remember_hours() -> u16 {
    DEFAULT_REMEMBER_HOURS
}

impl Default for ActionSettings {
    fn default() -> Self {
        Self {
            reminders: default_reminders(),
            fallback_minutes: DEFAULT_FALLBACK_MINUTES,
            fallback_reminder_minutes: DEFAULT_FALLBACK_REMINDER_MINUTES,
            expiry_hours: DEFAULT_EXPIRY_HOURS,
            hold_seconds: DEFAULT_HOLD_SECONDS,
            secret_hours: DEFAULT_SECRET_HOURS,
            check_seconds: DEFAULT_CHECK_SECONDS,
            max_open: DEFAULT_MAX_OPEN,
            remember_hours: DEFAULT_REMEMBER_HOURS,
        }
    }
}

impl ActionSettings {
    /// Whether these are the defaults, which the settings leave out.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// These settings brought into range: the reminders sorted, past 0,
    /// at most [`MAX_REMINDERS`] of them and none twice; the fallback
    /// from 1 minute to [`MAX_FALLBACK_MINUTES`]; the hold up to
    /// [`MAX_HOLD_SECONDS`]; a secret's file for at least an hour; the
    /// checks within [`CHECK_SECONDS`]; and from 1 to [`MAX_OPEN`] open
    /// actions.
    #[must_use]
    pub fn in_range(mut self) -> Self {
        self.reminders.retain(|minutes| *minutes > 0);
        self.reminders.sort_unstable();
        self.reminders.dedup();
        self.reminders.truncate(MAX_REMINDERS);
        self.fallback_minutes = self.fallback_minutes.clamp(1, MAX_FALLBACK_MINUTES);
        self.hold_seconds = self.hold_seconds.min(MAX_HOLD_SECONDS);
        self.secret_hours = self.secret_hours.max(1);
        self.check_seconds = self.check_seconds.clamp(CHECK_SECONDS.0, CHECK_SECONDS.1);
        self.max_open = self.max_open.clamp(1, MAX_OPEN);
        self.remember_hours = self.remember_hours.max(1);
        self
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const DEVICE: &str = "0199a7c2-0000-7000-8000-000000000007";

    #[test]
    fn an_ask_reads_back_and_leaves_out_what_it_has_none_of() {
        let ask = ActionAsk {
            title: "Plug your iPhone into this Mac".into(),
            why: "The build installs on a real phone.".into(),
            steps: String::new(),
            need: ActionNeed::Required,
            fallback: None,
            device: DEVICE.parse().unwrap(),
            device_name: "mac".into(),
            value: None,
            check: Some(ActionCheck::UsbDevice {
                platform: UsbPlatform::Ios,
            }),
            asked_by: None,
            key: Some("iphone-usb".into()),
        };
        let wire = json!({
            "title": "Plug your iPhone into this Mac",
            "why": "The build installs on a real phone.",
            "need": "required",
            "device": DEVICE,
            "device_name": "mac",
            "check": {"check": "usb_device", "platform": "ios"},
            "key": "iphone-usb",
        });
        assert_eq!(serde_json::to_value(&ask).unwrap(), wire);
        assert_eq!(serde_json::from_value::<ActionAsk>(wire).unwrap(), ask);
    }

    #[test]
    fn replies_and_changes_read_back() {
        let replies = [
            (
                ActionResponse::Done {
                    note: Some("It's the work phone".into()),
                    value: None,
                },
                json!({"did": "done", "note": "It's the work phone"}),
            ),
            (
                ActionResponse::Done {
                    note: None,
                    value: Some(crate::Secret::new("10.0.0.7".into())),
                },
                json!({"did": "done", "value": "10.0.0.7"}),
            ),
            (
                ActionResponse::Cant {
                    reason: "No cable here".into(),
                },
                json!({"did": "cant", "reason": "No cable here"}),
            ),
            (ActionResponse::Fallback, json!({"did": "fallback"})),
        ];
        for (reply, wire) in replies {
            assert_eq!(serde_json::to_value(&reply).unwrap(), wire);
            assert_eq!(
                serde_json::from_value::<ActionResponse>(wire).unwrap(),
                reply
            );
        }
        let changes = [
            (
                ActionChange::Later {
                    until: Timestamp(5),
                },
                json!({"change": "later", "until": 5}),
            ),
            (ActionChange::Back, json!({"change": "back"})),
            (ActionChange::WaitForMe, json!({"change": "wait_for_me"})),
        ];
        for (change, wire) in changes {
            assert_eq!(serde_json::to_value(&change).unwrap(), wire);
            assert_eq!(
                serde_json::from_value::<ActionChange>(wire).unwrap(),
                change
            );
        }
    }

    #[test]
    fn settings_left_out_read_as_the_defaults() {
        let settings: ActionSettings = serde_json::from_value(json!({})).unwrap();
        assert_eq!(settings, ActionSettings::default());
        assert!(settings.is_default());
        assert_eq!(settings.reminders, vec![30, 240]);
        assert_eq!(settings.fallback_minutes, 30);
        assert_eq!(settings.expiry_hours, 72);
        assert_eq!(settings.hold_seconds, 60);
        assert_eq!(settings.secret_hours, 24);
        assert_eq!(settings.max_open, 3);
    }

    #[test]
    fn settings_come_into_range() {
        let settings = ActionSettings {
            reminders: vec![240, 0, 30, 30],
            fallback_minutes: 0,
            fallback_reminder_minutes: 5,
            expiry_hours: 0,
            hold_seconds: 9_000,
            secret_hours: 0,
            check_seconds: 0,
            max_open: 99,
            remember_hours: 0,
        }
        .in_range();
        assert_eq!(settings.reminders, vec![30, 240]);
        assert_eq!(settings.fallback_minutes, 1);
        assert_eq!(settings.expiry_hours, 0, "0 stays never");
        assert_eq!(settings.hold_seconds, MAX_HOLD_SECONDS);
        assert_eq!(settings.secret_hours, 1);
        assert_eq!(settings.check_seconds, CHECK_SECONDS.0);
        assert_eq!(settings.max_open, MAX_OPEN);
        assert_eq!(settings.remember_hours, 1);
    }
}
