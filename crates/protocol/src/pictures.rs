// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How pictures are fitted to what each vendor's agents take, as a
//! device's settings say, since [`crate::message::PICTURE_SETTINGS_SINCE`].
//! `maxd` fits a picture as it stages it for an agent (see
//! [`crate::timeline::AttachmentRef::fitted`]): a format the agent can't
//! read is converted, and one past the vendor's long edge or size cap is
//! shrunk. Each vendor's default comes from its own documentation, and
//! one that says nothing gets [`SHARED_LONG_EDGE`] and [`SHARED_SIZE_KB`].

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::model::Vendor;

/// The long edge, in pixels, for a vendor whose documentation gives none.
pub const SHARED_LONG_EDGE: u32 = 2000;

/// The size cap, in kilobytes, for a vendor whose documentation gives
/// none: 5 MB once base64 adds a third.
pub const SHARED_SIZE_KB: u32 = 3750;

/// The long edges the settings take, in pixels.
pub const LONG_EDGES: std::ops::RangeInclusive<u32> = 400..=8000;

/// The size caps the settings take, in kilobytes.
pub const SIZE_KBS: std::ops::RangeInclusive<u32> = 100..=20_000;

/// Whose limits a picture is fitted to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PictureVendor {
    /// Claude Code signed in to Anthropic.
    Claude,
    /// The Codex CLI.
    Codex,
    /// Cursor's CLI.
    Cursor,
    /// Claude Code on a hosted model server, such as OpenRouter.
    OpenRouter,
    /// Claude Code on a model server you run, such as llama.cpp or Ollama.
    Local,
    /// Any other agent, or a picture staged with no agent named.
    Other,
}

impl PictureVendor {
    /// Every vendor, in the order the settings list them.
    pub const ALL: [Self; 6] = [
        Self::Claude,
        Self::Codex,
        Self::Cursor,
        Self::OpenRouter,
        Self::Local,
        Self::Other,
    ];

    /// The vendor whose limits an agent's pictures meet. `server` says
    /// whether its account runs on a model server, and whether that one is
    /// hosted.
    #[must_use]
    pub fn of(vendor: Vendor, server: Option<bool>) -> Self {
        match (vendor, server) {
            (Vendor::Claude, Some(true)) => Self::OpenRouter,
            (Vendor::Claude, Some(false)) => Self::Local,
            (Vendor::Claude, None) => Self::Claude,
            (Vendor::Codex, _) => Self::Codex,
            (Vendor::Cursor, _) => Self::Cursor,
            (Vendor::Acp, _) => Self::Other,
        }
    }

    /// The long edge, in pixels, and the size cap, in kilobytes, the
    /// vendor's documentation gives.
    ///
    /// - Claude: the API shrinks past 2576 pixels on its newest models and
    ///   takes 5 MB a picture once encoded on some of its hosts.
    /// - Codex: the CLI and the API fit pictures within 2048 pixels and
    ///   give no size cap.
    /// - Cursor, OpenRouter and model servers you run give neither.
    #[must_use]
    pub fn default_limits(self) -> (u32, u32) {
        match self {
            Self::Claude => (2576, SHARED_SIZE_KB),
            Self::Codex => (2048, SHARED_SIZE_KB),
            Self::Cursor | Self::OpenRouter | Self::Local | Self::Other => {
                (SHARED_LONG_EDGE, SHARED_SIZE_KB)
            }
        }
    }
}

/// A vendor's default limits, which the apps show as its Default.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct PictureDefault {
    /// The vendor.
    pub vendor: PictureVendor,
    /// The long edge, in pixels.
    pub long_edge: u32,
    /// The size cap, in kilobytes.
    pub size_kb: u32,
}

/// Every vendor's default limits, in the order the settings list them.
#[must_use]
pub fn defaults() -> Vec<PictureDefault> {
    PictureVendor::ALL
        .iter()
        .map(|&vendor| {
            let (long_edge, size_kb) = vendor.default_limits();
            PictureDefault {
                vendor,
                long_edge,
                size_kb,
            }
        })
        .collect()
}

/// One vendor's limits as the settings change them. Each left unset takes
/// the vendor's default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PictureLimit {
    /// The longest edge a picture goes at, in pixels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub long_edge: Option<u32>,
    /// The most a picture goes as, in kilobytes of 1000 bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_kb: Option<u32>,
}

impl PictureLimit {
    /// Whether both are unset.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// What a picture is fitted to: a long edge and a size cap.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PictureTarget {
    /// The longest edge, in pixels.
    pub long_edge: u32,
    /// The most bytes.
    pub bytes: u32,
}

