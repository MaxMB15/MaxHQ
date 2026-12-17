// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The status tools every agent gets: `wait_on`, which keeps it Waiting
//! while a background command or monitor, or a command the user sent it,
//! that it will carry on from runs, and `post_update`, which tells the user something while it keeps working.

use maxhq_protocol::timeline::AttachmentRef;
use serde_json::{json, Map, Value};

use super::agents::{flag, text};
use super::{fields, files_text, parse_files, Call, Tool, MAX_FILES};

/// The most characters an update's message may have.
pub const MAX_UPDATE: usize = 300;

/// What `wait_on` answers on a CLI whose background commands MaxHQ can't
/// see.
pub const NO_BACKGROUND: &str = "MaxHQ can't see this CLI's background commands, so it can't \
     wait on them, only on a command the user sent you, by the id read_command gives. Finish \
     your turn when the work is done instead.";

/// A call to `wait_on`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WaitOn {
    /// The background command or monitor, by the ID the CLI gave it, or a
    /// command the user sent the agent, by the one [`super::commands::id`]
    /// gave.
    pub id: String,
    /// Whether to stop waiting on it instead.
    pub clear: bool,
}

/// A call to `post_update`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Update {
    /// What the agent tells the user.
    pub message: String,
    /// Files to show with it, as the agent named them.
    pub paths: Vec<String>,
}

/// An update as it shows on the timeline.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Posted {
    /// What the agent told the user.
    pub message: String,
    /// The files shown with it, as MaxHQ keeps them.
    pub attachments: Vec<AttachmentRef>,
}

/// A short title for each status tool.
pub(super) fn title(tool: Tool) -> &'static str {
    match tool {
        Tool::WaitOn => "Wait on a background command",
        Tool::PostUpdate => "Post an update",
        _ => unreachable!("not a status tool"),
    }
}

/// What the agent reads about each status tool.
pub(super) fn description(tool: Tool) -> &'static str {
    match tool {
        Tool::WaitOn => {
            "Keep your turn from counting as finished while a background command or monitor \
             you started, or a command the user sent you, runs, because you'll carry on when \
             it ends, such as tests or a build. Until it ends, MaxHQ shows you as Waiting on \
             it and doesn't tell the user you finished. Give the id the CLI gave the command, \
             or for the user's the one read_command gives, whose end wakes you. Don't use it for a dev server \
             or watcher you leave running for the user: those show as left running. Give \
             `clear` to stop waiting on one. Your sub-agents and the wakeups you set count \
             without it."
        }
        Tool::PostUpdate => {
            "Tell the user something they should look at while you keep working, such as a \
             milestone or a result to check. It shows as an Update card on your MaxHQ \
             timeline and in their inbox, marks you in their list until they look, and \
             alerts them. Keep `message` to one short sentence. Add `paths` to show files \
             with it, as send_attachments does. Not for your final answer, which they see \
             when you finish."
        }
        _ => unreachable!("not a status tool"),
    }
}

/// The JSON schema for each status tool's arguments.
pub(super) fn input_schema(tool: Tool) -> Value {
    let (properties, required) = match tool {
        Tool::WaitOn => (
            json!({
                "id": {"type": "string", "minLength": 1, "description": "The command's or monitor's id."},
                "clear": {"type": "boolean", "description": "Stop waiting on it. False when left out."},
            }),
            json!(["id"]),
        ),
        Tool::PostUpdate => (
            json!({
                "message": {"type": "string", "minLength": 1, "maxLength": MAX_UPDATE, "description": "What you tell the user, in one short sentence."},
                "paths": {
                    "type": "array",
                    "items": {"type": "string", "minLength": 1},
                    "maxItems": MAX_FILES,
                    "description": "Files to show with it, absolute or relative to your working folder.",
                },
            }),
            json!(["message"]),
        ),
        _ => unreachable!("not a status tool"),
    };
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

/// Checks a status tool's arguments.
pub(super) fn parse(tool: Tool, arguments: &Value) -> Result<Call, String> {
    let args = fields(arguments)?;
    match tool {
        Tool::WaitOn => Ok(Call::WaitOn(WaitOn {
            id: text(&args, "id")?.ok_or("Give an `id`.")?,
            clear: flag(&args, "clear")?.unwrap_or(false),
        })),
        Tool::PostUpdate => {
            let message = text(&args, "message")?.ok_or("Give a `message`.")?;
            if message.chars().count() > MAX_UPDATE {
                return Err(format!(
                    "`message` is longer than {MAX_UPDATE} characters. Keep it to one short sentence."
                ));
            }
            Ok(Call::PostUpdate(Update {
                message,
                paths: paths(&args)?,
            }))
        }
        _ => unreachable!("not a status tool"),
    }
}

/// The files an update shows, none when left out.
fn paths(args: &Map<String, Value>) -> Result<Vec<String>, String> {
    let paths = match args.get("paths") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(paths)) => paths,
        Some(_) => return Err("`paths` must be a list of file paths.".to_owned()),
    };
    if paths.len() > MAX_FILES {
        return Err(format!(
            "Give at most {MAX_FILES} file paths, not {}.",
            paths.len()
        ));
    }
    paths
        .iter()
        .map(|path| match path.as_str() {
            Some(path) if !path.trim().is_empty() => Ok(path.to_owned()),
            _ => Err("Each path must be a string that isn't empty.".to_owned()),
        })
        .collect()
}

