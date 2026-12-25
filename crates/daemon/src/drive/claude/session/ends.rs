// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How the sub-agents and background commands in a transcript ended. A
//! driver that meets a session already under way, as after a restart, never
//! saw the live lines that ended its older sub-agents, and Claude Code marks
//! a sub-agent's files finished only when it completes: one stopped with
//! TaskStop or killed with its turn keeps files that read as running for as
//! long as its lead's CLI runs. The transcript has what the lead was told
//! instead: a `<task-notification>` with the task's ID and how it ended,
//! which comes again each time a sub-agent you sent a message to stops once
//! more. A background command's end reads the same way. Its call would
//! otherwise count as running for good, and keep an idle CLI from stopping.

use std::collections::{HashMap, HashSet};

use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::ItemStatus;
use serde_json::Value;

use super::tasks;
use crate::drive::claude::convo::{record_time, Convo};
use crate::drive::claude::tools;
use crate::drive::claude::wire::text;

/// The tag the CLI wraps a task's end in.
const NOTIFICATION: &str = "<task-notification>";

/// What a transcript says about its sub-agents.
#[derive(Debug, Default)]
pub struct Ends {
    /// The task IDs that are sub-agents: started by an Agent call, named by
    /// its result, or sent a message.
    pub agents: HashSet<String>,
    /// The Agent calls, by their `tool_use` ID.
    calls: HashSet<String>,
    /// What each task's last notification said of its end.
    ended: HashMap<String, End>,
    /// When a message last went to each sub-agent, which has it run again.
    messaged: HashMap<String, Timestamp>,
}

/// How a task ended.
#[derive(Clone, Debug)]
struct End {
    /// The call that started it, when the notification names it.
    call: Option<String>,
    /// How it went.
    status: ItemStatus,
    /// When.
    at: Timestamp,
}

impl Ends {
    /// Reads one record of the lead's transcript.
    pub fn read(&mut self, record: &Value) {
        match text(record, "type") {
            Some("assistant") => self.calls(record),
            Some("user") => {
                if let Some(agent) = record
                    .get("toolUseResult")
                    .and_then(|result| text(result, "agentId"))
                {
                    self.agents.insert(agent.to_owned());
                }
                let content = record.get("message").and_then(|m| m.get("content"));
                if let Some(said) = content.and_then(said) {
                    self.notification(said, record);
                }
            }
            // A notification that came while a turn ran is kept as the
            // command the CLI queued for it.
            Some("attachment") => {
                let attachment = record.get("attachment");
                if attachment.and_then(|a| text(a, "type")) == Some("queued_command")
                    && let Some(prompt) = attachment.and_then(|a| text(a, "prompt"))
                {
                    self.notification(prompt, record);
                }
            }
            _ => {}
        }
    }

    /// The sub-agents whose last notification says they ended, with when.
    pub fn ended(&self) -> impl Iterator<Item = (&str, Timestamp)> + '_ {
        self.ended
            .iter()
            .filter(|(task, _)| self.agents.contains(*task))
            .map(|(task, end)| (task.as_str(), end.at))
    }

    /// Ends the calls in `convo` whose task ended: a background command, or
    /// a sub-agent nobody sent a message since.
    pub fn settle(&self, convo: &mut Convo) {
        for (task, end) in &self.ended {
            let again = self.messaged.get(task).is_some_and(|sent| *sent > end.at);
            if let Some(call) = end.call.as_deref().filter(|_| !again) {
                convo.end_call(call, end.status, end.at);
            }
        }
    }

    /// Notes the Agent calls an assistant record makes, and the sub-agents
    /// it sends a message to.
    fn calls(&mut self, record: &Value) {
        let blocks = record
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array);
        for block in blocks.into_iter().flatten() {
            if text(block, "type") != Some("tool_use") {
                continue;
            }
            let name = text(block, "name").unwrap_or_default();
            if tools::is_subagent(name)
                && let Some(id) = text(block, "id")
            {
                self.calls.insert(id.to_owned());
            } else if name == "SendMessage"
                && let Some(to) = block.get("input").and_then(|input| text(input, "to"))
            {
                self.agents.insert(to.to_owned());
                self.messaged.insert(to.to_owned(), record_time(record));
            }
        }
    }

    /// Reads a notification out of `said`, if it holds one.
    fn notification(&mut self, said: &str, record: &Value) {
        let Some(start) = said.find(NOTIFICATION) else {
            return;
        };
        let body = &said[start..];
        let Some(task) = tag(body, "task-id") else {
            return;
        };
        let call = tag(body, "tool-use-id");
        if call.is_some_and(|call| self.calls.contains(call)) {
            self.agents.insert(task.to_owned());
        }
        let Some(status) = tag(body, "status").and_then(tasks::ended) else {
            return;
        };
        let at = record_time(record);
        if self.ended.get(task).is_none_or(|known| known.at <= at) {
            let end = End {
                call: call.map(str::to_owned),
                status,
                at,
            };
            self.ended.insert(task.to_owned(), end);
        }
    }
}

