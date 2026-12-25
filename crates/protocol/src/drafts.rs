// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Drafts for a commit message or a pull request's text, since
//! [`crate::message::WRITE_DRAFT_SINCE`]. A client cuts the change down to
//! what a model should read and says what to write. A device writes it with
//! one short run of an account it holds, in which the model has no tools
//! and sees nothing but what was sent. The text goes back to the client,
//! where you edit it before anything uses it.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

/// The most bytes of [`DraftAsk::system`]. It goes on a command line.
pub const MAX_DRAFT_SYSTEM: usize = 8 * 1024;

/// The most bytes of [`DraftAsk::text`], so no draft reads more than about
/// 16,000 tokens.
pub const MAX_DRAFT_TEXT: usize = 64 * 1024;

/// What a model should write, and from what.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct DraftAsk {
    /// What to do. At most [`MAX_DRAFT_SYSTEM`] bytes.
    pub system: String,
    /// What to do it with: the change and how the repository writes its
    /// own. At most [`MAX_DRAFT_TEXT`] bytes.
    pub text: String,
    /// The model, as the account's list names it. With none, Claude Code
    /// takes its smallest, Codex its default and a model server the one its
    /// agents run.
    pub model: Option<String>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::ids::{AccountId, IdempotencyKey};
    use crate::message::{ActionOutcome, WRITE_DRAFT_SINCE};
    use crate::ClientMessage;

    #[test]
    fn a_draft_goes_out_with_its_account_and_comes_back_as_text() {
        let key = IdempotencyKey::generate();
        let write = ClientMessage::WriteDraft {
            key,
            account: AccountId::derive("claude"),
            ask: DraftAsk {
                system: "Write a commit message.".into(),
                text: "The change, 1 files:\nsrc/menu.ts +2 -1".into(),
                model: None,
            },
        };
        assert_eq!(write.since(), WRITE_DRAFT_SINCE);
        assert!(!write.reaches(Some(WRITE_DRAFT_SINCE - 1)));
        assert_eq!(write.action_key(), Some(key));
        let sent = serde_json::to_value(&write).unwrap();
        assert_eq!(sent["type"], "write_draft");
        assert_eq!(sent["ask"]["model"], json!(null));
        assert_eq!(
            serde_json::from_value::<ClientMessage>(sent).unwrap(),
            write
        );

        let drafted = ActionOutcome::Drafted {
            text: "fix: keep the menu open".into(),
        };
        let sent = serde_json::to_value(&drafted).unwrap();
        assert_eq!(
            sent,
            json!({"status": "drafted", "text": "fix: keep the menu open"})
        );
        assert_eq!(
            serde_json::from_value::<ActionOutcome>(sent).unwrap(),
            drafted
        );
    }
}
