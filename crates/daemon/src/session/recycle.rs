// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Moving a Codex app-server onto a new Codex binary when you ask, with
//! Restart CLI now. It keeps running the binary it started with, for every
//! thread of its account, so it stops once none of them is busy or waits on
//! you. The next send starts the new binary and adopts the threads again,
//! as after any stop.

use maxhq_protocol::ids::SessionId;
use maxhq_protocol::model::Vendor;

use super::held::{is_busy, ServerKey};
use super::Manager;

impl Manager {
    /// Marks an app-server to stop once it's idle, when it's older than the
    /// Codex installed where it runs.
    pub(super) fn recycle_old(&mut self, key: ServerKey) {
        let session = self.servers.get(&key).and_then(|server| server.session);
        if session.is_some_and(|session| self.runs_old_cli(session)) {
            self.recycle.insert(key);
        }
    }

    /// Stops each marked app-server that has gone idle.
    pub(super) fn recycle_idle(&mut self) {
        if self.recycle.is_empty() {
            return;
        }
        let marked: Vec<ServerKey> = self.recycle.iter().copied().collect();
        for key in marked {
            let Some(session) = self.servers.get(&key).and_then(|server| server.session) else {
                // It stopped on its own, so the next start runs the new binary.
                self.recycle.remove(&key);
                continue;
            };
            let idle = self.server_runs(session)
                && self.server_idle(key, session)
                && self.codex_leads(key).iter().all(|lead| {
                    (self.held.get(lead)).is_some_and(|held| self.rests(held))
                        || !self.in_use(*lead, session)
                });
            if idle {
                self.recycle.remove(&key);
                tracing::info!(%session, "stopping an idle Codex app-server so it runs the new binary");
                self.release_server(key, session);
            }
        }
    }

    /// Whether no thread on the app-server is busy, waits on you or has an
    /// action in flight.
    pub(super) fn server_idle(&self, key: ServerKey, session: SessionId) -> bool {
        let waiting = self
            .servers
            .get(&key)
            .is_some_and(|server| !server.waiting.is_empty());
        let busy = self.held.values().any(|held| {
            held.vendor() == Vendor::Codex
                && held.server_key() == key
                && is_busy(&held.agent.activity)
        });
        let in_flight = self.routed.values().any(|routed| *routed == session);
        let reaching = self
            .holds
            .get(&session)
            .is_some_and(|hold| hold.reaching.is_some());
        !(waiting || busy || in_flight || reaching)
    }
}
