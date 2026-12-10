// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Each CLI's slash commands, read into what the composer's `/` menu
//! lists. Claude Code lists its commands in its `initialize` reply and
//! again in `commands_changed`, already without the ones a headless CLI
//! can't run. An ACP agent sends `available_commands_update`. Codex's
//! app-server lists none and reads `/review` as plain text, so the few
//! commands `maxd` can carry out for it are kept here, and
//! [`codex_command`] picks out the ones it runs through the app-server.

use maxhq_protocol::slash::{CommandRun, CommandSource, SlashCommand};
use serde_json::Value;

/// How long a description may be, in characters. Some skills describe
/// themselves in a thousand, which the menu cuts to a line anyway.
const DESCRIPTION_LEN: usize = 240;

/// Claude Code commands a headless CLI lists but that only change how its
/// own terminal looks, or that a person never types: `color` and `focus`
/// restyle the prompt bar, and `workflow-launch-exec` takes a handoff from
/// a server. `autocompact` sets where the CLI compacts, which MaxHQ's
/// Compact at already decides for each agent, so the two would fight.
const CLAUDE_LEFT_OUT: [&str; 4] = ["color", "focus", "workflow-launch-exec", "autocompact"];

/// Cursor's command that copies the last request ID to the clipboard of
/// the machine its CLI runs on, which is no use from another one.
const ACP_LEFT_OUT: [&str; 1] = ["copy-request-id"];

/// The commands in Claude Code's `initialize` reply or `commands_changed`
/// line, or none when `list` isn't one. Each item has a `name`, a
/// `description`, an `argumentHint`, maybe `aliases`, and `builtin` for
/// the CLI's own. The rest say where they come from in their description:
/// a plugin's start with `(plugin)`, and the others end with `(user)`,
/// `(project)`, `(claude.ai sync)` for a synced skill, or `(MCP)`.
pub fn claude(list: &Value) -> Option<Vec<SlashCommand>> {
    let list = list.as_array()?;
    Some(list.iter().filter_map(claude_command).collect())
}

fn claude_command(item: &Value) -> Option<SlashCommand> {
    let name = text(item, "name")?;
    // An underscore marks a command the CLI keeps for itself.
    if name.is_empty() || name.starts_with('_') || CLAUDE_LEFT_OUT.contains(&name) {
        return None;
    }
    let builtin = item.get("builtin").and_then(Value::as_bool) == Some(true);
    let said = text(item, "description").unwrap_or_default().trim();
    // The CLI keeps a stub for a command it dropped or renamed, which does
    // nothing but say so.
    if builtin && (said.starts_with("(removed)") || said.starts_with("Renamed to /")) {
        return None;
    }
    let (source, description) = if builtin {
        (CommandSource::BuiltIn, said)
    } else {
        claude_source(name, said)
    };
    let run = if builtin {
        match name {
            "model" => CommandRun::Model,
            "effort" => CommandRun::Effort,
            // `/clear` starts a new session under a new ID, which the
            // agent wouldn't follow, so it starts a new agent instead.
            "clear" => CommandRun::NewAgent,
            _ => CommandRun::Text,
        }
    } else {
        CommandRun::Text
    };
    let aliases = item
        .get("aliases")
        .and_then(Value::as_array)
        .map(|aliases| {
            aliases
                .iter()
                .filter_map(Value::as_str)
                .filter(|alias| !alias.is_empty() && *alias != name)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    Some(SlashCommand {
        name: name.to_owned(),
        aliases,
        description: cut(description),
        hint: hint(text(item, "argumentHint")),
        source,
        run,
    })
}

/// Where a Claude Code command that isn't built in comes from, and its
/// description without the mark that says so.
fn claude_source<'a>(name: &str, description: &'a str) -> (CommandSource, &'a str) {
    if let Some((plugin, _)) = name.split_once(':')
        && let Some(rest) = description
            .strip_prefix('(')
            .and_then(|rest| rest.strip_prefix(plugin))
            .and_then(|rest| rest.strip_prefix(')'))
    {
        return (CommandSource::Plugin, rest.trim_start());
    }
    if let Some((rest, mark)) = trailing_mark(description) {
        let source = match mark {
            "user" => Some(CommandSource::User),
            "claude.ai sync" => Some(CommandSource::Skill),
            "MCP" => Some(CommandSource::Mcp),
            mark if mark.starts_with("project") => Some(CommandSource::Project),
            _ => None,
        };
        if let Some(source) = source {
            return (source, rest);
        }
    }
    if name.starts_with("mcp__") {
        return (CommandSource::Mcp, description);
    }
    (CommandSource::User, description)
}

/// The commands in an ACP `available_commands_update`. Each has a `name`
/// and `description`, and maybe an `input` with a `hint`. Cursor marks
/// where each comes from at the end of its description: `(global)` for
/// yours, `(project)`, `(builtin skill)` and `(user skill)`. One without a
/// mark is the agent's own.
pub fn acp(update: &Value) -> Vec<SlashCommand> {
    update
        .get("availableCommands")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(acp_command).collect())
        .unwrap_or_default()
}

