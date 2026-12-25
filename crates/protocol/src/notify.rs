// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Who hears what an agent has to say. Each agent alerts you about
//! everything, only when it needs you, or about nothing, and an agent that
//! starts another one can ask to hear its notifications in your place, as a
//! test of them wants. You decide last: what you pick for an agent stands,
//! whatever the agent that started it asked for.
//!
//! The agent's own `maxd` settles it in one place, `maxhq_core::notify`,
//! and shows the result on the agent, so the bell, the badges, the Mac's
//! notifications and the phones all follow the same answer. Since
//! [`crate::message::QUIET_AGENTS_SINCE`].

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::notices::NoticeKind;
use crate::phones::PushKind;

/// Which of an agent's notifications reach you, from the most to the
/// fewest.
#[derive(
    Clone,
    Copy,
    Debug,
    Default,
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
pub enum NotifyLevel {
    /// Each one: prompts, errors, finished turns, updates and limits.
    #[default]
    Everything,
    /// Only what waits on you: a permission, a question, an action or an
    /// error.
    NeedsYou,
    /// None. A prompt still shows under Needs you and still counts.
    Nothing,
}

impl NotifyLevel {
    /// The one of the two that lets the fewest through.
    #[must_use]
    pub fn quieter(self, other: Self) -> Self {
        self.max(other)
    }

    /// Whether it's the default, which goes unsaid.
    #[must_use]
    pub fn is_everything(&self) -> bool {
        *self == Self::Everything
    }
}

/// Who an agent that starts another one asked to hear that agent's
/// notifications. It never makes an agent louder than your settings do.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum NotifyAsk {
    /// You, as your settings say.
    #[default]
    Owner,
    /// You, but only what waits on you. An agent you set that way passes
    /// it on to those it starts.
    NeedsOwner,
    /// The agent that started it, in your place.
    Starter,
    /// Nobody.
    None,
}

impl NotifyAsk {
    /// The most that reaches you of an agent started with this.
    #[must_use]
    pub fn level(self) -> NotifyLevel {
        match self {
            Self::Owner => NotifyLevel::Everything,
            Self::NeedsOwner => NotifyLevel::NeedsYou,
            Self::Starter | Self::None => NotifyLevel::Nothing,
        }
    }

    /// What an agent passes on to one it starts with `asked`, when it was
    /// started with this itself and you picked `own` for it: a test's agents
    /// stay with the test, and those of an agent you turned down stay down.
    #[must_use]
    pub fn passed_on(self, own: Option<NotifyLevel>, asked: Self) -> Self {
        let kept = match (asked, self) {
            (Self::Starter | Self::None, _) | (Self::NeedsOwner, Self::Owner) => asked,
            _ => self,
        };
        match own {
            Some(NotifyLevel::Nothing) if kept.level() < NotifyLevel::Nothing => Self::None,
            Some(NotifyLevel::NeedsYou) if kept.level() < NotifyLevel::NeedsYou => Self::NeedsOwner,
            _ => kept,
        }
    }

    /// Whether it's the default, which goes unsaid.
    #[must_use]
    pub fn is_owner(&self) -> bool {
        *self == Self::Owner
    }
}

/// What settled which of an agent's notifications reach you.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum NotifyBy {
    /// You picked it for this agent.
    You,
    /// The agent or task that started it asked for it.
    Starter,
    /// The agent or task that started it asked for quiet, but nobody hears
    /// it there: that agent is gone, down, at its limit or out of reach. So
    /// what waits on you comes to you.
    Unheard,
    /// The program that started the session did, with `MAXHQ_NOTIFY=none`
    /// in its environment.
    Program,
    /// You ignored the place it runs in, which is no project of yours.
    Ignored,
    /// The project's setting.
    Project,
    /// The device's setting for sessions nobody started through MaxHQ, in a
    /// folder that's no project of yours.
    Elsewhere,
    /// The device's setting for every agent.
    Device,
}

/// Which of an agent's notifications reach you, as its device's `maxd`
/// settled it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentNotify {
    /// What reaches you.
    pub level: NotifyLevel,
    /// What settled that.
    pub by: NotifyBy,
    /// Whether the program that started the session asked for quiet, which
    /// holds once you clear your own pick.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub hushed: bool,
}

