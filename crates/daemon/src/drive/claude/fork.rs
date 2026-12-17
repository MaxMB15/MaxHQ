// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Copying a Claude session up to the end of one of its turns, for a fork,
//! or to just before one, for an agent you take back to your message.
//! It runs where the transcript is: in host `maxd` for a session on the
//! device, and in `maxd guest` for one in a container, as the agent's user.
//!
//! Claude Code copies a session itself, with `--fork-session`, but writes
//! the copy only once a message comes. `--resume-session-at`, which says
//! where the copy ends, isn't documented, so a release could change what it
//! does. The copy therefore gets made and checked by a short run of its
//! own, before any agent has it. That run gets one hidden note, which the
//! CLI writes down without asking the model, and the note has to follow the
//! line the copy should end on.
//!
//! The run can't use a plan: it's pointed at a model server that isn't
//! there, so a CLI that would answer the note anyway fails instead.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use maxhq_core::{bounded, rewind};
use maxhq_hold::RunAs;
use maxhq_protocol::guest::{ForkEnd, SessionFork};
use maxhq_protocol::ids::AccountId;
use maxhq_protocol::Secret;
use serde_json::{json, Value};
use uuid::Uuid;

use super::launch::{self, Host};
use super::wire::{flag, text};
use super::{convo, entrypoint, history};
use crate::drive::{programs, Login, LoginAuth, ServerLogin, FORK_RUNNING};
use crate::guest::worktree;
use crate::recipe;

/// How long Claude Code has to write the copy.
const COPY_WITHIN: Duration = Duration::from_secs(60);

/// The most the run may print. It prints a few lines, one of which lists
/// the CLI's tools and commands.
const MAX_OUTPUT: usize = 4 << 20;

/// The container's `PATH` after the CLI's own folder, as its agents have it.
#[cfg_attr(not(unix), allow(dead_code))]
const GUEST_PATH: &str = "/usr/local/bin:/usr/bin:/bin";

/// An address on this machine that nothing answers at.
const NO_SERVER: &str = "http://127.0.0.1:9";

/// The note the copy ends with, which the new agent reads.
const NOTE: &str = "<system-reminder>\nThis conversation is a copy of another agent's, made so \
                    the user can take it another way from here. The other agent may have gone \
                    on since, so the files may differ from what this conversation says.\n\
                    </system-reminder>";

/// The note the copy ends with when you took the agent back. Your next
/// message tells it the rest.
const WENT_BACK: &str = "<system-reminder>\nThe user took this conversation back to here. What \
                         came after it isn't in it any more.\n</system-reminder>";

/// The refusal for a message the transcript doesn't have when you take the
/// agent back.
const NO_MESSAGE: &str = "Claude Code's record of this conversation doesn't have that message \
                          any more. Go back to another one.";

/// The refusal for a transcript with nothing said in it.
const EMPTY: &str = "Claude Code's record of this conversation is empty.";

/// The refusal for going back to the first message of a transcript, which
/// leaves nothing to copy.
const FIRST: &str = "Claude Code's record of this conversation starts with that message, so \
                     there's nothing before it to go back to.";

/// The refusal for a turn the transcript doesn't have.
const NO_TURN: &str = "Claude Code's record of this conversation has no message of yours that \
                       started that turn. Fork from another reply.";

/// The refusal for a message that joined a running turn.
const STEERED: &str = "That message joined a turn that was already running, so a fork can't end \
                       there. Fork from the turn's start or another reply.";

/// Copies a session on this device.
pub fn copy_here(fork: &SessionFork) -> Result<(), String> {
    copy(fork, &Host::here(entrypoint::MAXHQ.to_owned()), None)
}

/// Copies a session in this container, as `user` when the guest is root.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) fn copy_in_guest(fork: &SessionFork, user: Option<&RunAs>) -> Result<(), String> {
    let host = Host {
        program: PathBuf::from(recipe::CLAUDE),
        home: None,
        path: Some(GUEST_PATH.into()),
        inherited: Vec::new(),
        entrypoint: entrypoint::MAXHQ.to_owned(),
    };
    copy(fork, &host, user)
}

