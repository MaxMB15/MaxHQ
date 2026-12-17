// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Whose a change is. Between two saves a file can have changed in a turn of
//! the agent, or between its turns, or while another agent worked there, or
//! when nobody was looking. Only a file that changed in the agent's own
//! turns and nowhere else goes back without a question, so each save since
//! is compared with the next one, and the worst answer for a file stands.

use std::collections::HashMap;

use maxhq_protocol::ids::AgentId;
use tracing::warn;

use super::{Differs, Save, Saves, TurnSaves, Unreadable};
use crate::checkout::RelPath;

/// Something that went on in an agent's checkout since a save.
#[derive(Clone, Debug)]
pub(crate) enum Past {
    /// A turn of the agent.
    Turn(Box<TurnSaves>),
    /// A turn of the agent without saves.
    Unsaved,
}

/// Who changed a file, from the best answer to the worst.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Whose {
    /// Only the agent, in its turns.
    Turns,
    /// Nobody can tell.
    Unknown,
    /// The agent, or one of these, which worked there during the same turn.
    Others(Vec<AgentId>),
    /// Someone else, between the agent's turns or after the last one.
    Since,
}

impl Whose {
    /// Adds what else is known of the same file.
    fn and(self, more: Self) -> Self {
        match (self, more) {
            (Self::Since, _) | (_, Self::Since) => Self::Since,
            (Self::Others(mut one), Self::Others(two)) => {
                for agent in two {
                    if !one.contains(&agent) {
                        one.push(agent);
                    }
                }
                Self::Others(one)
            }
            (Self::Others(one), _) | (_, Self::Others(one)) => Self::Others(one),
            (Self::Unknown, _) | (_, Self::Unknown) => Self::Unknown,
            (Self::Turns, Self::Turns) => Self::Turns,
        }
    }
}

/// A file that isn't as it was, and who changed it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Traced {
    /// Where it is, with what it was and what it is now.
    pub(crate) differs: Differs,
    pub(crate) whose: Whose,
}

/// A stretch of time between two saves.
struct Span<'a> {
    from: &'a Save,
    to: &'a Save,
    /// Who a change in it is by.
    whose: Whose,
}

impl Saves {
    /// The files that differ between two saves of a checkout, with who
    /// changed each in the `past` between them, oldest first. This blocks.
    pub(crate) fn trace(
        &self,
        from: &Save,
        past: &[Past],
        now: &Save,
    ) -> Result<Vec<Traced>, Unreadable> {
        let differs = self.between(from, now)?;
        let spans = spans(from, past, now);
        let pairs: Vec<(&Save, &Save)> = spans.iter().map(|span| (span.from, span.to)).collect();
        let mut whose: HashMap<RelPath, Whose> = HashMap::new();
        match self.differences(&pairs) {
            Ok(between) => {
                for (span, between) in spans.iter().zip(between) {
                    for one in between {
                        let so_far = whose.remove(&one.path).unwrap_or(Whose::Turns);
                        whose.insert(one.path, so_far.and(span.whose.clone()));
                    }
                }
            }
            // Without one of the saves in between, nobody can tell.
            Err(err) => warn!(?err, "couldn't read the saves between two others"),
        }
        Ok(differs
            .into_iter()
            .map(|differs| Traced {
                whose: whose.remove(&differs.path).unwrap_or(Whose::Unknown),
                differs,
            })
            .collect())
    }
}

/// The stretches of time between the saves in `past`.
fn spans<'a>(from: &'a Save, past: &'a [Past], now: &'a Save) -> Vec<Span<'a>> {
    let mut spans = Vec::new();
    let mut last = from;
    // Set once a turn went by with no save after it.
    let mut unseen = false;
    let here = |save: &Save| save.store == from.store && save.root == from.root;
    let mut until = |to: &'a Save, whose: Whose, unseen: &mut bool| {
        spans.push(Span {
            from: last,
            to,
            whose: if std::mem::take(unseen) {
                Whose::Unknown
            } else {
                whose
            },
        });
        last = to;
    };
    for one in past {
        match one {
            Past::Turn(turn) => {
                match turn.before.as_ref().filter(|save| here(save)) {
                    // A save that came late may hold some of the turn's own
                    // changes.
                    Some(before) if turn.late => until(before, Whose::Unknown, &mut unseen),
                    Some(before) => until(before, Whose::Since, &mut unseen),
                    None => unseen = true,
                }
                let whose = if !turn.tells_whose() {
                    Whose::Unknown
                } else if turn.others.is_empty() {
                    Whose::Turns
                } else {
                    Whose::Others(turn.others.clone())
                };
                match turn.after.as_ref().filter(|save| here(save)) {
                    Some(after) => until(after, whose, &mut unseen),
                    None => unseen = true,
                }
            }
            Past::Unsaved => unseen = true,
        }
    }
    until(now, Whose::Since, &mut unseen);
    spans
}