/// One device's settings for who hears its agents.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(default)]
pub struct NotifySettings {
    /// What reaches you of an agent when neither you, its project nor the
    /// agent that started it says otherwise.
    pub agents: NotifyLevel,
    /// The same for a session nobody started through MaxHQ, such as a
    /// script's, in a folder that's no project of yours. Never more than
    /// `agents`.
    pub elsewhere: NotifyLevel,
    /// Whether an agent may start one whose notifications don't reach you.
    /// Off, you hear those agents too, whatever they were started with.
    pub quiet_agents: bool,
}

impl Default for NotifySettings {
    fn default() -> Self {
        Self {
            agents: NotifyLevel::Everything,
            elsewhere: NotifyLevel::NeedsYou,
            quiet_agents: true,
        }
    }
}

impl NotifySettings {
    /// Whether these are the defaults, which go unsaid.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// A notification of an agent's that went to the agent that started it, as
/// you would have seen it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct StarterNote {
    /// What it's about.
    pub kind: NoticeKind,
    /// Its title, which is the agent's.
    pub title: String,
    /// Where the agent runs, as the notification names it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    /// What it says.
    pub text: String,
    /// Whether it reached you as well, since you turned the agent's
    /// notifications on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub yours_too: bool,
}

/// Why an agent counts on the badge and in the bell.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum Counted {
    /// It waits on your answer, or on something it asked you to do.
    Waiting,
    /// It finished a turn you haven't opened.
    Finished,
    /// It posted an update.
    Update,
    /// It failed, or a prompt reports an error.
    Failed,
}

/// What of an agent reaches you at one level.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
pub struct Reach {
    /// The kinds of alert that do.
    pub alerts: Vec<PushKind>,
    /// What counts on the badge and in the bell. One that waits on you
    /// always does: no agent works behind your back.
    pub counts: Vec<Counted>,
}

/// What reaches you at each level, for the apps, which count and buzz from
/// the view.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
pub struct Reaches {
    /// At [`NotifyLevel::Everything`].
    pub everything: Reach,
    /// At [`NotifyLevel::NeedsYou`].
    pub needs_you: Reach,
    /// At [`NotifyLevel::Nothing`].
    pub nothing: Reach,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_quiet_agents_agents_stay_quiet() {
        use NotifyAsk::{NeedsOwner, None, Owner, Starter};
        use NotifyLevel::{Everything, NeedsYou, Nothing};
        for (parent, own, asked, passed) in [
            (Owner, Option::None, Owner, Owner),
            (Owner, Option::None, Starter, Starter),
            (Owner, Option::None, NeedsOwner, NeedsOwner),
            // Leaving it out, or asking for you, keeps what the caller has.
            (Starter, Option::None, Owner, Starter),
            (Starter, Option::None, NeedsOwner, Starter),
            (None, Option::None, Owner, None),
            (None, Option::None, Starter, Starter),
            (NeedsOwner, Option::None, Owner, NeedsOwner),
            // What you picked for the caller counts for its agents too, but
            // turning a test's agent on doesn't turn on those it starts.
            (Owner, Some(Nothing), Owner, None),
            (Owner, Some(NeedsYou), Owner, NeedsOwner),
            (Owner, Some(Nothing), Starter, Starter),
            (Starter, Some(Everything), Owner, Starter),
            (Starter, Some(NeedsYou), Owner, Starter),
            (NeedsOwner, Some(Nothing), Owner, None),
            (Owner, Some(Everything), Owner, Owner),
        ] {
            assert_eq!(
                parent.passed_on(own, asked),
                passed,
                "{parent:?} {own:?} {asked:?}"
            );
        }
    }

    #[test]
    fn settings_from_before_read_as_the_defaults() {
        let read: NotifySettings = serde_json::from_value(json!({})).unwrap();
        assert!(read.is_default());
        let read: NotifySettings =
            serde_json::from_value(json!({ "elsewhere": "nothing" })).unwrap();
        assert_eq!(read.elsewhere, NotifyLevel::Nothing);
        assert!(read.quiet_agents);
    }
}
