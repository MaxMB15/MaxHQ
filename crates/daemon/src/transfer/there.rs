// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `CheckFiles`: which of the files a reply names are there, so the apps
//! make only those a link. The apps ask on their own as a reply shows, so
//! this answers less than a download would: only for a name the viewer
//! opens, only in the agent's own folders, and never by reading a file,
//! following a link or looking in a folder macOS would ask you about. A
//! path outside the agent's folders counts as not there, whatever is at it.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use maxhq_client::media;
use maxhq_protocol::message::CHECK_FILES_MOST;
use tokio::sync::Semaphore;

use super::{disk, guest_path, in_guest_folders};
use crate::drive::{Place, PlaceHost};
use crate::folders::in_turn;
use crate::session::holders::HolderPlaces;

/// How long the answer waits for a folder that hangs, as on a network disk
/// that went away.
const ANSWER_IN: Duration = Duration::from_secs(5);

/// The turns the checks take. Nobody waits on one, so a disk that hangs
/// ties up this many threads at most.
static TURNS: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(2)));

/// The ones of `paths` that are files in the agent's folders, as it asked
/// for them.
pub async fn check(
    place: &Place,
    mut paths: Vec<String>,
    places: &dyn HolderPlaces,
) -> Result<Vec<String>, String> {
    if paths.len() > CHECK_FILES_MOST {
        return Err(format!("ask about at most {CHECK_FILES_MOST} at once"));
    }
    paths.retain(|path| media::extension(path).is_some());
    if paths.is_empty() {
        return Ok(paths);
    }
    match place.host {
        PlaceHost::Local => {
            let roots = [place.cwd.clone(), place.attachments.clone()];
            let look = move || Ok(here(&roots, paths, std::env::home_dir().as_deref()));
            in_turn(&TURNS, ANSWER_IN, "the folder took too long to read", look).await
        }
        PlaceHost::Guest { workspace } => {
            let asked: Vec<(String, String)> = paths
                .into_iter()
                .filter_map(|path| Some((guest_path(place, &path).ok()?, path)))
                .filter(|(inside, _)| in_guest_folders(place, inside))
                .collect();
            let inside = asked.iter().map(|(inside, _)| inside.clone()).collect();
            let there = places.check_files(workspace, inside).await?;
            // A container's answer counts only for what was asked.
            let there: HashSet<String> = there.into_iter().collect();
            Ok(asked
                .into_iter()
                .filter(|(inside, _)| there.contains(inside))
                .map(|(_, path)| path)
                .collect())
        }
    }
}