/// Copies the session and checks the copy. One that isn't what was asked
/// for is removed. This blocks for up to [`COPY_WITHIN`].
fn copy(fork: &SessionFork, host: &Host, user: Option<&RunAs>) -> Result<(), String> {
    let config_dir = Path::new(&fork.config_dir);
    // The ID names the copy's file, so it has to be one.
    Uuid::parse_str(&fork.copy).map_err(|_| "the copy's session ID isn't a UUID")?;
    let original = history::transcript(config_dir, &fork.session)
        .ok_or("Claude Code has no record of this conversation")?;
    let lines = Lines::read(&original)?;
    let end = match fork.end {
        ForkEnd::After => lines.end_of(&fork.turn, fork.busy)?,
        ForkEnd::Before => lines.before(&fork.turn)?,
        ForkEnd::Whole => lines.newest.clone().ok_or(EMPTY)?,
    };
    if fork.look {
        return Ok(());
    }
    let note = Uuid::now_v7().to_string();
    let ran = run(fork, host, user, &end, &note);
    let made = history::transcript(config_dir, &fork.copy);
    let ends_there = match &made {
        Some(made) => Lines::read(made)?.ends_with(&note, &end),
        None => false,
    };
    if ends_there {
        return Ok(());
    }
    if let Some(made) = made
        && let Err(err) = fs::remove_file(&made)
    {
        tracing::warn!(%err, "couldn't remove a copy of a conversation that came out wrong");
    }
    Err(match ran {
        Err(reason) => format!("Claude Code couldn't copy the conversation: {reason}"),
        Ok(()) => "Claude Code's copy didn't end at that turn, so MaxHQ removed it. This \
                   version of Claude Code may not support forks."
            .to_owned(),
    })
}

/// Has Claude Code write the copy, ending on the line `end` and then
/// `note`.
fn run(
    fork: &SessionFork,
    host: &Host,
    user: Option<&RunAs>,
    end: &str,
    note: &str,
) -> Result<(), String> {
    let login = Login {
        account: AccountId::derive("fork"),
        config_dir: PathBuf::from(&fork.config_dir),
        auth: LoginAuth::ModelServer(Arc::new(ServerLogin {
            base_url: NO_SERVER.to_owned(),
            token: Secret::new("none".to_owned()),
            context: None,
            model: None,
            lean: false,
            cloud: false,
            max_outputs: Default::default(),
        })),
    };
    let launch = launch::under(
        host,
        &login,
        args(fork, end),
        PathBuf::from(&fork.cwd),
        None,
    );
    let mut command: Command = programs::std_command(&launch.program);
    command.args(&launch.args).current_dir(&launch.cwd);
    if let Some(user) = user {
        // This clears the variables, so the launch's own come after.
        worktree::as_user(&mut command, user);
    }
    for name in &launch.env_remove {
        command.env_remove(name);
    }
    command.envs(launch.env.iter().map(|(name, value)| (name, value)));
    command.envs(
        launch
            .secret_env
            .iter()
            .map(|(name, value)| (name, value.expose())),
    );
    command
        .env("CLAUDE_CODE_MAX_RETRIES", "0")
        .env("DISABLE_AUTOUPDATER", "1");
    let text = match fork.end {
        ForkEnd::After | ForkEnd::Whole => NOTE,
        ForkEnd::Before => WENT_BACK,
    };
    let line = json!({
        "type": "user",
        "uuid": note,
        "parent_tool_use_id": null,
        // Written down without a turn, and hidden as the CLI's own notes
        // are.
        "shouldQuery": false,
        "isSynthetic": true,
        "message": {"role": "user", "content": text},
    });
    let input = format!("{line}\n").into_bytes();
    let ran = bounded::run(
        command,
        Some(input),
        MAX_OUTPUT,
        Instant::now() + COPY_WITHIN,
    )
    .map_err(|err| err.to_string())?;
    if ran.ok {
        return Ok(());
    }
    Err(
        match ran.stderr.lines().find(|line| !line.trim().is_empty()) {
            Some(line) => line.trim().to_owned(),
            None => "it stopped without saying why".to_owned(),
        },
    )
}

