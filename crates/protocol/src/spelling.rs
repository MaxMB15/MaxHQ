// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The names on the wire that took US spelling at
//! [`US_SPELLING_SINCE`].
//!
//! A reader takes both spellings. The types read the old names by hand, and
//! `maxd` reads a client's message with [`ClientMessage::read`], since a
//! `#[serde(alias)]` would put the old names in the bindings' types. A
//! writer sends the US one only to a peer at [`US_SPELLING_SINCE`] or
//! newer, since an older peer reads the old one only:
//!
//! - `maxd` encodes each message for its client inside [`for_protocol`],
//!   and the types whose names changed spell them as that client reads
//!   them: [`crate::timeline::ItemStatus`], [`crate::timeline::Delivery`],
//!   [`crate::model::CloneState`] and [`crate::state::ToolState`].
//! - A client encodes its messages with [`encode_client_message`], which
//!   sends [`ClientMessage::AcceptLicense`] the old way to an older `maxd`.
//!
//! Everything else, such as storage and the app's own core, spells them
//! the US way.

use std::cell::Cell;
use std::fmt;

use serde::de::{self, Visitor};
use serde::{ser, Deserializer, Serialize, Serializer};

use crate::frame::{self, EncodeError};
use crate::ids::IdempotencyKey;
use crate::message::{ClientMessage, US_SPELLING_SINCE};

thread_local! {
    /// Whether what's being encoded on this thread goes to a peer from
    /// before [`US_SPELLING_SINCE`].
    static OLD: Cell<bool> = const { Cell::new(false) };
}

/// Runs `encode` with the names spelled as a peer at `protocol` reads
/// them. `encode` must serialize right there, on this thread: the spelling
/// is back as it was when it returns or panics.
pub fn for_protocol<R>(protocol: u32, encode: impl FnOnce() -> R) -> R {
    /// Puts the spelling back, on a panic too.
    struct Restore(bool);

    impl Drop for Restore {
        fn drop(&mut self) {
            OLD.set(self.0);
        }
    }

    let _restore = Restore(OLD.replace(protocol < US_SPELLING_SINCE));
    encode()
}

/// Appends one message frame to `out`, spelled as a peer at `protocol`
/// reads it.
pub fn encode_message_for(
    out: &mut Vec<u8>,
    message: &impl Serialize,
    protocol: u32,
) -> Result<(), EncodeError> {
    for_protocol(protocol, || frame::encode_message(out, message))
}

/// Appends a client's message frame to `out`, for a `maxd` at `protocol`,
/// or the newest spelling while that isn't known yet.
pub fn encode_client_message(
    out: &mut Vec<u8>,
    message: &ClientMessage,
    protocol: Option<u32>,
) -> Result<(), EncodeError> {
    /// [`ClientMessage::AcceptLicense`] as a `maxd` from before
    /// [`US_SPELLING_SINCE`] reads it.
    #[derive(Serialize)]
    struct AcceptLicence<'a> {
        #[serde(rename = "type")]
        kind: &'static str,
        key: &'a IdempotencyKey,
        licence: &'a str,
        text_sha256: &'a str,
    }

    match message {
        ClientMessage::AcceptLicense {
            key,
            license,
            text_sha256,
        } if protocol.is_some_and(|protocol| protocol < US_SPELLING_SINCE) => {
            let old = AcceptLicence {
                kind: "accept_licence",
                key,
                licence: license,
                text_sha256,
            };
            frame::encode_message(out, &old)
        }
        _ => frame::encode_message(out, message),
    }
}

/// Reads a client's message, taking [`ClientMessage::AcceptLicense`] as a
/// client from before [`US_SPELLING_SINCE`] sends it too: as
/// `accept_licence`, with the license in `licence`.
pub(crate) fn read_client_message(json: &[u8]) -> serde_json::Result<ClientMessage> {
    serde_json::from_slice(json).or_else(|err| {
        let Ok(serde_json::Value::Object(mut fields)) = serde_json::from_slice(json) else {
            return Err(err);
        };
        if fields.get("type").and_then(serde_json::Value::as_str) != Some("accept_licence") {
            return Err(err);
        }
        fields.insert("type".to_owned(), "accept_license".into());
        if let Some(license) = fields.remove("licence") {
            fields.insert("license".to_owned(), license);
        }
        serde_json::from_value(serde_json::Value::Object(fields))
    })
}