/// The text a user record says, whole or as its first text block.
fn said(content: &Value) -> Option<&str> {
    match content {
        Value::String(said) => Some(said),
        Value::Array(blocks) => blocks
            .iter()
            .find(|block| text(block, "type") == Some("text"))
            .and_then(|block| text(block, "text")),
        _ => None,
    }
}

/// What the first `<name>` tag in `body` holds, trimmed.
fn tag<'a>(body: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let from = body.find(&open)? + open.len();
    let to = body[from..].find(&close)? + from;
    Some(body[from..to].trim())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// A notification as the CLI words it.
    fn notice(task: &str, call: Option<&str>, status: &str) -> String {
        let call = call.map_or(String::new(), |call| {
            format!("<tool-use-id>{call}</tool-use-id>\n")
        });
        format!(
            "<task-notification>\n<task-id>{task}</task-id>\n{call}<status>{status}</status>\n<summary>Agent \"Build the screens\" ended</summary>\n</task-notification>"
        )
    }

    fn launch(call: &str) -> Value {
        json!({"type": "assistant", "timestamp": "2026-12-14T22:47:15.000Z", "message": {"content": [
            {"type": "tool_use", "id": call, "name": "Agent", "input": {"description": "Build the screens", "run_in_background": true}}
        ]}})
    }

    fn launched(call: &str, agent: &str) -> Value {
        json!({"type": "user", "timestamp": "2026-12-14T22:47:15.300Z",
            "message": {"content": [{"type": "tool_result", "tool_use_id": call, "content": "Async agent launched"}]},
            "toolUseResult": {"status": "async_launched", "agentId": agent}})
    }

    fn queued(prompt: &str, at: &str) -> Value {
        json!({"type": "attachment", "timestamp": at,
            "attachment": {"type": "queued_command", "prompt": prompt, "commandMode": "task-notification"}})
    }

    #[test]
    fn a_stopped_sub_agent_ends_when_its_notification_says_so() {
        let mut ends = Ends::default();
        ends.read(&launch("toolu_a"));
        ends.read(&launched("toolu_a", "a1"));
        let killed = notice("a1", Some("toolu_a"), "killed");
        ends.read(&queued(&killed, "2026-12-14T22:56:17.508Z"));
        let ended: Vec<(&str, Timestamp)> = ends.ended().collect();
        assert_eq!(ended.len(), 1);
        assert_eq!(ended[0].0, "a1");
        assert_eq!(
            Some(ended[0].1),
            crate::observe::claude::time::parse_iso8601("2026-12-14T22:56:17.508Z")
        );
    }

    #[test]
    fn a_notification_as_a_turn_of_its_own_counts_too() {
        let mut ends = Ends::default();
        ends.read(&launch("toolu_b"));
        let done = notice("b2", Some("toolu_b"), "completed");
        ends.read(
            &json!({"type": "user", "timestamp": "2026-12-14T13:12:49.817Z",
            "message": {"role": "user", "content": done}}),
        );
        assert_eq!(
            ends.ended().map(|(task, _)| task).collect::<Vec<_>>(),
            ["b2"]
        );
    }

    #[test]
    fn a_background_command_or_a_running_sub_agent_doesnt_end() {
        let mut ends = Ends::default();
        // A command's task, never an Agent call's.
        let command = notice("bop9pjx7d", Some("toolu_bash"), "completed");
        ends.read(&queued(&command, "2026-12-14T22:50:00.000Z"));
        ends.read(&launch("toolu_c"));
        ends.read(&launched("toolu_c", "c3"));
        assert_eq!(ends.ended().count(), 0);
        assert!(ends.agents.contains("c3"));
    }

    #[test]
    fn a_sub_agent_sent_a_message_counts_by_its_later_end() {
        let mut ends = Ends::default();
        let first = notice("d4", None, "completed");
        ends.read(&queued(&first, "2026-12-14T10:00:00.000Z"));
        ends.read(&json!({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": "toolu_m", "name": "SendMessage", "input": {"to": "d4", "message": "Carry on"}}
        ]}}));
        let again = notice("d4", None, "killed");
        ends.read(&queued(&again, "2026-12-14T11:00:00.000Z"));
        let ended: Vec<(&str, Timestamp)> = ends.ended().collect();
        assert_eq!(
            Some(ended[0].1),
            crate::observe::claude::time::parse_iso8601("2026-12-14T11:00:00.000Z")
        );
    }
}
