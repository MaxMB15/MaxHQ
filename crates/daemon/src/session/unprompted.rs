// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Claude agents nobody sent a message yet. The CLI writes its session's
//! file at the first message, and `--resume` of a session with no file, or
//! with a file that holds no conversation, exits at once. So a CLI that
//! starts again for such an agent, after the idle release or a restart of
//! its machine, starts the session fresh rather than resume it, and the
//! idle release can let it go like any other.
//!
//! Whether a session holds a conversation is read from the CLI's own file
//! as well as the timeline, since a timeline this run hasn't loaded shows
//! nothing. Only a session whose file is missing, or that holds no
//! message of yours or the agent's, counts as never started. One whose
//! file MaxHQ can't read, as in a container, counts as started, so a real
//! conversation is never started over.

use std::fs::File;
use std::io::{self, BufRead, BufReader};
use std::path::Path;

use maxhq_protocol::ids::AgentId;
use serde_json::Value;
use uuid::Uuid;

use super::Manager;

/// How far into a session's file the look for a message goes. A real
/// conversation has one near the top, and one that doesn't is read in
/// full only up to here.
const MOST_LINES: usize = 2_000;

/// Where a Claude agent's session stands, for a CLI that starts again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClaudeSession {
    /// It holds a conversation, so the CLI resumes it.
    Started,
    /// Nobody sent it a message and the CLI wrote no file, so it starts
    /// under the same ID.
    Unstarted,
    /// Its file holds no conversation, so it starts under a new ID, since
    /// the CLI won't start a session whose file is already there.
    Empty,
    /// MaxHQ can't read its file, as in a container, so it resumes as
    /// before.
    Unknown,
}

impl ClaudeSession {
    /// Whether a CLI that starts again starts the session fresh.
    pub(super) fn fresh(self) -> bool {
        matches!(self, Self::Unstarted | Self::Empty)
    }
}

/// What the session file at `path` holds: a conversation once a line is
/// a message of yours or the agent's, none when it has no such line, and
/// unknown when it can't be read.
fn file_holds(path: &Path) -> ClaudeSession {
    let Ok(file) = File::open(path) else {
        return ClaudeSession::Unknown;
    };
    for line in BufReader::new(file).lines().take(MOST_LINES) {
        let Ok(line) = line else {
            return ClaudeSession::Unknown;
        };
        // Most lines aren't messages, so only those that may be are parsed.
        if !line.contains("\"user\"") && !line.contains("\"assistant\"") {
            continue;
        }
        let kind = serde_json::from_str::<Value>(&line)
            .ok()
            .and_then(|record| {
                record
                    .get("type")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            });
        if matches!(kind.as_deref(), Some("user" | "assistant")) {
            return ClaudeSession::Started;
        }
    }
    ClaudeSession::Empty
}

/// Where `session`'s file in `config_dir` stands: the session holds a
/// conversation, its file holds none, it has no file, or MaxHQ can't
/// tell.
pub(super) fn session_in(config_dir: &Path, session: &str) -> ClaudeSession {
    if Uuid::parse_str(session).is_err() {
        return ClaudeSession::Unknown;
    }
    let file = format!("{session}.jsonl");
    let projects = match std::fs::read_dir(config_dir.join("projects")) {
        Ok(projects) => projects,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return ClaudeSession::Unstarted,
        Err(_) => return ClaudeSession::Unknown,
    };
    let mut found = None;
    for project in projects {
        let Ok(project) = project else {
            return ClaudeSession::Unknown;
        };
        let path = project.path().join(&file);
        if path.is_file() {
            found = Some(path);
            break;
        }
    }
    found.map_or(ClaudeSession::Unstarted, |path| file_holds(&path))
}

impl Manager {
    /// Where a held Claude agent's session stands: started once its
    /// timeline shows a message that went or its file holds one, and
    /// unknown in a container, whose files are out of reach here.
    pub(super) fn claude_session(&self, lead: AgentId) -> ClaudeSession {
        if self.has_transcript(lead) {
            return ClaudeSession::Started;
        }
        let Some(held) = self.held.get(&lead) else {
            return ClaudeSession::Unknown;
        };
        if held.guest.is_some() {
            return ClaudeSession::Unknown;
        }
        self.vendors
            .claude_file(&held.config_dir, &held.vendor_session)
    }

    /// Readies a Claude agent that never got a message to start fresh:
    /// one whose file holds no conversation moves to a new session ID, as
    /// the CLI won't start one whose file is there. Returns whether it
    /// starts fresh.
    pub(super) fn ready_unprompted(&mut self, lead: AgentId) -> bool {
        let session = self.claude_session(lead);
        if session == ClaudeSession::Empty
            && let Some(held) = self.held.get_mut(&lead)
        {
            tracing::info!(%lead, "starting an agent whose session holds no conversation under a new session ID");
            held.vendor_session = Uuid::now_v7().to_string();
            held.agent.vendor_session_id = None;
            self.save(lead);
        }
        session.fresh()
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::testing::TempDir;

    const SESSION: &str = "0199a7c2-0000-7000-8000-0000000000c1";

    /// A config folder with `lines` as the session's file, or none.
    fn config(lines: Option<&[&str]>) -> TempDir {
        let dir = TempDir::new();
        if let Some(lines) = lines {
            let project = dir.path().join("projects").join("-work-app");
            fs::create_dir_all(&project).unwrap();
            fs::write(
                project.join(format!("{SESSION}.jsonl")),
                lines.join("\n") + "\n",
            )
            .unwrap();
        }
        dir
    }

    #[test]
    fn a_session_with_no_file_never_started() {
        assert_eq!(
            session_in(config(None).path(), SESSION),
            ClaudeSession::Unstarted
        );
        let other = config(Some(&[r#"{"type":"user","message":{"content":"hi"}}"#]));
        assert_eq!(
            session_in(other.path(), "0199a7c2-0000-7000-8000-0000000000c2"),
            ClaudeSession::Unstarted,
            "another session's file says nothing of this one"
        );
    }

    #[test]
    fn a_file_with_a_message_holds_a_conversation() {
        let dir = config(Some(&[
            r#"{"type":"summary","summary":"Fix the login"}"#,
            r#"{"type":"user","message":{"role":"user","content":"Fix the login"}}"#,
        ]));
        assert_eq!(session_in(dir.path(), SESSION), ClaudeSession::Started);
        let answered = config(Some(&[r#"{"type":"assistant","message":{"content":[]}}"#]));
        assert_eq!(session_in(answered.path(), SESSION), ClaudeSession::Started);
    }

    #[test]
    fn a_file_with_no_message_holds_none_even_if_a_line_names_one() {
        let dir = config(Some(&[
            r#"{"type":"file-history-snapshot","messageId":"m1","note":"the user"}"#,
            r#"{"type":"summary","summary":"\"user\" and \"assistant\""}"#,
            "",
        ]));
        assert_eq!(session_in(dir.path(), SESSION), ClaudeSession::Empty);
    }

    #[test]
    fn a_session_that_isnt_a_uuid_or_a_folder_that_wont_read_counts_as_started() {
        assert_eq!(
            session_in(config(None).path(), "../x"),
            ClaudeSession::Unknown
        );
        let dir = config(None);
        // A file where the projects folder should be can't be listed.
        fs::write(dir.path().join("projects"), b"").unwrap();
        assert_eq!(session_in(dir.path(), SESSION), ClaudeSession::Unknown);
        assert!(!ClaudeSession::Unknown.fresh());
        assert!(!ClaudeSession::Started.fresh());
        assert!(ClaudeSession::Unstarted.fresh() && ClaudeSession::Empty.fresh());
    }
}
