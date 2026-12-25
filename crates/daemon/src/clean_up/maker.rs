// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which worktrees Claude Code made for a sub-agent. A folder's place and
//! name don't prove that, since people and agents make worktrees in the same
//! places. Claude Code's own record beside the sub-agent's transcript does:
//! it names the folder, and says that it was made for the sub-agent.
//!
//! Such a worktree is one its session can do without. Claude Code removes
//! them too, only later, and it refuses to go on with a sub-agent whose
//! worktree isn't there, so nothing is ever done in another folder instead.
//! Once it's back, the sub-agent goes on in it.
//!
//! A worktree that a session itself runs in isn't one of these. You're asked
//! at its end whether to keep it, so one that's still there may be there on
//! purpose, and without it the session goes on in the folder you start it
//! from. Codex and Cursor clean up their own, and know more of them than
//! anyone here can tell.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use maxhq_protocol::attention::show_hidden;
use maxhq_protocol::time::Timestamp;

use super::around::plain;
use crate::observe::claude::subagent::Meta;

/// Where Claude Code makes them, in a repository's main folder.
const HOLDER: &str = ".claude/worktrees";

/// The most characters of what a sub-agent was for. A session wrote it.
const TITLE: usize = 80;

/// A worktree that Claude Code made for a sub-agent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Made {
    /// The session the sub-agent belongs to.
    pub(super) session: String,
    /// What the sub-agent was for, in a few words.
    pub(super) title: Option<String>,
    /// When the session or the sub-agent last wrote something.
    pub(super) last: Timestamp,
}

/// The records of sub-agents in Claude Code's config folders, by the
/// sub-agent's ID.
#[derive(Clone, Debug, Default)]
pub(super) struct Makers(HashMap<String, Vec<PathBuf>>);

impl Makers {
    /// Finds them under `configs`. This blocks.
    pub(super) fn read(configs: &[PathBuf]) -> Self {
        let inside = |dir: PathBuf| {
            let entries = fs::read_dir(dir).into_iter().flatten().flatten();
            entries.map(|entry| entry.path())
        };
        let mut found: HashMap<String, Vec<PathBuf>> = HashMap::new();
        // `projects/<folder>/<session>/subagents/agent-<id>.meta.json`
        let records = (configs.iter())
            .flat_map(|config| inside(config.join("projects")))
            .flat_map(inside)
            .flat_map(|session| inside(session.join("subagents")));
        for record in records {
            let id = (record.file_name().and_then(|name| name.to_str()))
                .and_then(|name| name.strip_prefix("agent-"))
                .and_then(|name| name.strip_suffix(".meta.json"))
                .map(str::to_owned);
            if let Some(id) = id {
                found.entry(id).or_default().push(record);
            }
        }
        Self(found)
    }

    /// Who made the worktree at `tree` of the repository at `repo`, when a
    /// single record names exactly this folder. Both are real paths.
    pub(super) fn of(&self, repo: &Path, tree: &Path) -> Option<Made> {
        let name = tree.file_name()?.to_str()?;
        let id = name.strip_prefix("agent-").filter(|id| is_id(id))?;
        if tree.parent() != Some(repo.join(HOLDER).as_path()) {
            return None;
        }
        let [record] = &self.0.get(id)?[..] else {
            return None;
        };
        let meta = Meta::parse(&fs::read(record).ok()?)?;
        if !meta.own_worktree || plain(meta.worktree_path?.into()) != tree {
            return None;
        }
        let subagents = record.parent()?;
        let folder = subagents.parent()?;
        let session = folder.file_name()?.to_str()?.to_owned();
        // Without either transcript nobody can tell when it was last at work.
        let of_session = written(&folder.with_file_name(format!("{session}.jsonl")))?;
        let own = written(&subagents.join(format!("agent-{id}.jsonl")))?;
        Some(Made {
            session,
            title: (meta.description).map(|text| show_hidden(&text).chars().take(TITLE).collect()),
            last: of_session.max(own),
        })
    }
}

/// Whether `id` is one Claude Code gives a sub-agent, such as
/// `a1b2c3d4e5f607182`.
fn is_id(id: &str) -> bool {
    id.len() == 17
        && id.starts_with('a')
        && (id.bytes()).all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn written(path: &Path) -> Option<Timestamp> {
    let at = path.metadata().ok()?.modified().ok()?;
    let since = at.duration_since(SystemTime::UNIX_EPOCH).ok()?;
    Some(Timestamp(u64::try_from(since.as_millis()).ok()?))
}