/// The arguments that copy the session up to `end`. The run loads no
/// settings and no MCP servers, so no hook of yours or the project's runs.
fn args(fork: &SessionFork, end: &str) -> Vec<OsString> {
    [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--resume",
        &fork.session,
        "--resume-session-at",
        end,
        "--fork-session",
        "--session-id",
        &fork.copy,
        "--setting-sources=",
        "--strict-mcp-config",
    ]
    .iter()
    .map(OsString::from)
    .collect()
}

/// What a line of a transcript is to a fork.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    /// A prompt that started a turn.
    Prompt,
    /// Anything else you, the agent or a tool said.
    Said,
    /// A line that isn't part of what was said, such as an attachment.
    Other,
}

/// How the lines of a transcript hang together.
#[derive(Debug, Default)]
struct Lines {
    /// Each line's kind and the line before it, by its ID.
    lines: HashMap<String, (Kind, Option<String>)>,
    /// The messages that joined a turn already running.
    steered: HashSet<String>,
    /// The newest line something was said on.
    newest: Option<String>,
}

impl Lines {
    /// Reads the whole transcript at `path`, keeping only its lines' IDs.
    fn read(path: &Path) -> Result<Self, String> {
        let mut lines = Self::default();
        history::each_record(path, |record| lines.add(record))
            .map_err(|err| format!("couldn't read the conversation: {err}"))?;
        Ok(lines)
    }

    fn add(&mut self, record: &Value) {
        if flag(record, "isSidechain") {
            return;
        }
        let Some(id) = text(record, "uuid") else {
            return;
        };
        let kind = match text(record, "type") {
            Some("user") if convo::starts_turn(record) => Kind::Prompt,
            Some("user" | "assistant") => Kind::Said,
            _ => Kind::Other,
        };
        if let Some(joined) = record
            .get("attachment")
            .filter(|attachment| text(attachment, "type") == Some("queued_command"))
            .and_then(|attachment| text(attachment, "source_uuid"))
        {
            self.steered.insert(joined.to_owned());
        }
        // A compaction starts a new chain, and names the line it came after.
        let before = text(record, "parentUuid").or_else(|| text(record, "logicalParentUuid"));
        self.lines
            .insert(id.to_owned(), (kind, before.map(str::to_owned)));
        if kind != Kind::Other {
            self.newest = Some(id.to_owned());
        }
    }

    /// The lines of the conversation as it stands, oldest first. One you
    /// went back in has others, which the CLI no longer resumes at.
    fn path(&self) -> Vec<(&str, Kind)> {
        let mut path = Vec::new();
        let mut at = self.newest.as_deref();
        while let Some(id) = at
            // A file whose lines name each other in a circle ends here.
            && path.len() < self.lines.len()
            && let Some((id, (kind, before))) = self.lines.get_key_value(id)
        {
            path.push((id.as_str(), *kind));
            at = before.as_deref();
        }
        path.reverse();
        path
    }

    /// The line the turn that the prompt `turn` started ends on. It's over
    /// once another prompt came, or the agent isn't `busy`.
    fn end_of(&self, turn: &str, busy: bool) -> Result<String, String> {
        if self.steered.contains(turn) {
            return Err(STEERED.to_owned());
        }
        let path = self.path();
        let start = path
            .iter()
            .position(|(id, kind)| *id == turn && *kind == Kind::Prompt)
            .ok_or(NO_TURN)?;
        let rest = &path[start + 1..];
        let next = rest.iter().position(|(_, kind)| *kind == Kind::Prompt);
        if next.is_none() && busy {
            return Err(FORK_RUNNING.to_owned());
        }
        let end = rest[..next.unwrap_or(rest.len())]
            .iter()
            .rev()
            .find(|(_, kind)| *kind == Kind::Said)
            .map_or(turn, |(id, _)| id);
        Ok(end.to_owned())
    }

