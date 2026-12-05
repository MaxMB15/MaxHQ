// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What runs one test host. The lease store keeps the hosts, the queue and
//! the timers, and hands each step that touches a machine to the host's
//! [`TestBackend`]: the Simulator on the Mac, the emulator, the Incus
//! container or the macOS VM.

use std::path::PathBuf;
use std::time::Duration;

use futures::future::BoxFuture;
use futures::FutureExt;
use maxhq_core::leases::LogRead;
use maxhq_protocol::ids::LeaseId;
use maxhq_protocol::leases::{KeyPress, Orientation, RunOutput, TestHostBackend, TestKind, VmSize};
use maxhq_protocol::Secret;

use super::input::{NO_KEYS, NO_TURNS};
use crate::agent_device::logs::LogLines;

/// What a backend that can't pair the app with a test `maxd` answers.
pub const NO_PAIR: &str =
    "Only an iOS Simulator lease in the macOS VM pairs the app with a test MaxHQ.";

/// What a backend that reads no app log answers, for what it runs.
pub fn no_logs(kind: TestKind, backend: TestHostBackend) -> String {
    match (kind, backend) {
        (TestKind::Linux, _) => "A Linux lease has no app log MaxHQ reads. Read a log file with \
                                 lease_run instead, such as {\"command\": [\"tail\", \"-n\", \
                                 \"200\", \"<file>\"]} or {\"command\": [\"grep\", \"-n\", \
                                 \"error\", \"<file>\"]}."
            .to_owned(),
        (_, TestHostBackend::MacVm) => {
            "Reading the app log isn't available on macOS VM leases yet.".to_owned()
        }
        _ => "This lease has no app log MaxHQ reads.".to_owned(),
    }
}

/// What a build made.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Built {
    /// The agent-device version it drives with, when it has one.
    pub agent_device: Option<String>,
    /// The VM's size, for a macOS VM.
    pub vm: Option<VmSize>,
}

/// The machine one lease drives.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LeaseTarget {
    /// The lease.
    pub lease: LeaseId,
    /// The Simulator's UDID, the emulator's serial or the container's
    /// name, as [`TestBackend::start`] answered.
    pub target: String,
}

/// One kind of test machine on one backend on this device.
pub trait TestBackend: Send + Sync + 'static {
    /// What it offers.
    fn kind(&self) -> TestKind;

    /// What runs it.
    fn backend(&self) -> TestHostBackend;

    /// What this device lacks to run it, as the setup text the app shows,
    /// or none when it has all it needs. Detection answers here; the store
    /// asks at start and on every check.
    fn detect(&self) -> BoxFuture<'_, Option<String>>;

    /// Makes the host from nothing, or after it failed, and leaves it
    /// clean and ready for a lease.
    fn build(&self) -> BoxFuture<'_, Result<Built, String>>;

    /// Gets a machine ready for `lease` and answers its target.
    fn start(&self, lease: LeaseId) -> BoxFuture<'_, Result<String, String>>;

    /// Runs one command on the lease's machine.
    fn run<'a>(
        &'a self,
        on: &'a LeaseTarget,
        command: &'a [String],
        timeout: Duration,
    ) -> BoxFuture<'a, Result<RunOutput, String>>;

    /// Presses `keys` in order, `repeat` times over, on the machine, as a
    /// hardware keyboard does. Only a Simulator or emulator presses keys.
    fn keys<'a>(
        &'a self,
        on: &'a LeaseTarget,
        keys: &'a [KeyPress],
        repeat: u16,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<(), String>> {
        let _ = (on, keys, repeat, timeout);
        async { Err(NO_KEYS.to_owned()) }.boxed()
    }

    /// Turns the machine's screen `to` a way and answers the way it is
    /// then, or with no `to` only answers it. Only a Simulator or emulator
    /// turns.
    fn rotate<'a>(
        &'a self,
        on: &'a LeaseTarget,
        to: Option<Orientation>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Orientation, String>> {
        let _ = (on, to, timeout);
        async { Err(NO_TURNS.to_owned()) }.boxed()
    }

    /// Starts a throwaway test `maxd` beside the machine, `maxd` or the
    /// host's own, for the app on its Simulator to pair with, and answers
    /// the pairing code. One the lease started before stops first, and the
    /// lease's close stops it. Only a Simulator on the VM test host pairs,
    /// where the test `maxd` stays inside the lease.
    fn pair<'a>(
        &'a self,
        on: &'a LeaseTarget,
        maxd: Option<PathBuf>,
    ) -> BoxFuture<'a, Result<Secret, String>> {
        let _ = (on, maxd);
        async { Err(NO_PAIR.to_owned()) }.boxed()
    }

    /// Reads the app log agent-device's `logs start` keeps for the lease.
    /// Only a Simulator or emulator on this device has one `maxd` reads.
    fn read_logs<'a>(
        &'a self,
        on: &'a LeaseTarget,
        read: &'a LogRead,
    ) -> BoxFuture<'a, Result<LogLines, String>> {
        let _ = (on, read);
        let refused = no_logs(self.kind(), self.backend());
        async move { Err(refused) }.boxed()
    }

    /// Whether [`TestBackend::read_logs`] reads, so the answers to
    /// `logs path` and `logs start` can say how to read the log.
    fn reads_logs(&self) -> bool {
        false
    }

    /// A PNG of the machine's screen, at any size.
    fn screenshot<'a>(&'a self, on: &'a LeaseTarget) -> BoxFuture<'a, Result<Vec<u8>, String>>;

    /// Installs the app at `source` on the machine and says what it did.
    fn install<'a>(
        &'a self,
        on: &'a LeaseTarget,
        source: PathBuf,
    ) -> BoxFuture<'a, Result<String, String>>;

    /// Ends the lease on the machine: closes agent-device's session, then
    /// takes the machine back to a clean state.
    fn close<'a>(&'a self, on: &'a LeaseTarget) -> BoxFuture<'a, Result<(), String>>;

    /// Takes the whole host back to a clean state, such as after `maxd`
    /// restarted while a lease ran.
    fn reset(&self) -> BoxFuture<'_, Result<(), String>>;
}