/// The device's choices for fitting pictures, kept in
/// [`crate::model::DeviceSettings::pictures`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(default)]
pub struct PictureSettings {
    /// Whether pictures are fitted at all. Off sends each one as it came,
    /// and an agent may refuse a large one.
    pub fit: bool,
    /// Claude Code's limits.
    #[serde(skip_serializing_if = "PictureLimit::is_default")]
    pub claude: PictureLimit,
    /// Codex's limits.
    #[serde(skip_serializing_if = "PictureLimit::is_default")]
    pub codex: PictureLimit,
    /// Cursor's limits.
    #[serde(skip_serializing_if = "PictureLimit::is_default")]
    pub cursor: PictureLimit,
    /// A hosted model server's limits.
    #[serde(skip_serializing_if = "PictureLimit::is_default")]
    pub open_router: PictureLimit,
    /// The limits of a model server you run.
    #[serde(skip_serializing_if = "PictureLimit::is_default")]
    pub local: PictureLimit,
    /// The limits for any other agent.
    #[serde(skip_serializing_if = "PictureLimit::is_default")]
    pub other: PictureLimit,
}

impl Default for PictureSettings {
    fn default() -> Self {
        Self {
            fit: true,
            claude: PictureLimit::default(),
            codex: PictureLimit::default(),
            cursor: PictureLimit::default(),
            open_router: PictureLimit::default(),
            local: PictureLimit::default(),
            other: PictureLimit::default(),
        }
    }
}

impl PictureSettings {
    /// Whether every choice is the default, which the settings leave out.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The vendor's limits as set.
    #[must_use]
    pub fn limit(&self, vendor: PictureVendor) -> PictureLimit {
        match vendor {
            PictureVendor::Claude => self.claude,
            PictureVendor::Codex => self.codex,
            PictureVendor::Cursor => self.cursor,
            PictureVendor::OpenRouter => self.open_router,
            PictureVendor::Local => self.local,
            PictureVendor::Other => self.other,
        }
    }

    /// What a picture for `vendor` is fitted to, or none when fitting is
    /// off. A value out of range is taken as the nearest one in it.
    #[must_use]
    pub fn target(&self, vendor: PictureVendor) -> Option<PictureTarget> {
        if !self.fit {
            return None;
        }
        let set = self.limit(vendor);
        let (long_edge, size_kb) = vendor.default_limits();
        let long_edge = set
            .long_edge
            .unwrap_or(long_edge)
            .clamp(*LONG_EDGES.start(), *LONG_EDGES.end());
        let size_kb = set
            .size_kb
            .unwrap_or(size_kb)
            .clamp(*SIZE_KBS.start(), *SIZE_KBS.end());
        Some(PictureTarget {
            long_edge,
            bytes: size_kb.saturating_mul(1000),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_vendor_gets_its_own_target() {
        let settings = PictureSettings::default();
        let target = |vendor| settings.target(vendor).unwrap();
        assert_eq!(
            target(PictureVendor::Claude),
            PictureTarget {
                long_edge: 2576,
                bytes: 3_750_000
            }
        );
        assert_eq!(target(PictureVendor::Codex).long_edge, 2048);
        for vendor in [
            PictureVendor::Cursor,
            PictureVendor::OpenRouter,
            PictureVendor::Local,
            PictureVendor::Other,
        ] {
            assert_eq!(
                target(vendor),
                PictureTarget {
                    long_edge: 2000,
                    bytes: 3_750_000
                }
            );
        }
    }

    #[test]
    fn a_set_limit_wins_within_range_and_off_fits_nothing() {
        let mut settings = PictureSettings {
            codex: PictureLimit {
                long_edge: Some(1024),
                size_kb: Some(900_000),
            },
            ..PictureSettings::default()
        };
        assert_eq!(
            settings.target(PictureVendor::Codex),
            Some(PictureTarget {
                long_edge: 1024,
                bytes: 20_000_000
            })
        );
        settings.fit = false;
        assert!(PictureVendor::ALL
            .iter()
            .all(|vendor| settings.target(*vendor).is_none()));
    }

    #[test]
    fn an_agent_meets_its_vendors_limits() {
        assert_eq!(
            PictureVendor::of(Vendor::Claude, None),
            PictureVendor::Claude
        );
        assert_eq!(
            PictureVendor::of(Vendor::Claude, Some(true)),
            PictureVendor::OpenRouter
        );
        assert_eq!(
            PictureVendor::of(Vendor::Claude, Some(false)),
            PictureVendor::Local
        );
        assert_eq!(
            PictureVendor::of(Vendor::Codex, Some(true)),
            PictureVendor::Codex
        );
        assert_eq!(
            PictureVendor::of(Vendor::Cursor, None),
            PictureVendor::Cursor
        );
        assert_eq!(PictureVendor::of(Vendor::Acp, None), PictureVendor::Other);
    }

    #[test]
    fn the_defaults_are_left_out_and_read_back() {
        let settings = PictureSettings::default();
        assert_eq!(
            serde_json::to_value(&settings).unwrap(),
            serde_json::json!({"fit": true})
        );
        let read: PictureSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(read, settings);
        let mut set = PictureSettings {
            fit: false,
            ..PictureSettings::default()
        };
        set.cursor.long_edge = Some(1500);
        let json = serde_json::to_value(&set).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"fit": false, "cursor": {"long_edge": 1500}})
        );
        assert_eq!(
            serde_json::from_value::<PictureSettings>(json).unwrap(),
            set
        );
    }
}
