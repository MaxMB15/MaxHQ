// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which agent just changed a file, from the edits its tools name. A command
//! that writes a file names none, so nobody is said to have.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use maxhq_protocol::files::FilesAnswer;
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::timeline::FileEdit;

use super::Where;
use crate::drive::PlaceHost;

/// How long an edit tells whose a change is. An agent says what it edits
/// before it does, and may wait for your yes in between.
const RECENT: Duration = Duration::from_secs(60);

/// How many edits are kept.
const KEPT: usize = 256;

/// The files agents edited lately.
#[derive(Clone, Default)]
pub(crate) struct Edits(Arc<Mutex<VecDeque<Edit>>>);

struct Edit {
    host: PlaceHost,
    /// The whole path, as the agent's system writes it.
    path: PathBuf,
    agent: AgentId,
    at: Instant,
}

impl Edits {
    /// Notes the files `agent` edits, whose folder is `cwd`.
    pub(crate) fn note(&self, host: PlaceHost, cwd: &Path, agent: AgentId, edits: &[FileEdit]) {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        for edit in edits.iter().take(KEPT) {
            let path = cwd.join(&edit.path);
            kept.retain(|one| one.host != host || one.path != path);
            if kept.len() == KEPT {
                kept.pop_front();
            }
            kept.push_back(Edit {
                host,
                path,
                agent,
                at: Instant::now(),
            });
        }
    }

    /// Says in a watch's answer whose each change is.
    pub(super) fn say(&self, at: &Where, answer: &mut FilesAnswer) {
        let FilesAnswer::Changed { files, .. } = answer else {
            return;
        };
        let kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        for file in files {
            let path = Path::new(&file.path);
            file.by = (kept.iter().rev())
                .find(|one| {
                    // The same checkout: what's left of the path without the
                    // file's own is a folder around the editor's.
                    let top = || one.path.ancestors().nth(path.components().count());
                    one.host == at.host
                        && one.at.elapsed() < RECENT
                        && one.path.ends_with(path)
                        && top().is_some_and(|top| at.cwd.starts_with(top))
                })
                .map(|one| one.agent);
        }
    }
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::files::ChangedOnDisk;
    use maxhq_protocol::ids::WorkspaceId;
    use maxhq_protocol::timeline::FileOp;

    use super::*;

    #[test]
    fn a_change_is_the_agents_whose_tool_named_that_very_file() {
        let edits = Edits::default();
        let agent = |name: &str| AgentId::derive(name);
        let edit = |path: &str| FileEdit {
            path: path.into(),
            old_path: None,
            op: FileOp::Modify,
            additions: 1,
            deletions: 0,
            patch: None,
        };
        let boxed = PlaceHost::Guest {
            workspace: WorkspaceId::derive("w"),
        };
        let tree = Path::new("/home/me/work/tree");
        edits.note(PlaceHost::Local, tree, agent("one"), &[edit("src/a")]);
        edits.note(
            PlaceHost::Local,
            Path::new("/home/me/work/other"),
            agent("two"),
            &[edit("/home/me/work/other/src/b")],
        );
        edits.note(boxed, tree, agent("three"), &[edit("src/c")]);
        let by = |host: PlaceHost, cwd: &str, path: &str| {
            let at = Where {
                cwd: cwd.into(),
                top: None,
                host,
            };
            let mut answer = FilesAnswer::Changed {
                folders: Vec::new(),
                files: vec![ChangedOnDisk {
                    path: path.into(),
                    version: None,
                    by: None,
                }],
                marks: false,
            };
            edits.say(&at, &mut answer);
            match answer {
                FilesAnswer::Changed { files, .. } => files[0].by,
                _ => None,
            }
        };
        let local = PlaceHost::Local;
        assert_eq!(by(local, "/home/me/work/tree", "src/a"), Some(agent("one")));
        assert_eq!(
            by(local, "/home/me/work/tree/src", "src/a"),
            Some(agent("one"))
        );
        // The same name in another checkout, or on another system.
        assert_eq!(by(local, "/home/me/work/tree", "src/b"), None);
        assert_eq!(by(local, "/home/me/work/other", "src/a"), None);
        assert_eq!(by(local, "/home/me/work/tree", "src/c"), None);
        assert_eq!(
            by(boxed, "/home/me/work/tree", "src/c"),
            Some(agent("three"))
        );
        edits.note(local, tree, agent("four"), &[edit("src/a")]);
        assert_eq!(
            by(local, "/home/me/work/tree", "src/a"),
            Some(agent("four"))
        );
    }
}
