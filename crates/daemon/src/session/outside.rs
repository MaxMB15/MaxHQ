// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Ending a stopped agent's processes without its container's guest.
//!
//! A container that ran out of memory can be too slow for its guest to
//! answer, for hours, because of what the agent runs in it. A stop over the
//! guest link then never arrives. So a holder that was asked to stop while
//! its link is down is ended through its systemd scope, which Incus reaches
//! without the guest. Until it has ended, its agent doesn't show as stopped.

use std::time::{Duration, Instant};

use maxhq_protocol::ids::{AgentId, SessionId};
use maxhq_protocol::timeline::NoticeLevel;
use tracing::{info, warn};

use super::held::Hold;
use super::{Input, Manager};

/// How long the guest link has to come back before a holder is ended
/// without it. A link that drops for an update is back sooner, and the stop
/// over it lets the CLI finish first.
pub(super) const OUTSIDE_AFTER: Duration = Duration::from_secs(10);

/// How long to wait after a try that failed.
pub(super) const OUTSIDE_RETRY: Duration = Duration::from_secs(60);

/// What the agent's timeline says once MaxHQ starts on it.
const ENDING: &str = "This agent's container isn't answering, so what the agent runs may still be \
                      going. MaxHQ is ending it from outside the container.";

/// What it says once that worked.
const ENDED: &str = "Everything this agent ran has ended.";

/// What an agent that stops another hears while that one may run on.
pub(super) const MAY_RUN_ON: &str =
    "Its container isn't answering, so what it runs may still be going. MaxHQ keeps trying to end \
     it, also from outside the container, and list_agents shows it as unreachable until it has.";

/// How far ending a holder from outside its container is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Outside {
    /// Nothing to end this way.
    #[default]
    Off,
    /// It's ended at `at`, unless its guest answers first. `failed` says
    /// whether an earlier try did.
    Due { at: Instant, failed: bool },
    /// A try runs.
    Ending { failed: bool },
    /// It ended, and so did all it ran.
    Ended,
}

impl Manager {
    /// Whether a holder that was asked to stop may still run, because its
    /// container runs but doesn't answer.
    fn may_run_on(&self, hold: &Hold) -> bool {
        hold.stopping
            && hold.outside != Outside::Ended
            && (hold.record.workspace)
                .is_some_and(|workspace| !self.link_up(workspace) && !self.stopping(workspace))
    }

    /// Whether what an agent you stopped runs may still be going.
    pub(super) fn runs_on(&self, lead: AgentId) -> bool {
        self.held
            .get(&lead)
            .filter(|held| held.paused.is_some())
            .and_then(|held| self.session_of(held))
            .and_then(|session| self.holds.get(&session))
            .is_some_and(|hold| self.may_run_on(hold))
    }

    /// Plans to end a holder from outside its container, if it was asked to
    /// stop and its guest can't be asked.
    pub(super) fn end_outside_later(&mut self, session: SessionId) {
        let at = self.clock.now() + OUTSIDE_AFTER;
        if self
            .holds
            .get(&session)
            .is_some_and(|hold| self.may_run_on(hold))
            && let Some(hold) = self.holds.get_mut(&session)
            && hold.outside == Outside::Off
        {
            hold.outside = Outside::Due { at, failed: false };
        }
    }

    /// When the next holder is due to be ended from outside.
    pub(super) fn outside_deadline(&self) -> Option<Instant> {
        self.holds
            .values()
            .filter_map(|hold| hold.outside.due())
            .min()
    }

    /// Ends the holders that are due. One whose guest answers again stops
    /// over its link instead.
    pub(super) fn end_outside_due(&mut self) {
        let now = self.clock.now();
        let due: Vec<SessionId> = (self.holds.iter())
            .filter(|(_, hold)| hold.outside.due().is_some_and(|at| at <= now))
            .map(|(session, _)| *session)
            .collect();
        for session in due {
            let runs_on = (self.holds.get(&session)).is_some_and(|hold| self.may_run_on(hold));
            let Some(hold) = self.holds.get_mut(&session) else {
                continue;
            };
            let Outside::Due { failed, .. } = hold.outside else {
                continue;
            };
            let Some(workspace) = hold.record.workspace.filter(|_| runs_on) else {
                hold.outside = Outside::Off;
                continue;
            };
            hold.outside = Outside::Ending { failed };
            if !failed {
                self.tell_stopped(session, NoticeLevel::Warning, ENDING);
            }
            let ending = self.places.end_outside(workspace, session);
            let tx = self.tx.clone();
            tokio::spawn(async move {
                let result = ending.await;
                let _ = tx.send(Input::EndedOutside { session, result });
            });
        }
    }

    /// A try to end a holder from outside its container came back.
    pub(super) fn ended_outside(&mut self, session: SessionId, result: Result<(), String>) {
        let at = self.clock.now() + OUTSIDE_RETRY;
        let Some(hold) = self.holds.get_mut(&session) else {
            return;
        };
        let Outside::Ending { failed } = hold.outside else {
            return;
        };
        match result {
            Ok(()) => {
                info!(%session, "ended the holder from outside its container");
                hold.outside = Outside::Ended;
                self.tell_stopped(session, NoticeLevel::Info, ENDED);
            }
            Err(reason) => {
                warn!(%session, "couldn't end the holder from outside its container: {reason}");
                hold.outside = Outside::Due { at, failed: true };
                if !failed {
                    let text = format!(
                        "MaxHQ couldn't end what this agent runs from outside its container \
                         ({reason}). It tries again every minute, and as soon as the container \
                         answers. Restarting the container ends it too, with everything else \
                         that runs there."
                    );
                    self.tell_stopped(session, NoticeLevel::Warning, &text);
                }
            }
        }
        for lead in self.leads_of(session) {
            self.publish(lead);
        }
    }

    /// Adds a line to the timeline of each agent of a holder that you
    /// stopped. One that stops for another reason, such as to free its
    /// memory, comes back by itself and says nothing.
    fn tell_stopped(&mut self, session: SessionId, level: NoticeLevel, text: &str) {
        for lead in self.leads_of(session) {
            if (self.held.get(&lead)).is_some_and(|held| held.paused.is_some()) {
                self.notice_at(lead, level, text);
            }
        }
    }
}

impl Outside {
    /// When the next try is due.
    fn due(self) -> Option<Instant> {
        match self {
            Outside::Due { at, .. } => Some(at),
            _ => None,
        }
    }
}