    /// The last line something was said on before the prompt `turn`.
    fn before(&self, turn: &str) -> Result<String, String> {
        if self.steered.contains(turn) {
            return Err(rewind::STEERED.to_owned());
        }
        let path = self.path();
        let start = path
            .iter()
            .position(|(id, kind)| *id == turn && *kind == Kind::Prompt)
            .ok_or(NO_MESSAGE)?;
        let (end, _) = path[..start]
            .iter()
            .rev()
            .find(|(_, kind)| *kind != Kind::Other)
            .ok_or(FIRST)?;
        Ok((*end).to_owned())
    }

    /// Whether the last thing said is `note`, right after the line `end`.
    fn ends_with(&self, note: &str, end: &str) -> bool {
        self.newest.as_deref() == Some(note)
            && self
                .lines
                .get(note)
                .is_some_and(|(_, before)| before.as_deref() == Some(end))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    const SESSION: &str = "fa807b40-8646-4b65-902e-8b0f6f54f532";
    const COPY: &str = "0199a7c2-0000-7000-8000-000000000001";

    /// A line of `kind` with ID `id` after `before`.
    fn line(kind: &str, id: &str, before: Option<&str>, more: Value) -> Value {
        let mut line = json!({ "type": kind, "uuid": id, "parentUuid": before });
        if let (Value::Object(line), Value::Object(more)) = (&mut line, more) {
            line.extend(more);
        }
        line
    }

    fn prompt(id: &str, before: Option<&str>) -> Value {
        let more = json!({
            "promptSource": "sdk",
            "message": {"role": "user", "content": format!("do {id}")},
        });
        line("user", id, before, more)
    }

    fn reply(id: &str, before: &str) -> Value {
        let more = json!({ "message": {"role": "assistant", "content": []} });
        line("assistant", id, Some(before), more)
    }

    fn result(id: &str, before: &str) -> Value {
        let content = json!([{"type": "tool_result", "tool_use_id": "t", "content": "ok"}]);
        let more = json!({ "message": {"role": "user", "content": content} });
        line("user", id, Some(before), more)
    }

    fn lines(records: &[Value]) -> Lines {
        let mut lines = Lines::default();
        records.iter().for_each(|record| lines.add(record));
        lines
    }

    /// Two turns with a message steered into the first, then one that runs.
    fn conversation() -> Vec<Value> {
        let steered = json!({ "attachment": {"type": "queued_command", "source_uuid": "s"} });
        vec![
            prompt("p1", None),
            reply("a1", "p1"),
            result("r1", "a1"),
            line("attachment", "q1", Some("r1"), steered),
            reply("a2", "q1"),
            line("attachment", "x1", Some("a2"), json!({})),
            prompt("p2", Some("x1")),
            reply("a3", "p2"),
            prompt("p3", Some("a3")),
            reply("a4", "p3"),
        ]
    }

    #[test]
    fn a_turn_ends_on_the_last_thing_said_before_the_next_prompt() {
        let lines = lines(&conversation());
        assert_eq!(lines.end_of("p1", true).as_deref(), Ok("a2"));
        assert_eq!(lines.end_of("p2", true).as_deref(), Ok("a3"));
        assert_eq!(lines.end_of("p3", false).as_deref(), Ok("a4"));
    }

    #[test]
    fn a_running_turn_a_steered_message_and_an_unknown_turn_are_no_points() {
        let lines = lines(&conversation());
        assert_eq!(lines.end_of("p3", true).unwrap_err(), FORK_RUNNING);
        assert_eq!(lines.end_of("s", false).unwrap_err(), STEERED);
        for gone in ["a1", "elsewhere"] {
            assert_eq!(lines.end_of(gone, false).unwrap_err(), NO_TURN);
        }
    }

    #[test]
    fn going_back_ends_on_the_last_thing_said_before_the_message() {
        let mut records = conversation();
        // You stopped the third turn before it said a thing, then wrote
        // again.
        records.truncate(9);
        records.push(prompt("p4", Some("p3")));
        let lines = lines(&records);
        assert_eq!(lines.before("p2").as_deref(), Ok("a2"));
        assert_eq!(lines.before("p3").as_deref(), Ok("a3"));
        assert_eq!(lines.before("p4").as_deref(), Ok("p3"));
        assert_eq!(lines.before("p1").unwrap_err(), FIRST);
        assert_eq!(lines.before("s").unwrap_err(), rewind::STEERED);
        assert_eq!(lines.before("a1").unwrap_err(), NO_MESSAGE);
    }

    #[test]
    fn a_turn_the_conversation_went_back_from_is_no_point() {
        let mut records = conversation();
        // You went back to the first turn's end and went on from there.
        records.push(prompt("p4", Some("x1")));
        records.push(reply("a5", "p4"));
        let lines = lines(&records);
        assert_eq!(lines.end_of("p1", false).as_deref(), Ok("a2"));
        assert_eq!(lines.end_of("p4", false).as_deref(), Ok("a5"));
        assert_eq!(lines.end_of("p2", false).unwrap_err(), NO_TURN);
    }

    #[test]
    fn a_turn_from_before_a_compaction_is_a_point() {
        let mut records = conversation();
        let after = json!({ "subtype": "compact_boundary", "logicalParentUuid": "a4" });
        records.push(line("system", "c1", None, after));
        let summary = json!({
            "isCompactSummary": true,
            "message": {"role": "user", "content": "So far"},
        });
        records.push(line("user", "c2", Some("c1"), summary));
        records.push(prompt("p4", Some("c2")));
        let lines = lines(&records);
        assert_eq!(lines.end_of("p1", true).as_deref(), Ok("a2"));
        assert_eq!(lines.end_of("p4", false).as_deref(), Ok("p4"));
    }

    #[test]
    fn lines_that_name_each_other_dont_read_forever() {
        let lines = lines(&[reply("a", "b"), reply("b", "a")]);
        assert_eq!(lines.end_of("p", false).unwrap_err(), NO_TURN);
    }

    #[test]
    fn a_copy_has_to_end_on_the_line_asked_for() {
        let note = |before: &str| {
            let more = json!({ "isMeta": true, "message": {"role": "user", "content": "n"} });
            line("user", "note", Some(before), more)
        };
        let mut records = conversation();
        records.truncate(5);
        records.push(note("a2"));
        assert!(lines(&records).ends_with("note", "a2"));
        assert!(!lines(&records).ends_with("note", "a1"));
        // A CLI that answered the note wrote more than the copy.
        records.push(reply("more", "note"));
        assert!(!lines(&records).ends_with("note", "a2"));
        assert!(!lines(&conversation()).ends_with("note", "a4"));
    }

    /// An account folder with a conversation, and what asks for a copy of
    /// it up to its second turn.
    fn account(dir: &TempDir) -> SessionFork {
        let project = dir.path().join("projects").join("-work");
        fs::create_dir_all(&project).unwrap();
        let text: String = conversation()
            .iter()
            .map(|record| format!("{record}\n"))
            .collect();
        fs::write(project.join(format!("{SESSION}.jsonl")), text).unwrap();
        SessionFork {
            config_dir: dir.path().to_string_lossy().into_owned(),
            cwd: dir.path().to_string_lossy().into_owned(),
            session: SESSION.to_owned(),
            turn: "p2".to_owned(),
            copy: COPY.to_owned(),
            busy: true,
            end: ForkEnd::After,
            look: false,
        }
    }

    #[cfg(unix)]
    mod with_a_cli {
        use std::os::unix::fs::PermissionsExt;

        use super::*;

        /// A stand-in for `claude` that runs `script` with the point it
        /// should copy to in `$AT` and where the copy goes in `$TO`.
        fn cli(dir: &TempDir, script: &str) -> Host {
            let program = dir.path().join("claude");
            let copy = dir.path().join("projects/-work");
            let text = format!(
                "#!/bin/sh\nwhile [ $# -gt 0 ]; do case $1 in --resume-session-at) AT=$2;; \
                 esac; shift; done\nread -r NOTE\nID=${{NOTE#*\\\"uuid\\\":\\\"}}; \
                 ID=${{ID%%\\\"*}}\nFROM={from}\nTO={to}\n{script}\n",
                from = copy.join(format!("{SESSION}.jsonl")).display(),
                to = copy.join(format!("{COPY}.jsonl")).display(),
            );
            fs::write(&program, text).unwrap();
            fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
            Host {
                program,
                home: None,
                path: std::env::var_os("PATH"),
                inherited: Vec::new(),
                entrypoint: entrypoint::MAXHQ.to_owned(),
            }
        }

        /// Writes the note after the line `$END`.
        const WRITE_NOTE: &str = r#"printf '{"type":"user","isMeta":true,"uuid":"%s","parentUuid":"%s","message":{"role":"user","content":"n"}}\n' "$ID" "$END" >> "$TO""#;

        fn made(dir: &TempDir) -> bool {
            history::transcript(dir.path(), COPY).is_some()
        }

        #[test]
        fn a_copy_that_ends_at_the_turn_stays() {
            let dir = TempDir::new();
            let fork = account(&dir);
            let before = history::transcript(dir.path(), SESSION).map(fs::read);
            let host = cli(
                &dir,
                &format!(
                    "[ \"$ANTHROPIC_BASE_URL\" = {NO_SERVER} ] || exit 3\n\
                     head -8 \"$FROM\" > \"$TO\"; END=$AT\n{WRITE_NOTE}"
                ),
            );
            assert_eq!(copy(&fork, &host, None), Ok(()));
            assert!(made(&dir));
            let after = history::transcript(dir.path(), SESSION).map(fs::read);
            assert_eq!(
                after.unwrap().unwrap(),
                before.unwrap().unwrap(),
                "the original stays as it is"
            );
        }

        #[test]
        fn going_back_copies_up_to_the_message_and_a_look_copies_nothing() {
            let dir = TempDir::new();
            let mut fork = account(&dir);
            fork.end = ForkEnd::Before;
            fork.look = true;
            let host = cli(
                &dir,
                &format!("[ \"$AT\" = a2 ] || exit 3\nhead -6 \"$FROM\" > \"$TO\"; END=$AT\n{WRITE_NOTE}"),
            );
            assert_eq!(copy(&fork, &host, None), Ok(()));
            assert!(!made(&dir), "a look makes nothing");

            fork.look = false;
            assert_eq!(copy(&fork, &host, None), Ok(()));
            assert!(made(&dir));

            // The whole session ends where it does, whatever the turn.
            fork.end = ForkEnd::Whole;
            let host = cli(&dir, &format!("cp \"$FROM\" \"$TO\"; END=a4\n{WRITE_NOTE}"));
            assert_eq!(copy(&fork, &host, None), Ok(()));

            fork.end = ForkEnd::Before;
            fork.turn = "p1".to_owned();
            assert_eq!(copy(&fork, &host, None).unwrap_err(), FIRST);
        }

        #[test]
        fn a_copy_that_ends_elsewhere_is_removed() {
            let dir = TempDir::new();
            let fork = account(&dir);
            // A CLI that ignores the point copies the whole conversation.
            let host = cli(&dir, &format!("cp \"$FROM\" \"$TO\"; END=a4\n{WRITE_NOTE}"));
            let refusal = copy(&fork, &host, None).unwrap_err();
            assert!(refusal.contains("didn't end at that turn"), "{refusal}");
            assert!(!made(&dir));
        }

        #[test]
        fn a_cli_that_doesnt_know_the_flag_says_so() {
            let dir = TempDir::new();
            let fork = account(&dir);
            let host = cli(
                &dir,
                "echo \"error: unknown option '--resume-session-at'\" >&2; exit 1",
            );
            let refusal = copy(&fork, &host, None).unwrap_err();
            assert!(refusal.contains("unknown option"), "{refusal}");
            assert!(!made(&dir));
        }

        #[test]
        fn a_refused_point_starts_no_cli() {
            let dir = TempDir::new();
            let mut fork = account(&dir);
            fork.turn = "p3".to_owned();
            let host = cli(&dir, "touch \"$TO\"");
            assert_eq!(copy(&fork, &host, None).unwrap_err(), FORK_RUNNING);
            assert!(!made(&dir));
        }
    }
}
