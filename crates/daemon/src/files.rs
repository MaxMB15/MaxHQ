// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `Files`: the files of a checkout, for the editor in the app. The server
//! lets only the app and phones whose switch is on ask.

use maxhq_protocol::files::{FilesAnswer, FilesAsk, FilesAt, FilesWhy};
use maxhq_protocol::message::ActionOutcome;

/// Answers one request about the files at `at`.
pub async fn answer(_at: FilesAt, _ask: FilesAsk) -> ActionOutcome {
    ActionOutcome::Files {
        answer: Box::new(FilesAnswer::Refused {
            why: FilesWhy::Unreachable,
            reason: "This maxd doesn't open files for the editor yet.".to_owned(),
        }),
    }
}
