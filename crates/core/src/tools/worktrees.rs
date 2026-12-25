// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `worktree_done`: an agent says it's done with git worktrees it made.
//! That puts a mark on them in the list of what MaxHQ could clean up, and
//! does nothing else. `maxd` still checks each one itself, and only the
//! user, or what they set up, removes any.

use serde_json::{json, Value};

use super::{fields, Call};

/// The most worktrees one call names.
const MAX_PATHS: usize = 50;

/// A short title.
pub(super) const TITLE: &str = "Say a worktree is done with";

/// What the agent reads about the tool.
pub(super) const DESCRIPTION: &str =
    "Tell MaxHQ you're done with git worktrees you or your sub-agents made, once their work is \
     merged and you couldn't remove them with git worktree remove. Give their top folders. \
     They must be worktrees of the repository you work in. MaxHQ marks them in the user's \
     clean-up list. It removes nothing on your word, so never tell the user they're gone.";

/// The JSON schema for its arguments.
pub(super) fn input_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "paths": {
                "type": "array",
                "items": {"type": "string", "minLength": 1},
                "minItems": 1,
                "maxItems": MAX_PATHS,
                "description": "The worktrees' top folders, absolute or relative to your working folder.",
            },
        },
        "required": ["paths"],
        "additionalProperties": false,
    })
}

/// Checks its arguments.
pub(super) fn parse(arguments: &Value) -> Result<Call, String> {
    let args = fields(arguments)?;
    let paths: Option<Vec<String>> = (args.get("paths").and_then(Value::as_array))
        .filter(|paths| (1..=MAX_PATHS).contains(&paths.len()))
        .and_then(|paths| {
            let named = |path: &Value| Some(path.as_str()?.trim().to_owned());
            paths.iter().map(named).collect()
        });
    paths
        .filter(|paths| paths.iter().all(|path| !path.is_empty()))
        .map(Call::WorktreeDone)
        .ok_or_else(|| format!("Give 1 to {MAX_PATHS} `paths`, each a worktree's top folder."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::{Tool, INSTRUCTIONS};

    #[test]
    fn every_agent_gets_it_without_a_permission_and_no_key_outside_does() {
        let tool = Tool::WorktreeDone;
        assert_eq!(Tool::named(tool.name()), Some(tool));
        assert!(Tool::ALL.contains(&tool) && tool.for_session_key());
        assert!(!tool.for_key() && !tool.runs_agents() && !tool.plan_holds());
        assert!(INSTRUCTIONS.contains(tool.name()));
    }

    #[test]
    fn it_takes_folders_and_nothing_empty() {
        let parse = |arguments: Value| Tool::WorktreeDone.parse(&arguments);
        assert_eq!(
            parse(json!({"paths": [" ../app-wt/fix "]})),
            Ok(Call::WorktreeDone(vec!["../app-wt/fix".into()]))
        );
        for bad in [
            json!({}),
            json!({"paths": []}),
            json!({"paths": "a"}),
            json!({"paths": [""]}),
            json!({"paths": [1]}),
            json!({"paths": vec!["a"; MAX_PATHS + 1]}),
        ] {
            assert!(parse(bad.clone()).is_err(), "{bad}");
        }
    }
}