/// Whether what's being encoded goes to a peer from before
/// [`US_SPELLING_SINCE`].
pub(crate) fn old() -> bool {
    OLD.get()
}

/// The old spelling of a name that took US spelling, if it's one.
fn earlier(name: &str) -> Option<&'static str> {
    match name {
        "canceled" => Some("cancelled"),
        "licenses" => Some("licences"),
        _ => None,
    }
}

/// `name` as the peer being encoded for reads it.
fn spelled(name: &'static str) -> &'static str {
    match earlier(name) {
        Some(earlier) if old() => earlier,
        _ => name,
    }
}

/// Serializes `value`, a fieldless variant of the enum `kind` whose
/// variants and their names are `names`, in order, spelled as the peer
/// being encoded for reads it.
pub(crate) fn serialize_unit<T: PartialEq + Copy, S: Serializer>(
    kind: &'static str,
    names: &[(T, &'static str)],
    value: T,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    let (index, name) = names
        .iter()
        .enumerate()
        .find_map(|(index, (each, name))| (*each == value).then_some((index, *name)))
        .ok_or_else(|| ser::Error::custom(format_args!("{kind} has no name for a variant")))?;
    let index = u32::try_from(index).map_err(ser::Error::custom)?;
    serializer.serialize_unit_variant(kind, index, spelled(name))
}

/// Reads a fieldless variant whose variants and their names are `names`,
/// in either spelling. The old names stay out of a derive, which would put
/// them in the bindings' types.
pub(crate) fn deserialize_unit<'de, T: Copy, D: Deserializer<'de>>(
    names: &[(T, &'static str)],
    deserializer: D,
) -> Result<T, D::Error> {
    struct Names<'a, T>(&'a [(T, &'static str)]);

    impl<T: Copy> Visitor<'_> for Names<'_, T> {
        type Value = T;

        fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
            formatter.write_str("a variant name")
        }

        fn visit_str<E: de::Error>(self, read: &str) -> Result<T, E> {
            self.0
                .iter()
                .find(|(_, name)| *name == read || earlier(name) == Some(read))
                .map(|(value, _)| *value)
                .ok_or_else(|| {
                    // Serde's own wording, with the names a variant can have.
                    let known: Vec<&str> = self.0.iter().map(|(_, name)| *name).collect();
                    E::custom(format_args!(
                        "unknown variant `{read}`, expected one of {}",
                        known.join(", ")
                    ))
                })
        }
    }

    deserializer.deserialize_str(Names(names))
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::frame::{Frame, FrameDecoder};
    use crate::hosts::PendingLicense;
    use crate::ids::AgentId;
    use crate::message::ServerMessage;
    use crate::model::CloneState;
    use crate::state::{Seq, ToolState};
    use crate::timeline::{Delivery, ItemBody, ItemId, ItemStatus, TimelineItem, TimelineUpdate};

    const OLDER: u32 = US_SPELLING_SINCE - 1;

    fn decoded(out: &[u8]) -> Value {
        let mut decoder = FrameDecoder::new();
        decoder.push(out);
        let Some(Frame::Message(json)) = decoder.next_frame().unwrap() else {
            panic!("expected a message frame");
        };
        serde_json::from_slice(json).unwrap()
    }

    #[test]
    fn a_peer_from_before_hears_the_old_spelling_and_a_new_one_the_us_one() {
        let older = for_protocol(OLDER, || {
            serde_json::to_value(ItemStatus::Canceled).unwrap()
        });
        assert_eq!(older, json!("cancelled"));
        let newer = for_protocol(US_SPELLING_SINCE, || {
            serde_json::to_value(ItemStatus::Canceled).unwrap()
        });
        assert_eq!(newer, json!("canceled"));
        // Outside an encode it's the US spelling.
        assert_eq!(
            serde_json::to_value(Delivery::Canceled).unwrap(),
            json!("canceled")
        );
    }

    fn timeline() -> ServerMessage {
        let agent = AgentId::derive("a");
        ServerMessage::Timeline {
            agent,
            update: TimelineUpdate::Reset {
                seq: Seq(1),
                items: vec![TimelineItem {
                    id: ItemId("taken-back".into()),
                    agent,
                    turn: None,
                    parent: None,
                    ordinal: 0,
                    status: ItemStatus::Canceled,
                    started_at: None,
                    completed_at: None,
                    body: ItemBody::UserMessage {
                        text: "never mind".into(),
                        attachments: Vec::new(),
                        refs: Vec::new(),
                        delivery: Delivery::Canceled,
                    },
                }],
                has_older: false,
            },
        }
    }

    #[test]
    fn a_timeline_reaches_each_client_in_its_spelling() {
        let message = timeline();

        let mut out = Vec::new();
        encode_message_for(&mut out, &message, OLDER).unwrap();
        let older = decoded(&out);
        let item = &older["update"]["items"][0];
        assert_eq!(item["status"], json!("cancelled"));
        assert_eq!(item["delivery"], json!("cancelled"));
        // Today's reader takes it back as it was.
        let read = ServerMessage::read(older.to_string().as_bytes()).expect("it reads");
        assert_eq!(read, message);

        let mut out = Vec::new();
        encode_message_for(&mut out, &message, US_SPELLING_SINCE).unwrap();
        let newer = decoded(&out);
        let item = &newer["update"]["items"][0];
        assert_eq!(item["status"], json!("canceled"));
        assert_eq!(item["delivery"], json!("canceled"));
        assert!(!old(), "the spelling is back once the encode returns");
    }

    #[test]
    fn a_tool_and_a_clone_reach_each_client_in_its_spelling() {
        let tool = ToolState::Licenses {
            pending: vec![PendingLicense {
                id: "android-sdk-license".into(),
                text: "Terms".into(),
                text_sha256: "ab12".into(),
            }],
        };
        let older = for_protocol(OLDER, || serde_json::to_value(&tool).unwrap());
        assert_eq!(older["type"], json!("licences"));
        assert_eq!(older["pending"][0]["id"], json!("android-sdk-license"));
        assert_eq!(serde_json::from_value::<ToolState>(older).unwrap(), tool);
        let newer = for_protocol(US_SPELLING_SINCE, || serde_json::to_value(&tool).unwrap());
        assert_eq!(newer["type"], json!("licenses"));
        assert_eq!(serde_json::from_value::<ToolState>(newer).unwrap(), tool);

        let clone = CloneState::Canceled;
        let older = for_protocol(OLDER, || serde_json::to_value(&clone).unwrap());
        assert_eq!(older, json!({"state": "cancelled"}));
        let newer = for_protocol(US_SPELLING_SINCE, || serde_json::to_value(&clone).unwrap());
        assert_eq!(newer, json!({"state": "canceled"}));
        assert_eq!(serde_json::from_value::<CloneState>(newer).unwrap(), clone);
    }

    #[test]
    fn what_a_peer_from_before_sends_still_reads() {
        assert_eq!(
            serde_json::from_value::<ItemStatus>(json!("cancelled")).unwrap(),
            ItemStatus::Canceled
        );
        assert_eq!(
            serde_json::from_value::<Delivery>(json!("cancelled")).unwrap(),
            Delivery::Canceled
        );
        assert_eq!(
            serde_json::from_value::<CloneState>(json!({"state": "cancelled"})).unwrap(),
            CloneState::Canceled
        );
        let tool = json!({"type": "licences", "pending": []});
        assert_eq!(
            serde_json::from_value::<ToolState>(tool).unwrap(),
            ToolState::Licenses {
                pending: Vec::new()
            }
        );
        let accept = json!({
            "type": "accept_licence",
            "key": IdempotencyKey::derive("accept"),
            "licence": "android-sdk-license",
            "text_sha256": "ab12",
        });
        let accept = serde_json::to_vec(&accept).unwrap();
        let Ok(ClientMessage::AcceptLicense { license, .. }) = ClientMessage::read(&accept) else {
            panic!("the old spelling reads");
        };
        assert_eq!(license, "android-sdk-license");
    }

    #[test]
    fn a_message_that_does_not_read_says_why() {
        let broken = json!({"type": "accept_licence", "key": IdempotencyKey::derive("k")});
        let broken = serde_json::to_vec(&broken).unwrap();
        let err = ClientMessage::read(&broken).unwrap_err().to_string();
        assert!(err.contains("missing field"), "{err}");
        let unknown = br#"{"type": "accept_licenses"}"#;
        let err = ClientMessage::read(unknown).unwrap_err().to_string();
        assert!(err.contains("unknown variant `accept_licenses`"), "{err}");
        let err = serde_json::from_value::<ItemStatus>(json!("cancel")).unwrap_err();
        assert!(
            err.to_string().contains("unknown variant `cancel`"),
            "{err}"
        );
    }

    #[test]
    fn the_other_states_keep_their_names() {
        for (status, name) in [
            (ItemStatus::Pending, "pending"),
            (ItemStatus::Running, "running"),
            (ItemStatus::Waiting, "waiting"),
            (ItemStatus::Completed, "completed"),
            (ItemStatus::Failed, "failed"),
            (ItemStatus::Declined, "declined"),
            (ItemStatus::Interrupted, "interrupted"),
        ] {
            for protocol in [OLDER, US_SPELLING_SINCE] {
                let value = for_protocol(protocol, || serde_json::to_value(status).unwrap());
                assert_eq!(value, json!(name));
                assert_eq!(serde_json::from_value::<ItemStatus>(value).unwrap(), status);
            }
        }
        for (delivery, name) in [
            (Delivery::Sent, "sent"),
            (Delivery::Queued, "queued"),
            (Delivery::Steer, "steer"),
        ] {
            assert_eq!(serde_json::to_value(delivery).unwrap(), json!(name));
        }
        let running = ToolState::running("Downloading".into());
        assert_eq!(
            for_protocol(OLDER, || serde_json::to_value(&running).unwrap()),
            json!({
                "type": "running",
                "message": "Downloading",
                "phase": null,
                "bytes_done": null,
                "bytes_total": null,
            })
        );
    }

    #[test]
    fn the_spelling_is_put_back_after_a_panic() {
        let caught = std::panic::catch_unwind(|| {
            for_protocol(OLDER, || panic!("an encode that fails"));
        });
        assert!(caught.is_err());
        assert!(!old());
    }

    #[test]
    fn spellings_nest() {
        for_protocol(OLDER, || {
            for_protocol(US_SPELLING_SINCE, || assert!(!old()));
            assert!(old());
        });
        assert!(!old());
    }

    #[test]
    fn accepting_a_license_reaches_an_older_maxd_the_old_way() {
        let message = ClientMessage::AcceptLicense {
            key: IdempotencyKey::derive("accept"),
            license: "android-sdk-license".into(),
            text_sha256: "ab12".into(),
        };

        let mut out = Vec::new();
        encode_client_message(&mut out, &message, Some(OLDER)).unwrap();
        let older = decoded(&out);
        assert_eq!(older["type"], json!("accept_licence"));
        assert_eq!(older["licence"], json!("android-sdk-license"));
        assert_eq!(older["text_sha256"], json!("ab12"));
        assert!(older.get("license").is_none());
        // And today's maxd reads it, as one from before sends it.
        let read = ClientMessage::read(&serde_json::to_vec(&older).unwrap()).unwrap();
        assert_eq!(read, message);

        for protocol in [Some(US_SPELLING_SINCE), None] {
            let mut out = Vec::new();
            encode_client_message(&mut out, &message, protocol).unwrap();
            let newer = decoded(&out);
            assert_eq!(newer["type"], json!("accept_license"));
            assert_eq!(newer["license"], json!("android-sdk-license"));
        }
    }
}
