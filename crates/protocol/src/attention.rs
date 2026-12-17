// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Things an agent needs from you, and your answers.
//!
//! The desktop app, the phone and the CLI's own prompt can all answer the same
//! event. The first answer wins, and the others get [`AnswerOutcome::AlreadyAnswered`].

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::actions::{ActionMark, ActionResponse};
use crate::ids::{AgentId, AttentionId, ClientId, DeviceId};
use crate::time::Timestamp;
use crate::timeline::{Question, QuestionAnswer};

/// `text` with what it would hide spelled out, as in `[U+202E]`: control characters
/// other than a line break or a tab, soft hyphens, zero-width and direction marks, and
/// tag characters. Those can change what a prompt seems to say without showing anything.
pub fn show_hidden(text: &str) -> String {
    let mut shown = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\u{0}'..='\u{8}'
            | '\u{b}'..='\u{1f}'
            | '\u{7f}'..='\u{9f}'
            | '\u{ad}'
            | '\u{61c}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}'
            | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{e0000}'..='\u{e007f}' => {
                shown.push_str(&format!("[U+{:04X}]", c as u32));
            }
            c => shown.push(c),
        }
    }
    shown
}

/// What kind of attention an agent needs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AttentionKind {
    /// Asks to run a tool, such as a shell command or a file edit.
    Permission,
    /// Asks you a question.
    Question,
    /// Finished a turn.
    Done,
    /// Stopped on an error.
    Error,
    /// Asks you to do something outside the chat, such as plug a phone in
    /// or type an address, with its [`AttentionEvent::action`]. Since
    /// [`crate::message::ACTIONS_SINCE`]; an older client gets
    /// [`AttentionKind::Question`] instead, as
    /// [`AttentionEvent::for_protocol`] shapes it.
    Action,
}

/// One answer you can pick.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AttentionOption {
    /// Sent back in [`AttentionAnswer::Option`].
    pub id: String,
    /// Shown on the button.
    pub label: String,
    /// What the agent says this option does, where it says: `allow_once`,
    /// `allow_always`, `reject_once` or `reject_always`. It decides over the
    /// label, which can say anything. An older peer leaving it out reads as
    /// not said, and the id and label decide.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub kind: Option<String>,
}

/// Something an agent needs from you.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AttentionEvent {
    /// Stable, so a notification can open the event days later.
    pub id: AttentionId,
    /// The agent asking.
    pub agent: AgentId,
    /// What it's asking for.
    pub kind: AttentionKind,
    /// One line for the notification and the inbox.
    pub summary: String,
    /// The answers you can pick, in order.
    pub options: Vec<AttentionOption>,
    /// Whether a typed answer is allowed as well as the options.
    pub accepts_text: bool,
    /// When the agent asked.
    pub created_at: Timestamp,
    /// When the question stops mattering, such as when the CLI's own prompt
    /// times out.
    pub expires_at: Option<Timestamp>,
    /// What an [`AttentionKind::Action`] asks, with its clocks. None for
    /// every other kind, and from a `maxd` from before
    /// [`crate::message::ACTIONS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<Box<ActionMark>>,
    /// Set when the device that runs the MaxHQ app asks this about an agent
    /// on another device, whose timeline it can't put a card in. A client
    /// shows the question with that agent and answers the device that asks.
    /// None for every other event. An older client takes the event for one
    /// about an agent this device doesn't run, and leaves it out. Since
    /// [`crate::message::MOVE_FROM_ELSEWHERE_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub away: Option<Box<AwayAsk>>,
}

/// A question the device that runs the MaxHQ app asks about an agent on
/// another device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AwayAsk {
    /// The device that asks, which runs the MaxHQ app and takes the answer.
    pub home: DeviceId,
    /// The device the agent runs on.
    pub device: DeviceId,
    /// The question, as a [`crate::timeline::ItemBody::Question`] in the
    /// agent's timeline would ask it.
    pub question: Question,
}

impl AttentionEvent {
    /// Shapes the event for a client speaking `protocol`, which can't read
    /// a newer kind: an older one would drop the whole event. An action
    /// reads as a question there that takes a typed answer, which `maxd`
    /// takes as Done with a note.
    pub fn for_protocol(&mut self, protocol: u32) {
        if protocol >= crate::message::ACTIONS_SINCE {
            return;
        }
        if self.kind == AttentionKind::Action {
            self.kind = AttentionKind::Question;
            self.accepts_text = true;
            self.action = None;
        }
    }

    /// Whether it's an action an agent asked you to do.
    #[must_use]
    pub fn is_action(&self) -> bool {
        self.kind == AttentionKind::Action
    }
}

/// Your answer to an event.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AttentionAnswer {
    /// Picks one of the event's options.
    Option {
        /// An [`AttentionOption::id`] from the event.
        id: String,
    },
    /// A typed answer.
    Text {
        /// What you typed.
        text: String,
    },
    /// Answers to an agent's questions, as a
    /// [`crate::timeline::ItemBody::Question`] asks them.
    Questions {
        /// One for each question you answered.
        answers: Vec<QuestionAnswer>,
    },
    /// Turns the request down without an answer and ends the turn, as Esc
    /// does in the CLI, so a message you queued starts the next turn. Its
    /// item ends [`crate::timeline::ItemStatus::Declined`] with nothing
    /// decided or answered. A `maxd` from before
    /// [`crate::message::DISMISS_SINCE`] can't read it. On an action it
    /// closes the card without waking the agent, which hears with your
    /// next message.
    Dismiss,
    /// Answers an [`AttentionKind::Action`]. A `maxd` from before
    /// [`crate::message::ACTIONS_SINCE`] can't read it.
    Action {
        /// What you did.
        reply: ActionResponse,
    },
}

/// What happened to an answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum AnswerOutcome {
    /// Yours was first, and the agent has it.
    Accepted,
    /// Someone answered first.
    AlreadyAnswered {
        /// When the first answer arrived.
        answered_at: Timestamp,
        /// The client that sent it.
        answered_by: ClientId,
        /// What that client runs on, as you named it: a phone's name, or
        /// the computer the app runs on, so a card can say "Done on
        /// iPhone". None for an answer from the agent's own terminal, or
        /// from a client `maxd` couldn't name, and from a `maxd` before
        /// [`crate::message::ANSWERED_ON_SINCE`].
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        answered_on: Option<String>,
    },
    /// The event expired before the answer arrived.
    Expired,
    /// `maxd` has no event with that ID.
    UnknownEvent,
    /// `maxd` didn't take the answer, such as a value that isn't the kind
    /// an action asks for, and says why. The event stays open. Since
    /// [`crate::message::ACTIONS_SINCE`]; an older client reads it as
    /// [`AnswerOutcome::Unknown`].
    Refused {
        /// Why, for a person to read.
        reason: String,
    },
    /// An outcome from a newer `maxd`. The answer arrived, and what it came
    /// to needs a newer app to show.
    Unknown,
}
