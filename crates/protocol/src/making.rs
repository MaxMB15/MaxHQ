// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A place a move makes on the device the agent goes to, when the agent's
//! project isn't there yet: a container workspace or a checkout in a folder.
//! Since [`crate::message::MOVE_MAKES_SINCE`].
//!
//! The device the agent goes to says what it could make ([`MakeOffer`]), the
//! card shows that, and only your yes on that card has it made. What you
//! said yes to is a [`NewPlace`], word for word: a device that would make
//! anything else by then makes nothing. The device that runs the MaxHQ app
//! asks for it under the move's key, over and over until it's made, so a
//! restart on either side goes on with the same one.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::agents::{AgentAt, MoveCheck};
use crate::ids::{AccountId, DeviceId, IdempotencyKey, ProjectId, WorkspaceId};
use crate::work::MoveWork;

/// A place a move makes, as the card shows it and your yes holds it to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct NewPlace {
    /// The workspace it becomes.
    pub workspace: WorkspaceId,
    /// A container or a checkout.
    pub kind: PlaceKind,
    /// Where the project's code comes from.
    pub code: CodeFrom,
    /// About how many bytes of disk it takes: the code, and for a container
    /// what's installed in it and its image when that isn't there yet.
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
    /// Whether `bytes` counts the project's code. It doesn't when nobody
    /// could tell how big that is.
    pub sized: bool,
}

/// What kind of place a move makes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PlaceKind {
    /// A container workspace, in the device's Incus.
    Container {
        /// The container's name, such as `mhq-app`.
        name: String,
        /// The image it starts from, such as `images:debian/13`.
        image: String,
        /// Whether that image is on the device already.
        image_there: bool,
        /// The storage pool it's made on.
        pool: String,
        /// Its soft memory limit in bytes, or none when it has none.
        #[specta(type = Option<specta_typescript::Number>)]
        memory: Option<u64>,
        /// Whether it starts when the device does.
        starts_with_device: bool,
    },
    /// A checkout in a folder of the device itself.
    Checkout {
        /// The folder, by its full path.
        folder: String,
    },
}

/// Where the code of a place a move makes comes from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "from", rename_all = "snake_case")]
pub enum CodeFrom {
    /// It's cloned from the project's remote.
    Remote {
        /// The remote, with any credentials taken out.
        url: String,
    },
    /// It comes from the device the agent leaves, over MaxHQ's own link,
    /// since the device it goes to can't reach a remote that has it.
    Device,
}

/// One place a device could make for an agent, and what the agent would run
/// as there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MakeOption {
    /// The place.
    pub place: NewPlace,
    /// What the agent runs as there, with the device's room. What it's
    /// short of counts what gets made. Where the agent's work would land is
    /// foreseen, since nothing is there yet.
    pub check: MoveCheck,
    /// What becomes of the work in the agent's folder, or none when there is
    /// none. The device that runs the MaxHQ app fills it in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<MoveWork>, optional)]
    pub work: Option<Box<MoveWork>>,
}

/// What a device could make for an agent whose project it lacks.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MakeOffer {
    /// The places, the one the device recommends first. One this build can't
    /// read is left out.
    #[serde(deserialize_with = "crate::tolerant::list")]
    #[specta(type = Vec<MakeOption>)]
    pub options: Vec<MakeOption>,
    /// Why it recommends the first.
    #[serde(default, deserialize_with = "crate::tolerant::or_unknown")]
    #[specta(type = MakeWhy)]
    pub why: MakeWhy,
}

/// Why a device recommends one place over the other.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum MakeWhy {
    /// A container keeps the agent away from your other files there.
    Contained,
    /// The agents on the device work in folders.
    Folders,
    /// It's the only one the device can make, or a reason this build can't
    /// read.
    #[default]
    Only,
}

/// What a device knows of the project an agent works in, for the one the
/// agent goes to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ProjectLook {
    /// The project.
    pub project: ProjectId,
    /// Its name.
    pub name: String,
    /// Its remote, if it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
    /// About how many bytes a checkout of it takes, when the device could
    /// tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<specta_typescript::Number>, optional)]
    pub bytes: Option<u64>,
    /// How many of those are its files, which each worktree has again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<specta_typescript::Number>, optional)]
    pub files: Option<u64>,
    /// Whether the device can send the code itself.
    #[serde(default)]
    pub sends: bool,
    /// Whether nothing the agent works on is on the remote, as far as the
    /// device knows: it was never pushed, or there's no remote. What it
    /// sends then is every branch it has.
    #[serde(default)]
    pub unpushed: bool,
    /// The branch a checkout of what it sends starts on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub starts: Option<String>,
}

/// What the device that runs the MaxHQ app asks of the one an agent goes to,
/// to find out what it could make.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MakeAsk {
    /// The project.
    pub project: ProjectLook,
    /// The account the agent runs under there.
    pub account: AccountId,
    /// The model there, or none for the account's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// What you said yes to, for the device that makes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MakeOrder {
    /// What was asked when the card was drawn.
    pub ask: MakeAsk,
    /// The place you picked on it.
    pub place: NewPlace,
}

