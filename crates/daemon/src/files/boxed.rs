// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The editor's files in a container. They're read and written there by a
//! process of their own that `maxd guest` starts as user `agent`,
//! `maxd guest files`. So a link or a path that gets past every check still
//! leads only where that user may go, and a file it makes is that user's.
//! It ends a while after the last ask.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use maxhq_hold::RunAs;
use maxhq_protocol::files::{FilesAnswer, FilesAsk, FilesWhy};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncWrite};

use super::{Home, No};
use crate::guest::apart::{self, Apart, Talk};

/// How long the process stays with nothing to do.
const QUIET: Duration = Duration::from_secs(60);

/// The user whose files they are.
const AGENT: &str = "agent";

/// An ask about the files around the folder `cwd`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct InFolder {
    pub(crate) cwd: String,
    /// The top folder the ask is about, or none for `Open`.
    pub(crate) top: Option<String>,
    pub(crate) ask: FilesAsk,
}

/// What the process is asked and answers.
pub(crate) struct InContainer;

impl Talk for InContainer {
    type Ask = InFolder;
    type Answer = FilesAnswer;
    const WHAT: &'static str = "reads files for the editor";
    const STOPPED: &'static str = "The container stopped halfway.";
    const TOO_LONG: &'static str = "That's too much for one answer.";

    fn refused(reason: String) -> FilesAnswer {
        No::new(FilesWhy::Unreachable, reason).into()
    }
}

/// Asks a process that runs as the user `who` finds.
pub(crate) fn asker(who: fn(&str) -> std::io::Result<Option<RunAs>>) -> Apart<InContainer> {
    Apart::new(Arc::new(move || {
        let user = who(AGENT).map_err(|err| format!("couldn't find user {AGENT}: {err}"))?;
        apart::spawn::<InContainer>(&["files".as_ref()], user.as_ref())
    }))
}

/// Answers the asks that come on `from`, on `to`.
pub(crate) async fn serve(
    from: impl AsyncRead + Unpin,
    to: impl AsyncWrite + Unpin,
    quiet: Duration,
) -> std::io::Result<()> {
    let home = Home::own(false);
    let answer =
        |InFolder { cwd, top, ask }| super::here(PathBuf::from(cwd), top, ask, home.clone());
    apart::serve::<InContainer, _>(from, to, quiet, answer, || true).await
}

/// `maxd guest files`: answers on stdin and stdout until that ends, as
/// whoever started it.
pub(crate) fn main() -> std::process::ExitCode {
    apart::main::<InContainer>(async {
        if let Some(data) = Home::own(false).data {
            tokio::task::spawn_blocking(move || super::mend(&data));
        }
        serve(tokio::io::stdin(), tokio::io::stdout(), QUIET)
            .await
            .map_err(|err| err.to_string())
    })
}
