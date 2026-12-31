// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Leaving the app over files with changes that aren't saved. The page says
//! whether it has any. While it does, a quit, a closing window and an update
//! that wants to restart the app wait here for your answer in the page's
//! dialog. With nothing unsaved nobody waits, and a page that stopped or went
//! away can't hold the app open.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::watch;

/// How long the page has to say it heard the question. A busy page takes a
/// moment, and one that takes longer has stopped.
pub const HEARD_WITHIN: Duration = Duration::from_secs(5);

/// How often a wait looks whether the page still answers.
const LOOK_EVERY: Duration = Duration::from_secs(1);

/// How many looks in a row the page may stay silent while its dialog is up.
/// It outlasts a page that's only busy.
const SILENT_LOOKS: u32 = 10;

/// What came of asking.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Leave {
    /// Nothing is unsaved, or you said to go on.
    Yes,
    /// You stay.
    No,
    /// The page doesn't answer, so nobody can say.
    Silent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    Asked,
    Heard,
    Answered(bool),
}

struct Ask {
    id: u32,
    stage: watch::Sender<Stage>,
}

#[derive(Default)]
struct State {
    unsaved: bool,
    ask: Option<Ask>,
    next: u32,
}

/// Whether the page has unsaved files, and the question that's open.
#[derive(Default)]
pub struct Leaving(Mutex<State>);

impl Leaving {
    /// The page has unsaved files, or none anymore.
    pub fn set_unsaved(&self, unsaved: bool) {
        self.lock().unsaved = unsaved;
    }

    /// Whether the page has unsaved files.
    pub fn unsaved(&self) -> bool {
        self.lock().unsaved
    }

    /// The page heard the question with this id and shows its dialog.
    pub fn heard(&self, id: u32) {
        self.move_to(id, Stage::Heard);
    }

    /// Your answer to the question with this id.
    pub fn answered(&self, id: u32, leave: bool) {
        self.move_to(id, Stage::Answered(leave));
    }

    /// The page is gone, as on a reload, and its text with it.
    pub fn page_gone(&self) {
        let mut state = self.lock();
        state.unsaved = false;
        // Whoever waits sees the question go, and goes on.
        state.ask = None;
    }

    /// Waits for your word on leaving. `tell` asks the page, with the id its
    /// answer carries. A question that's already open is asked again, so one
    /// dialog answers all who wait, and a page that stopped with its dialog
    /// up shows. `answers` says whether the page answers at all.
    pub async fn wait(&self, tell: impl FnOnce(u32), answers: impl Fn() -> bool) -> Leave {
        let Some((id, mut stage)) = self.ask() else {
            return Leave::Yes;
        };
        tell(id);
        let heard = tokio::time::timeout(HEARD_WITHIN, stage.wait_for(|now| *now != Stage::Asked));
        match heard.await {
            Err(_) => return Leave::Silent,
            Ok(Err(_)) => return Leave::Yes,
            Ok(Ok(_)) => {}
        }
        let mut silent = 0;
        loop {
            let answer = stage.wait_for(|now| matches!(now, Stage::Answered(_)));
            match tokio::time::timeout(LOOK_EVERY, answer).await {
                Ok(Ok(now)) if *now == Stage::Answered(false) => return Leave::No,
                Ok(_) => return Leave::Yes,
                Err(_) if answers() => silent = 0,
                Err(_) => {
                    silent += 1;
                    if silent >= SILENT_LOOKS {
                        return Leave::Silent;
                    }
                }
            }
        }
    }

    /// The open question, or a new one. None with nothing unsaved.
    fn ask(&self) -> Option<(u32, watch::Receiver<Stage>)> {
        let mut state = self.lock();
        if !state.unsaved {
            return None;
        }
        let open = state
            .ask
            .take()
            .filter(|ask| !matches!(*ask.stage.borrow(), Stage::Answered(_)));
        let ask = open.unwrap_or_else(|| {
            state.next += 1;
            Ask {
                id: state.next,
                stage: watch::Sender::new(Stage::Asked),
            }
        });
        ask.stage.send_replace(Stage::Asked);
        let waits = (ask.id, ask.stage.subscribe());
        state.ask = Some(ask);
        Some(waits)
    }

    fn move_to(&self, id: u32, stage: Stage) {
        let state = self.lock();
        if let Some(ask) = state.ask.as_ref().filter(|ask| ask.id == id) {
            ask.stage.send_replace(stage);
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unsaved() -> Leaving {
        let leaving = Leaving::default();
        leaving.set_unsaved(true);
        leaving
    }

    #[tokio::test]
    async fn nothing_unsaved_leaves_at_once_and_asks_nobody() {
        let leaving = Leaving::default();
        let asked = |_| panic!("nobody should be asked");
        assert_eq!(leaving.wait(asked, || true).await, Leave::Yes);
    }

    #[tokio::test]
    async fn your_answer_decides() {
        for (leave, came) in [(true, Leave::Yes), (false, Leave::No)] {
            let leaving = unsaved();
            let tell = |id| {
                leaving.heard(id);
                leaving.answered(id, leave);
            };
            assert_eq!(leaving.wait(tell, || true).await, came);
        }
    }

    #[tokio::test]
    async fn an_answer_to_an_older_question_counts_for_nothing() {
        let leaving = unsaved();
        let old = leaving.ask().unwrap().0;
        leaving.answered(old, false);
        let tell = |id| {
            assert_ne!(id, old);
            leaving.answered(old, false);
            leaving.heard(id);
            leaving.answered(id, true);
        };
        assert_eq!(leaving.wait(tell, || true).await, Leave::Yes);
    }

    #[tokio::test]
    async fn one_answer_goes_to_all_who_wait() {
        let leaving = unsaved();
        let first = leaving.wait(|id| leaving.heard(id), || true);
        let second = leaving.wait(
            |id| {
                leaving.heard(id);
                leaving.answered(id, false);
            },
            || true,
        );
        assert_eq!(tokio::join!(first, second), (Leave::No, Leave::No));
    }

    #[tokio::test(start_paused = true)]
    async fn a_page_that_never_hears_or_stops_later_holds_nothing() {
        let leaving = unsaved();
        assert_eq!(leaving.wait(|_| {}, || true).await, Leave::Silent);
        let tell = |id| leaving.heard(id);
        assert_eq!(leaving.wait(tell, || false).await, Leave::Silent);
    }

    #[tokio::test]
    async fn a_page_that_goes_away_takes_the_question_along() {
        let leaving = unsaved();
        let waits = leaving.wait(|id| leaving.heard(id), || true);
        let goes = async { leaving.page_gone() };
        assert_eq!(tokio::join!(waits, goes).0, Leave::Yes);
        assert!(!leaving.unsaved());
    }
}