/// How making a place stands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "at", rename_all = "snake_case")]
pub enum MakeStands {
    /// The device makes it.
    Making {
        /// The step it's at, in a few words.
        step: String,
        /// How many steps are done.
        done: u32,
        /// How many there are, or 0 when that isn't known.
        of: u32,
        /// How far along the step is, from 0 to 100, when that's known.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        percent: Option<u8>,
    },
    /// It waits for the code from the device the agent leaves.
    WantsCode,
    /// It's there, and the move goes on once the agent is ready.
    Made,
    /// It ended without the move, and what it made is gone again. Only the
    /// device that runs the MaxHQ app says so, until you dismiss it.
    Ended {
        /// Why, for a person to read.
        reason: String,
    },
}

/// A place that's being made for a move you let go, which the device that
/// runs the MaxHQ app shows with the agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MoveMaking {
    /// Names the move.
    pub key: IdempotencyKey,
    /// The agent, where it is.
    pub agent: AgentAt,
    /// The device it goes to.
    pub to: DeviceId,
    /// What's made.
    pub place: NewPlace,
    /// How it stands.
    pub stands: MakeStands,
}

impl NewPlace {
    /// What it goes by: the container's name or the folder's path.
    #[must_use]
    pub fn name(&self) -> &str {
        match &self.kind {
            PlaceKind::Container { name, .. } => name,
            PlaceKind::Checkout { folder } => folder,
        }
    }

    /// Whether it's a container.
    #[must_use]
    pub fn is_container(&self) -> bool {
        matches!(self.kind, PlaceKind::Container { .. })
    }

    /// Whether a device that would make `now` still makes what you said yes
    /// to. The sizes are estimates, and the image may have come meanwhile,
    /// so those may differ.
    #[must_use]
    pub fn same_as(&self, now: &Self) -> bool {
        let kind = |place: &Self| {
            let mut kind = place.kind.clone();
            if let PlaceKind::Container { image_there, .. } = &mut kind {
                *image_there = false;
            }
            kind
        };
        self.workspace == now.workspace && self.code == now.code && kind(self) == kind(now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::{AgentControls, MoveTo};
    use crate::ids::AgentId;
    use crate::message::{ActionOutcome, AgentPlace, ClientMessage, MOVE_MAKES_SINCE};
    use crate::model::DeviceSettingChange;
    use serde_json::json;

    fn container(memory: Option<u64>) -> NewPlace {
        NewPlace {
            workspace: WorkspaceId::derive("boxed"),
            kind: PlaceKind::Container {
                name: "mhq-app".into(),
                image: "images:debian/13".into(),
                image_there: false,
                pool: "agents".into(),
                memory,
                starts_with_device: true,
            },
            code: CodeFrom::Remote {
                url: "https://example.com/team/app.git".into(),
            },
            bytes: 3 << 30,
            sized: true,
        }
    }

    #[test]
    fn a_place_is_the_one_you_saw_only_while_nothing_that_matters_changed() {
        let saw = container(Some(8 << 30));
        let mut now = saw.clone();
        now.bytes += 1;
        now.sized = false;
        if let PlaceKind::Container { image_there, .. } = &mut now.kind {
            *image_there = true;
        }
        assert!(saw.same_as(&now), "an estimate and the image may change");
        assert!(!saw.same_as(&container(Some(4 << 30))), "its memory limit");
        assert!(!saw.same_as(&NewPlace {
            code: CodeFrom::Device,
            ..saw.clone()
        }));
        assert!(!saw.same_as(&NewPlace {
            workspace: WorkspaceId::derive("other"),
            ..saw.clone()
        }));
    }

    #[test]
    fn only_a_maxd_that_makes_places_is_asked_to() {
        let at = || IdempotencyKey::derive("k");
        let moves = |make| ClientMessage::MoveAgent {
            key: at(),
            agent: AgentId::derive("a"),
            from: DeviceId::derive("mac"),
            to: MoveTo {
                device: DeviceId::derive("devbox"),
                account: AccountId::derive("work"),
                model: None,
                place: AgentPlace::Workspace {
                    workspace: WorkspaceId::derive("boxed"),
                },
                mode: None,
            },
            stop: false,
            work: None,
            make,
        };
        assert!(moves(None).since() < MOVE_MAKES_SINCE);
        let made = moves(Some(Box::new(container(None))));
        assert_eq!(made.since(), MOVE_MAKES_SINCE);
        let stop = ClientMessage::StopMaking {
            key: at(),
            making: at(),
        };
        assert_eq!(stop.since(), MOVE_MAKES_SINCE);
        let change = DeviceSettingChange::CheckoutFolder { value: None };
        assert_eq!(change.since(), MOVE_MAKES_SINCE);
        // What an older peer leaves out reads as nothing being made.
        let controls = json!({"device": DeviceId::derive("mac"), "grants": []});
        let controls: AgentControls = serde_json::from_value(controls).expect("it reads");
        assert!(controls.making.is_empty());
    }

    #[test]
    fn an_offer_from_a_newer_device_still_reads() {
        const { assert!(MOVE_MAKES_SINCE <= crate::PROTOCOL_VERSION) };
        let offer = json!({"options": [], "why": "something_new"});
        let offer: MakeOffer = serde_json::from_value(offer).expect("it reads");
        assert_eq!(offer.why, MakeWhy::Only);
        let stands = json!({"status": "make_stands", "stands": {"at": "made"}});
        assert_eq!(
            serde_json::from_value::<ActionOutcome>(stands).expect("it reads"),
            ActionOutcome::MakeStands {
                stands: MakeStands::Made
            }
        );
    }
}
