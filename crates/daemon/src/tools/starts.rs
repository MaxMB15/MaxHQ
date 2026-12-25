// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Keeps an agent on this device from starting on a CLI in the moments an
//! update has that CLI away.

use std::path::{Path, PathBuf};

use maxhq_protocol::model::Tool;
use tokio::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

use super::defs::{self, Def};

/// One for each CLI of [`defs::ALL`]. A start holds it to read, and an
/// update that takes the CLI away holds it alone.
static AWAY: [RwLock<()>; defs::ALL.len()] = [const { RwLock::const_new(()) }; defs::ALL.len()];

/// Which of [`defs::ALL`] `is` picks.
fn place_of(is: impl Fn(&Def) -> bool) -> Option<usize> {
    defs::ALL.iter().position(|def| is(def))
}

/// Waits while an update has the CLI `program` starts away, and keeps one
/// from taking it until the guard is dropped. A program that was looked for
/// in the meantime is only a name, and is looked for again.
pub async fn start(program: &mut PathBuf) -> Option<RwLockReadGuard<'static, ()>> {
    let at = place_of(|def| program.file_stem().is_some_and(|name| name == def.binary))?;
    let there = AWAY[at].read().await;
    if program.as_path() == Path::new(defs::ALL[at].binary)
        && let Some(found) = super::find_here(defs::ALL[at])
    {
        *program = found;
    }
    Some(there)
}

/// Waits until no agent is starting on `tool`'s CLI, and holds up the next
/// ones until the guard is dropped.
pub async fn take_away(tool: Tool) -> RwLockWriteGuard<'static, ()> {
    let at = place_of(|def| def.tool == tool).expect("every CLI has a definition");
    AWAY[at].write().await
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use futures::FutureExt;

    use super::*;

    #[tokio::test]
    async fn a_start_waits_while_an_update_has_its_cli_away() {
        // Cursor's, which no update in another test takes.
        let mut agent = PathBuf::from("/somewhere/bin/agent");
        let mut other = PathBuf::from("/somewhere/bin/node");
        let starting = start(&mut agent).await;
        assert!(starting.is_some());
        assert!(take_away(Tool::Cursor).now_or_never().is_none());
        drop(starting);
        let away = take_away(Tool::Cursor).await;
        assert!(start(&mut other).await.is_none(), "it's no agent CLI");
        let waits = tokio::spawn(async move { start(&mut agent).await.is_some() });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waits.is_finished());
        drop(away);
        assert!(waits.await.unwrap());
    }
}
