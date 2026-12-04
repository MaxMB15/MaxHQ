// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A lease's calls on a test host whose `maxd guest` answers them over the
//! guest link, as the `linux` container's and the macOS VM's do.

use std::time::Duration;

use base64::Engine as _;
use futures::future::BoxFuture;
use maxhq_protocol::guest::{GuestToHost, HostToGuest};
use maxhq_protocol::ids::LeaseId;
use maxhq_protocol::leases::{KeyPress, Orientation, RunOutput};
use maxhq_protocol::Secret;

use crate::transfer::MakeRequest;

/// How long the host waits past a run's own timeout for its answer.
pub(super) const RUN_SLACK: Duration = Duration::from_secs(30);

/// How long the host waits for any other answer.
pub(super) const ANSWER_WAIT: Duration = Duration::from_secs(600);

/// What the guest's answer of the wrong kind says.
pub(super) const WRONG: &str = "the test host answered something else";

/// A test host's guest, which answers requests.
pub(super) trait Guest: Send + Sync {
    /// Sends the guest the request `make` builds and waits up to `wait`
    /// for its answer.
    fn ask(&self, wait: Duration, make: MakeRequest) -> BoxFuture<'_, Result<GuestToHost, String>>;
}

/// Runs `command` for `lease`.
pub(super) async fn run<G: Guest + ?Sized>(
    guest: &G,
    lease: LeaseId,
    command: &[String],
    timeout: Duration,
) -> Result<RunOutput, String> {
    let command = command.to_vec();
    let timeout_seconds = seconds(timeout);
    let make = Box::new(move |req| HostToGuest::LeaseRun {
        req,
        lease,
        command,
        timeout_seconds,
    });
    match guest.ask(timeout + RUN_SLACK, make).await? {
        GuestToHost::LeaseRan { result, .. } => result,
        _ => Err(WRONG.to_owned()),
    }
}

/// Presses `keys`, `repeat` times over, for `lease`.
pub(super) async fn keys<G: Guest + ?Sized>(
    guest: &G,
    lease: LeaseId,
    keys: &[KeyPress],
    repeat: u16,
    timeout: Duration,
) -> Result<(), String> {
    let keys = keys.to_vec();
    let timeout_seconds = seconds(timeout);
    let make = Box::new(move |req| HostToGuest::LeaseKeys {
        req,
        lease,
        keys,
        repeat,
        timeout_seconds,
    });
    match guest.ask(timeout + RUN_SLACK, make).await? {
        GuestToHost::LeaseDone { result, .. } => result,
        _ => Err(WRONG.to_owned()),
    }
}

/// Turns `lease`'s screen to `to`, or says which way it is when `to` is
/// none.
pub(super) async fn rotate<G: Guest + ?Sized>(
    guest: &G,
    lease: LeaseId,
    to: Option<Orientation>,
    timeout: Duration,
) -> Result<Orientation, String> {
    let timeout_seconds = seconds(timeout);
    let make = Box::new(move |req| HostToGuest::LeaseRotate {
        req,
        lease,
        to,
        timeout_seconds,
    });
    match guest.ask(timeout + RUN_SLACK, make).await? {
        GuestToHost::LeaseTurned { result, .. } => result,
        _ => Err(WRONG.to_owned()),
    }
}

fn seconds(timeout: Duration) -> u32 {
    u32::try_from(timeout.as_secs()).unwrap_or(u32::MAX)
}

/// The PNG of `lease`'s screen.
pub(super) async fn screenshot<G: Guest + ?Sized>(
    guest: &G,
    lease: LeaseId,
) -> Result<Vec<u8>, String> {
    let make = Box::new(move |req| HostToGuest::LeaseScreenshot { req, lease });
    match guest.ask(ANSWER_WAIT, make).await? {
        GuestToHost::LeaseScreen { result, .. } => base64::engine::general_purpose::STANDARD
            .decode(result?.data)
            .map_err(|_| "the screenshot doesn't read".to_owned()),
        _ => Err(WRONG.to_owned()),
    }
}

/// Installs the upload the guest finds at `path`.
pub(super) async fn install<G: Guest + ?Sized>(
    guest: &G,
    lease: LeaseId,
    path: String,
) -> Result<(), String> {
    let make = Box::new(move |req| HostToGuest::LeaseInstall { req, lease, path });
    match guest.ask(ANSWER_WAIT, make).await? {
        GuestToHost::LeaseDone { result, .. } => result,
        _ => Err(WRONG.to_owned()),
    }
}

/// Starts a test `maxd` for `lease`, the upload the guest finds at
/// `program` or the guest's own, and answers its pairing code.
pub(super) async fn pair<G: Guest + ?Sized>(
    guest: &G,
    lease: LeaseId,
    program: Option<String>,
    timeout: Duration,
) -> Result<Secret, String> {
    let timeout_seconds = seconds(timeout);
    let make = Box::new(move |req| HostToGuest::LeasePair {
        req,
        lease,
        program,
        timeout_seconds,
    });
    match guest.ask(timeout + RUN_SLACK, make).await? {
        GuestToHost::LeasePaired { result, .. } => result,
        _ => Err(WRONG.to_owned()),
    }
}

/// Ends `lease`'s session in the guest.
pub(super) async fn close<G: Guest + ?Sized>(guest: &G, lease: LeaseId) -> Result<(), String> {
    let make = Box::new(move |req| HostToGuest::LeaseClose { req, lease });
    match guest.ask(ANSWER_WAIT, make).await? {
        GuestToHost::LeaseDone { result, .. } => result,
        _ => Err(WRONG.to_owned()),
    }
}