/// The ones of `paths` that are files below `roots` on this device.
fn here(roots: &[PathBuf], mut paths: Vec<String>, home: Option<&Path>) -> Vec<String> {
    paths.retain(|path| {
        !disk::asks(roots, path, home)
            && disk::opened(roots, path).is_ok_and(|found| found.is_file())
    });
    paths
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::Mutex;

    use futures::stream::{self, BoxStream, StreamExt};
    use maxhq_core::fs_ext::symlink;
    use maxhq_protocol::guest::Worktree;
    use maxhq_protocol::ids::{AgentId, DeviceId, WorkspaceId};
    use maxhq_protocol::model::Vendor;

    use super::*;
    use crate::session::clock::BoxFuture;
    use crate::session::holders::{Holders, PlaceChange};
    use crate::session::vendors::History;
    use crate::testing::TempDir;

    fn asked(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|path| (*path).to_owned()).collect()
    }

    /// An agent's folder and attachments folder, and one outside both.
    fn folders() -> (TempDir, [PathBuf; 2], PathBuf) {
        let dir = TempDir::new();
        let cwd = dir.path().join("work");
        let attachments = dir.path().join("attachments");
        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir_all(cwd.join("src/notes.md")).unwrap();
        fs::create_dir_all(&attachments).unwrap();
        fs::create_dir_all(&elsewhere).unwrap();
        fs::write(cwd.join("src/main.rs"), "fn main() {}").unwrap();
        fs::write(cwd.join("README.md"), "# Example").unwrap();
        fs::write(attachments.join("sent.png"), "png").unwrap();
        fs::write(elsewhere.join("secret.md"), "x").unwrap();
        symlink(elsewhere.join("secret.md"), cwd.join("linked.md")).unwrap();
        symlink(&elsewhere, cwd.join("through")).unwrap();
        (dir, [cwd, attachments], elsewhere)
    }

    #[test]
    fn only_files_in_the_agents_folders_are_there() {
        let (_dir, roots, elsewhere) = folders();
        let full = roots[0].join("src/main.rs").display().to_string();
        let sent = roots[1].join("sent.png").display().to_string();
        let outside = elsewhere.join("secret.md").display().to_string();
        let there = here(
            &roots,
            asked(&[
                "src/main.rs",
                "README.md",
                &full,
                &sent,
                // Not there, a folder, a link, one through a link, and out.
                "src/gone.rs",
                "src/notes.md",
                "linked.md",
                "through/secret.md",
                "../elsewhere/secret.md",
                &outside,
                "",
                "a\0b.md",
            ]),
            None,
        );
        assert_eq!(there, asked(&["src/main.rs", "README.md", &full, &sent]));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn nothing_in_a_folder_macos_asks_about_is_looked_at_unless_you_picked_it() {
        let dir = TempDir::new();
        let home = dir.path().to_path_buf();
        let project = home.join("Documents/project");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("plan.md"), "# Plan").unwrap();
        fs::write(home.join("todo.md"), "x").unwrap();
        let from_home = asked(&["Documents/project/plan.md", "todo.md"]);
        assert_eq!(
            here(std::slice::from_ref(&home), from_home, Some(&home)),
            asked(&["todo.md"])
        );
        assert_eq!(
            here(&[project], asked(&["plan.md"]), Some(&home)),
            asked(&["plan.md"])
        );
    }

    /// A container that says `there` is there, and keeps what it was asked.
    struct Container {
        there: Vec<String>,
        asked: Mutex<Vec<String>>,
    }

    impl HolderPlaces for Container {
        fn local(&self) -> Arc<dyn Holders> {
            unreachable!("a check starts nothing")
        }

        fn guest(&self, _workspace: WorkspaceId) -> Option<Arc<dyn Holders>> {
            None
        }

        fn changes(&self) -> BoxStream<'static, PlaceChange> {
            stream::pending().boxed()
        }

        fn worktree(
            &self,
            _workspace: WorkspaceId,
            _agent: AgentId,
            _branch: String,
            _base: Option<String>,
        ) -> BoxFuture<Result<Worktree, String>> {
            unreachable!("a check makes no worktree")
        }

        fn history(
            &self,
            _workspace: WorkspaceId,
            _vendor: Vendor,
            _config_dir: String,
            _session: String,
            _agent: AgentId,
            _bytes: Option<u64>,
        ) -> Option<Box<dyn History>> {
            None
        }

        fn check_files(
            &self,
            _workspace: WorkspaceId,
            paths: Vec<String>,
        ) -> BoxFuture<Result<Vec<String>, String>> {
            *self.asked.lock().unwrap() = paths;
            let there = self.there.clone();
            Box::pin(async move { Ok(there) })
        }
    }

    fn boxed(host: PlaceHost) -> Place {
        Place {
            device: DeviceId::derive("devbox"),
            workspace: WorkspaceId::derive("box"),
            cwd: PathBuf::from("/home/agent/work/app"),
            attachments: PathBuf::from("/srv/attachments/lead"),
            host,
            dispatcher: false,
            trust: None,
            claude_artifacts: true,
            guidance: false,
            compact_at: None,
        }
    }

    #[tokio::test]
    async fn a_container_is_asked_only_about_the_agents_own_files() {
        let workspace = WorkspaceId::derive("box");
        let place = boxed(PlaceHost::Guest { workspace });
        let container = Container {
            there: asked(&["/home/agent/work/app/src/main.rs", "/etc/hosts.txt"]),
            asked: Mutex::default(),
        };
        let paths = asked(&[
            "src/main.rs",
            "src/gone.rs",
            "../other/main.rs",
            "/etc/hosts.txt",
            "/srv/attachments/lead/sent.png",
            ".env",
        ]);
        let there = check(&place, paths, &container).await.unwrap();
        assert_eq!(there, asked(&["src/main.rs"]));
        assert_eq!(
            *container.asked.lock().unwrap(),
            asked(&[
                "/home/agent/work/app/src/main.rs",
                "/home/agent/work/app/src/gone.rs",
                "/srv/attachments/lead/sent.png",
            ])
        );
    }

    #[tokio::test]
    async fn too_many_and_names_the_viewer_never_opens_are_not_looked_at() {
        let place = boxed(PlaceHost::Local);
        let nothing = Container {
            there: Vec::new(),
            asked: Mutex::default(),
        };
        let many = vec!["a.md".to_owned(); CHECK_FILES_MOST + 1];
        assert!(check(&place, many, &nothing).await.is_err());
        let secret = asked(&[".env", "id_rsa", "key.pem"]);
        assert_eq!(check(&place, secret, &nothing).await, Ok(Vec::new()));
    }
}
