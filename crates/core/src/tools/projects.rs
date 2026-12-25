// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `add_project`: puts the project of a folder in the user's sidebar, which
//! lists only the projects that are theirs. An agent uses it for a project
//! the user asked it to make or open. It changes what the sidebar shows and
//! nothing the agent may do, so it needs no permission.

use serde_json::{json, Value};

use super::agents::text;
use super::{fields, Call};

/// A short title.
pub(super) const TITLE: &str = "Add a project to the sidebar";

/// What the agent reads about the tool.
pub(super) const DESCRIPTION: &str =
    "Add a folder's project to the user's MaxHQ sidebar. Use it once you made or opened a \
     project the user asked for, such as after git init or git clone. A folder inside a \
     checkout adds that repository. Not for scratch folders, test fixtures or worktrees.";

/// The JSON schema for the tool's arguments.
pub(super) fn input_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "folder": {"type": "string", "minLength": 1, "description": "The project's folder, absolute or relative to your working folder."},
        },
        "required": ["folder"],
        "additionalProperties": false,
    })
}

/// Checks the tool's arguments.
pub(super) fn parse(arguments: &Value) -> Result<Call, String> {
    text(&fields(arguments)?, "folder")?
        .map(|folder| Call::AddProject { folder })
        .ok_or_else(|| "Give the project's `folder`.".to_owned())
}

/// What the agent reads once the project called `name` is there.
pub fn added(name: &str) -> String {
    format!("{name} is in the user's sidebar.")
}

#[cfg(test)]
mod tests {
    use super::super::Tool;
    use super::*;

    #[test]
    fn it_takes_a_folder_and_needs_no_permission() {
        let tool = Tool::AddProject;
        assert_eq!(Tool::named("add_project"), Some(tool));
        assert_eq!(
            tool.parse(&json!({"folder": "../orbit"})),
            Ok(Call::AddProject {
                folder: "../orbit".into()
            })
        );
        assert!(tool.parse(&json!({})).unwrap_err().contains("`folder`"));
        assert!(!tool.runs_agents());
        // An agent's own key gets it, and a key from outside doesn't.
        assert!(tool.for_session_key() && !tool.for_key());
        assert!(Tool::DISPATCHER.contains(&tool));
    }
}
