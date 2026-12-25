// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files a request to the dispatcher carries, on their way to the
//! agents it hands them to. A request's files land in the folder of the
//! chat that got it, and an attachment belongs to one agent, so each agent
//! gets copies of its own, staged as if you had attached them there. The
//! same goes for the chat a request moves to. Copying may take a while, so
//! it runs off the loop, and what waits for it goes on in
//! [`Manager::handed_on`].

use std::collections::HashMap;

use maxhq_core::pill_text::name_copies;
use maxhq_core::tools::chats::SwitchTo;
use maxhq_protocol::context::InlineRef;
use maxhq_protocol::ids::{AgentId, AttachmentId, IdempotencyKey, ProjectId};
use maxhq_protocol::message::{AgentPlace, AttachmentSource, ClientMessage, UserInput};
use maxhq_protocol::model::WorkspaceLocation;
use maxhq_protocol::state::Entity;
use maxhq_protocol::timeline::AttachmentRef;

use super::agent_tools::{Reply, NO_CONN};
use super::attach::{Attachments, GONE};
use super::{pictures, refused, Input, Manager};
use crate::picture::Target;

/// What goes on once a request's files are copied.
pub(super) enum HandOn {
    /// The request that starts or messages an agent, whose message the
    /// files go with.
    Step {
        key: IdempotencyKey,
        message: Box<ClientMessage>,
    },
    /// The move of a request to another chat, which `call` asked for.
    Switch {
        reply: Reply,
        source: AgentId,
        to: SwitchTo,
        call: String,
    },
}

/// A request's files copied, or why they couldn't be.
pub(super) struct HandedOn {
    /// The message, which names the copies now, and the copies.
    copied: Result<(UserInput, Vec<AttachmentRef>), String>,
    then: HandOn,
}

impl Manager {
    /// The files `input` shows as pills, for the card of the step that
    /// sends it. The excerpts and copies its agent and note pills go with
    /// aren't among them.
    pub(super) fn step_files(&self, input: &UserInput) -> Result<Vec<AttachmentRef>, String> {
        let mut files: Vec<AttachmentRef> = Vec::new();
        for one in &input.refs {
            let id = match one {
                InlineRef::Attachment { id } | InlineRef::Visual { attachment: id, .. } => *id,
                _ => continue,
            };
            if !files.iter().any(|file| file.id == id) {
                files.push(self.attachments.kept(id).ok_or(GONE)?);
            }
        }
        Ok(files)
    }

    /// Everything the files in `input` are, as far as they're still here.
    pub(super) fn kept_files(&self, input: &UserInput) -> Vec<AttachmentRef> {
        input
            .attachments
            .iter()
            .filter_map(|id| self.attachments.kept(*id))
            .collect()
    }

    /// Sends the request that runs a step of the dispatcher's, once the
    /// files its message hands on are copied for the agent it goes to.
    pub(super) fn send_step(&mut self, key: IdempotencyKey, mut message: ClientMessage) {
        let target = match &message {
            ClientMessage::StartAgent { spec, .. } => {
                pictures::target_for(&self.hub, spec.vendor, Some(spec.account))
            }
            ClientMessage::SendInput { agent, .. } => pictures::target(&self.hub, Some(*agent)),
            _ => None,
        };
        match input_of(&mut message) {
            Some(input) if !input.attachments.is_empty() => {
                let input = input.clone();
                let message = Box::new(message);
                self.hand_on(input, target, HandOn::Step { key, message });
            }
            _ => self.message(NO_CONN, message),
        }
    }

    /// Copies the files `input` names off the loop, each picture fitted to
    /// `target`, then goes on with `then`.
    pub(super) fn hand_on(&self, mut input: UserInput, target: Option<Target>, then: HandOn) {
        let attachments = self.attachments.clone();
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let copied = copies(&attachments, &input.attachments, target).map(|copies| {
                let named = copies.iter().map(|(id, copy)| (*id, copy.id)).collect();
                name_copies(&mut input, &named);
                (input, copies.into_values().collect())
            });
            let _ = tx.send(Input::HandedOn(Box::new(HandedOn { copied, then })));
        });
    }

    /// Hears that a request's files were copied, and goes on with what
    /// waited for them.
    pub(super) fn handed_on(&mut self, done: HandedOn) {
        let HandedOn { copied, then } = done;
        let copied = copied.map(|(input, copies)| {
            for copy in copies {
                self.staged.insert(copy.id, copy);
            }
            input
        });
        match (then, copied) {
            (HandOn::Step { mut message, .. }, Ok(copied)) => {
                if let Some(input) = input_of(&mut message) {
                    *input = copied;
                }
                self.message(NO_CONN, *message);
            }
            (HandOn::Step { key, .. }, Err(reason)) => self.act_now(key, refused(reason)),
            (
                HandOn::Switch {
                    reply,
                    source,
                    to,
                    call,
                },
                Ok(input),
            ) => self.switch_with(reply, source, to, &call, input),
            (HandOn::Switch { reply, .. }, Err(reason)) => self.reply_now(reply, Err(reason)),
        }
    }

    /// The project of the place a new agent runs in, whose notes it reads
    /// itself, or none when this device doesn't know one there.
    pub(super) fn project_at(&self, place: &AgentPlace) -> Option<ProjectId> {
        match place {
            AgentPlace::Workspace { workspace } => self.project_in(*workspace),
            AgentPlace::Folder { path } => self
                .hub
                .pick(|entity| match entity {
                    Entity::Workspace(workspace) if workspace.device == self.device => {
                        match &workspace.location {
                            WorkspaceLocation::Folder { path: at } if at == path => {
                                workspace.project
                            }
                            _ => None,
                        }
                    }
                    _ => None,
                })
                .pop(),
        }
    }
}

/// The message a step's request sends, if it sends one.
fn input_of(message: &mut ClientMessage) -> Option<&mut UserInput> {
    match message {
        ClientMessage::StartAgent { spec, .. } => spec.first.as_mut(),
        ClientMessage::SendInput { input, .. } => Some(input),
        _ => None,
    }
}

/// A staged copy of each of these files, by the file's own ID.
fn copies(
    attachments: &Attachments,
    ids: &[AttachmentId],
    target: Option<Target>,
) -> Result<HashMap<AttachmentId, AttachmentRef>, String> {
    ids.iter()
        .map(|id| {
            let path = attachments.kept(*id).ok_or(GONE)?.path;
            let copy = attachments
                .stage(
                    AttachmentId::generate(),
                    &AttachmentSource::Path { path },
                    target,
                )
                .map_err(|err| err.to_string())?;
            Ok((*id, copy))
        })
        .collect()
}
