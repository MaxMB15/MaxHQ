// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Letting an idle thread go so the app-server keeps nothing for it. The
//! next message resumes it, as it does after `thread/unsubscribe` anywhere.

use serde_json::json;

use super::actions::Call;
use super::thread::Thread;
use super::{CodexServer, Phase};
use crate::drive::{Effects, Keeper};
use maxhq_protocol::clis::CliKeeper;
use maxhq_protocol::ids::AgentId;

impl CodexServer {
    /// Whether `agent`'s thread and its sub-agents' threads are idle.
    fn releasable(&self, agent: AgentId) -> bool {
        self.kept_by(agent).is_none()
    }

    /// What keeps `agent`'s thread and its sub-agents' threads loaded: a
    /// turn, message, prompt, open item or request of theirs.
    pub(super) fn kept_by(&self, agent: AgentId) -> Option<Keeper> {
        let kept = |by, what: &str| Some(Keeper::new(by, what));
        let family: Vec<&Thread> = match self.agents.get(&agent) {
            Some(id) => self.family(id).collect(),
            None => Vec::new(),
        };
        let lead = family.iter().find(|thread| thread.agent == agent);
        if self.phase != Phase::Ready || lead.is_none_or(|lead| lead.stopped) {
            return Some(Keeper::waiting("its thread isn't loaded"));
        }
        if !self.tool_calls.is_empty() {
            // It may be another thread's: a turn of this one shows as one.
            return Some(Keeper::waiting("a call to MaxHQ's tools runs"));
        }
        let ids: Vec<&str> = family.iter().map(|thread| thread.id.as_str()).collect();
        if (self.prompts.values()).any(|prompt| ids.contains(&prompt.thread.as_str())) {
            return kept(CliKeeper::Prompt, "a prompt waits on you");
        }
        if let Some(busy) = family.iter().find(|thread| works(thread)) {
            return match busy.agent == agent {
                true => kept(CliKeeper::Turn, "a turn, message or command is under way"),
                false => kept(CliKeeper::SubAgent, "a sub-agent of its runs"),
            };
        }
        if family.iter().any(|thread| !idle(thread)) {
            return Some(Keeper::waiting("it waits out a usage limit"));
        }
        let asked = |call: &Call| call.thread().is_some_and(|thread| ids.contains(&thread));
        if self.rpc.waiting(asked) {
            return kept(CliKeeper::Message, "Codex hasn't answered a request yet");
        }
        None
    }

    /// Lets `agent`'s thread and its sub-agents' threads go. They stay
    /// known, so the next message resumes the thread.
    pub(super) fn release_thread(&mut self, agent: AgentId, fx: &mut Effects) {
        let Some(id) = self.agents.get(&agent).cloned() else {
            return;
        };
        if let Some(lead) = self.threads.get_mut(&id) {
            lead.recompact = false;
        }
        let loaded: Vec<String> = self
            .family(&id)
            .filter(|thread| thread.loaded)
            .map(|thread| thread.id.clone())
            .collect();
        for thread in loaded {
            if let Some(known) = self.threads.get_mut(&thread) {
                known.loaded = false;
            }
            let call = Call::Release {
                thread: thread.clone(),
            };
            self.rpc.send(
                "thread/unsubscribe",
                json!({ "threadId": thread }),
                call,
                fx,
            );
        }
    }

    /// Takes a new compaction point for the lead's thread `id`. Codex reads
    /// it only as a thread loads, so a family that's loaded or loading is
    /// let go once idle, and the next message resumes it with the new
    /// point. One that isn't loaded takes it with its next resume.
    pub(super) fn set_compact_at(&mut self, id: &str, tokens: Option<u32>) {
        let loaded = self
            .family(id)
            .any(|thread| thread.loaded || thread.resuming);
        let Some(thread) = self.threads.get_mut(id) else {
            return;
        };
        if thread.compact_at != tokens {
            thread.compact_at = tokens;
            thread.recompact |= loaded;
        }
    }

    /// Lets go each lead's thread that waits to load with a new compaction
    /// point, once it and its sub-agents' threads are idle. A busy one
    /// waits for its turn to end.
    pub(super) fn recompact(&mut self, fx: &mut Effects) {
        let mut waiting: Vec<AgentId> = self
            .threads
            .values()
            .filter(|thread| thread.recompact)
            .map(|thread| thread.agent)
            .collect();
        waiting.sort();
        for agent in waiting {
            if self.releasable(agent) {
                tracing::debug!(%agent, "letting a Codex thread go to load a new compaction point");
                self.release_thread(agent, fx);
            }
        }
    }

    /// Forgets the thread `id` and the threads it spawned, once their agent
    /// goes on in another thread, and lets the app-server let go of them. Their late news is dropped, so the agent shows only
    /// its new thread.
    pub(super) fn retire(&mut self, id: &str, fx: &mut Effects) {
        let family: Vec<(String, bool)> = self
            .family(id)
            .map(|thread| (thread.id.clone(), thread.loaded))
            .collect();
        for (thread, loaded) in family {
            self.threads.remove(&thread);
            self.strays.remove(&thread);
            if loaded {
                let call = Call::Release {
                    thread: thread.clone(),
                };
                self.rpc.send(
                    "thread/unsubscribe",
                    json!({ "threadId": thread }),
                    call,
                    fx,
                );
            }
            self.retired.insert(thread);
        }
    }

    /// The thread `id` and the threads it spawned.
    fn family<'a>(&'a self, id: &'a str) -> impl Iterator<Item = &'a Thread> + 'a {
        self.threads
            .values()
            .filter(move |thread| thread.id == id || thread.parent.as_deref() == Some(id))
    }
}

/// Whether nothing of a thread's is under way.
fn idle(thread: &Thread) -> bool {
    !works(thread) && thread.limited.is_none() && thread.queue.is_empty()
}

/// Whether a thread does something: more than waiting for a usage limit to
/// reset, with what you queued meanwhile.
fn works(thread: &Thread) -> bool {
    thread.busy()
        || (thread.limited.is_none() && !thread.queue.is_empty())
        || thread.resuming
        || thread.interrupt_wanted
        || !thread.sent.is_empty()
        || !thread.steers.is_empty()
        || !thread.open.is_empty()
}