/// What `post_update` answers once the update shows, naming its files.
pub fn posted_text(attachments: &[AttachmentRef]) -> String {
    files_text("posted", attachments)
}

/// The update a `post_update` call with `message` showed, from what it
/// answered. None for text [`posted_text`] didn't write.
pub fn parse_posted(message: &str, text: &str) -> Option<Posted> {
    Some(Posted {
        message: message.to_owned(),
        attachments: parse_files("posted", text)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::{mcp, Mcp, INSTRUCTIONS};

    #[test]
    fn the_status_tools_are_for_every_agent_but_not_keys() {
        for tool in [Tool::WaitOn, Tool::PostUpdate] {
            assert_eq!(Tool::named(tool.name()), Some(tool));
            assert!(Tool::ALL.contains(&tool));
            assert!(!tool.for_key() && !tool.runs_agents() && !tool.plan_holds());
            assert!(INSTRUCTIONS.contains(tool.name()), "{tool:?}");
        }
    }

    #[test]
    fn wait_on_takes_an_id_and_may_clear_it() {
        assert_eq!(
            Tool::WaitOn.parse(&json!({"id": " b1 "})),
            Ok(Call::WaitOn(WaitOn {
                id: "b1".into(),
                clear: false,
            }))
        );
        assert_eq!(
            Tool::WaitOn.parse(&json!({"id": "b1", "clear": true})),
            Ok(Call::WaitOn(WaitOn {
                id: "b1".into(),
                clear: true,
            }))
        );
        assert_eq!(
            Tool::WaitOn.parse(&json!({})),
            Err("Give an `id`.".to_owned())
        );
    }

    #[test]
    fn an_update_needs_a_short_message() {
        assert_eq!(
            Tool::PostUpdate.parse(&json!({"message": "iOS passes", "paths": ["shot.png"]})),
            Ok(Call::PostUpdate(Update {
                message: "iOS passes".into(),
                paths: vec!["shot.png".into()],
            }))
        );
        assert!(Tool::PostUpdate.parse(&json!({"message": " "})).is_err());
        let long = "a".repeat(MAX_UPDATE + 1);
        assert!(Tool::PostUpdate
            .parse(&json!({"message": long}))
            .unwrap_err()
            .contains("one short sentence"));
        let many: Vec<String> = (0..=MAX_FILES).map(|n| format!("{n}.png")).collect();
        assert!(Tool::PostUpdate
            .parse(&json!({"message": "Look", "paths": many}))
            .is_err());
    }

    #[test]
    fn an_update_reads_back_from_its_answer() {
        let posted = parse_posted("iOS passes", &posted_text(&[])).unwrap();
        assert_eq!(posted.message, "iOS passes");
        assert!(posted.attachments.is_empty());
        assert_eq!(
            parse_posted("iOS passes", r#"{"status":"sent","attachments":[]}"#),
            None
        );
    }

    #[test]
    fn the_tools_go_through_mcp() {
        let call = json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "post_update", "arguments": {"message": "iOS passes"}},
        });
        let Mcp::Run { call, .. } = mcp(&call, "1", &Tool::ALL, true) else {
            panic!("not run");
        };
        assert_eq!(call.tool(), Tool::PostUpdate);
        assert_eq!(call.message().as_deref(), Some("iOS passes"));
    }
}