fn acp_command(item: &Value) -> Option<SlashCommand> {
    let name = text(item, "name")?.trim_start_matches('/');
    if name.is_empty() || ACP_LEFT_OUT.contains(&name) {
        return None;
    }
    let said = text(item, "description").unwrap_or_default().trim();
    let (source, description) = match trailing_mark(said) {
        Some((rest, "global")) => (CommandSource::User, rest),
        Some((rest, "project")) => (CommandSource::Project, rest),
        Some((rest, "builtin skill")) => (CommandSource::BuiltIn, rest),
        Some((rest, "user skill")) => (CommandSource::Skill, rest),
        Some((rest, "MCP")) => (CommandSource::Mcp, rest),
        _ => (CommandSource::BuiltIn, said),
    };
    Some(SlashCommand {
        name: name.to_owned(),
        aliases: Vec::new(),
        description: cut(description),
        hint: hint(item.pointer("/input/hint").and_then(Value::as_str)),
        source,
        run: CommandRun::Text,
    })
}

/// The Codex commands `maxd` can carry out, named and described as the
/// Codex CLI does. `/model`, `/permissions` and `/new` run MaxHQ's own
/// controls, and [`codex_command`] runs `/review` and `/compact` through
/// the app-server. The rest only work in the Codex terminal, or need
/// something the app-server doesn't offer, such as `/init`'s prompt.
pub fn codex() -> Vec<SlashCommand> {
    let command = |name: &str, description: &str, hint: Option<&str>, run| SlashCommand {
        name: name.to_owned(),
        aliases: Vec::new(),
        description: description.to_owned(),
        hint: hint.map(str::to_owned),
        source: CommandSource::BuiltIn,
        run,
    };
    vec![
        command(
            "model",
            "choose what model and reasoning effort to use",
            None,
            CommandRun::Model,
        ),
        command(
            "permissions",
            "choose what Codex is allowed to do",
            None,
            CommandRun::Permission,
        ),
        command(
            "review",
            "review my current changes and find issues",
            Some("[instructions]"),
            CommandRun::Text,
        ),
        command(
            "compact",
            "summarize conversation to prevent hitting the context limit",
            None,
            CommandRun::Text,
        ),
        command(
            "new",
            "start a new chat during a conversation",
            None,
            CommandRun::NewAgent,
        ),
    ]
}

/// A Codex command the app-server runs as its own kind of turn.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CodexCommand {
    /// `/review`: a review of the uncommitted changes, or of what the
    /// instructions after it ask for.
    Review(Option<String>),
    /// `/compact`: the thread's history summed up.
    Compact,
}

impl CodexCommand {
    /// The app-server method and its parameters for `thread`.
    pub fn request(&self, thread: &str) -> (&'static str, Value) {
        match self {
            Self::Review(None) => (
                "review/start",
                serde_json::json!({
                    "threadId": thread,
                    "target": { "type": "uncommittedChanges" },
                    "delivery": "inline",
                }),
            ),
            Self::Review(Some(instructions)) => (
                "review/start",
                serde_json::json!({
                    "threadId": thread,
                    "target": { "type": "custom", "instructions": instructions },
                    "delivery": "inline",
                }),
            ),
            Self::Compact => (
                "thread/compact/start",
                serde_json::json!({ "threadId": thread }),
            ),
        }
    }
}

/// The command a message to Codex is, when it's one the app-server runs:
/// `/review` with or without instructions, or `/compact` alone. Anything
/// else, such as `/compact now`, goes as a message, as the Codex CLI would
/// leave it.
pub fn codex_command(message: &str) -> Option<CodexCommand> {
    let message = message.trim();
    let (name, rest) = message
        .split_once(char::is_whitespace)
        .map_or((message, ""), |(name, rest)| (name, rest.trim()));
    match name {
        "/review" if rest.is_empty() => Some(CodexCommand::Review(None)),
        "/review" => Some(CodexCommand::Review(Some(rest.to_owned()))),
        "/compact" if rest.is_empty() => Some(CodexCommand::Compact),
        _ => None,
    }
}

/// The string at `key`, if there is one.
fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// A description without the `(mark)` at its end, and the mark.
fn trailing_mark(description: &str) -> Option<(&str, &str)> {
    let open = description.strip_suffix(')')?;
    let at = open.rfind('(')?;
    let mark = &open[at + 1..];
    let rest = open[..at].trim_end();
    Some((rest, mark))
}

/// An argument hint, or none when it's blank.
fn hint(hint: Option<&str>) -> Option<String> {
    hint.map(str::trim)
        .filter(|hint| !hint.is_empty())
        .map(str::to_owned)
}

/// A description cut to [`DESCRIPTION_LEN`] characters, ending in an
/// ellipsis when it was longer.
fn cut(description: &str) -> String {
    match description.char_indices().nth(DESCRIPTION_LEN) {
        Some((at, _)) => format!("{}…", description[..at].trim_end()),
        None => description.to_owned(),
    }
}

#[cfg(test)]
mod tests;
