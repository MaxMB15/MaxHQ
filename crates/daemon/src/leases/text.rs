// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the lease tools say to an agent: names, states, why a lease ended,
//! what a command printed and how to drive a machine.

use maxhq_core::leases::MAX_OUTPUT_BYTES;
use maxhq_protocol::ids::LeaseId;
use maxhq_protocol::leases::{
    KeyPress, LeaseEnd, LeaseState, Orientation, RunOutput, TestHost, TestHostBackend,
    TestHostState, TestKind, TestLease,
};

/// What a kind is called, as the app calls it.
pub fn kind_label(kind: TestKind) -> &'static str {
    match kind {
        TestKind::IosSimulator => "iOS Simulator",
        TestKind::AndroidEmulator => "Android emulator",
        TestKind::Linux => "Linux",
        TestKind::Macos => "macOS VM",
    }
}

/// What a backend is called, as the app calls it.
fn backend_label(backend: TestHostBackend) -> &'static str {
    match backend {
        TestHostBackend::IncusTest => "test container",
        TestHostBackend::MacVm => "Mac VM",
        TestHostBackend::MacHost => "Mac itself",
        TestHostBackend::HostEmulator => "emulator",
    }
}

/// Why a lease ended, as one sentence.
pub fn end_reason(end: LeaseEnd) -> &'static str {
    match end {
        LeaseEnd::Closed => "It was closed.",
        LeaseEnd::TimeUp => "It reached its time limit.",
        LeaseEnd::Idle => "It went too long without a call.",
        LeaseEnd::HolderGone => "Its agent was archived or deleted.",
        LeaseEnd::EndedByYou => "It was ended in the MaxHQ app.",
        LeaseEnd::HostFailed => "Its test host failed, or MaxHQ restarted while it ran.",
    }
}

/// What a caller reads about a lease it can't use now.
pub fn not_ready(lease: &TestLease) -> String {
    let id = lease.id;
    match lease.state {
        LeaseState::Queued => format!("Lease {id} is still waiting for a host."),
        LeaseState::Starting => format!("Lease {id} is still starting. Try again shortly."),
        LeaseState::Ready => format!("Lease {id} is ready."),
        LeaseState::Ending => format!("Lease {id} is ending."),
        LeaseState::Ended => format!(
            "Lease {id} has ended. {} Call lease_open for a new one.",
            lease.ended.map_or("", end_reason)
        ),
    }
}

/// One host as a line of `list_test_hosts`.
pub fn host_line(host: &TestHost) -> String {
    let state = match host.state {
        TestHostState::Unavailable => "not available",
        TestHostState::Off => "not built yet; build it in the MaxHQ app",
        TestHostState::Building => "being built",
        TestHostState::Warm => "ready",
        TestHostState::Leased => "leased",
        TestHostState::Resetting => "going back to a clean state",
        TestHostState::Failed => "failed",
    };
    let mut line = format!(
        "- {} on the {}: {state}",
        kind_label(host.kind),
        backend_label(host.backend)
    );
    if host.queue > 0 {
        line.push_str(&format!(", {} waiting", host.queue));
    }
    line.push('.');
    for note in [&host.setup, &host.error].into_iter().flatten() {
        line.push(' ');
        line.push_str(note);
    }
    line
}

/// What one command printed, for the agent.
pub fn run_output(output: &RunOutput, timeout_seconds: u32) -> String {
    let mut text = match (output.timed_out, output.exit_code) {
        (true, _) => format!("Stopped after {timeout_seconds} seconds."),
        (false, Some(code)) => format!("Exit code {code}."),
        (false, None) => "Ended by a signal.".to_owned(),
    };
    for (name, out) in [("stdout", &output.stdout), ("stderr", &output.stderr)] {
        if !out.is_empty() {
            text.push_str(&format!("\n{name}:\n{out}"));
        }
    }
    if output.truncated {
        text.push_str(&format!(
            "\nThe output was cut at {} KiB.",
            MAX_OUTPUT_BYTES / 1024
        ));
    }
    text
}

/// What a call that pressed keys says.
pub fn pressed(keys: &[KeyPress], repeat: u16) -> String {
    let names = keys
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(", ");
    match (keys.len(), repeat) {
        (_, 1) => format!("Pressed {names}."),
        (1, times) => format!("Pressed {names} {times} times."),
        (_, times) => format!("Pressed {names}, {times} times over."),
    }
}

/// The command a key call shows as in the app's recent commands.
pub fn keys_command(keys: &[KeyPress], repeat: u16) -> Vec<String> {
    let mut words = vec!["keys".to_owned()];
    words.extend(keys.iter().map(ToString::to_string));
    if repeat > 1 {
        words.extend(["--repeat".to_owned(), repeat.to_string()]);
    }
    words
}

/// What a call that turned the screen, or asked which way it is, says.
pub fn turned(to: Option<Orientation>, now: Orientation) -> String {
    match to {
        Some(_) => format!("Turned the screen to {}.", now.name()),
        None => format!("The screen is {}.", now.name()),
    }
}

/// The command a turn shows as in the app's recent commands.
pub fn rotate_command(to: Option<Orientation>) -> Vec<String> {
    vec![
        "orientation".to_owned(),
        to.map_or("current", Orientation::name).to_owned(),
    ]
}

/// What `lease_pair` says once the lease's test MaxHQ listens, with its
/// pairing code.
pub fn paired(lease: LeaseId, code: &str) -> String {
    format!(
        "A test MaxHQ runs beside lease {lease}, empty and on loopback only. Its pairing code \
         is:\n{code}\n\
         With the app installed, open it with lease_run [\"open\", \"{code}\"], answer iOS's \
         Open in MaxHQ question with [\"alert\", \"accept\"], then press Pair on the screen \
         that shows the code. Or paste it under Scan, Or paste the code. It works once, for 10 \
         minutes. lease_pair again starts a fresh one, and lease_close stops it."
    )
}

/// How to drive a ready lease's machine.
pub fn quick_start(lease: &TestLease, minutes: u16, idle_minutes: u16) -> String {
    let id = lease.id;
    let target = lease.target.as_deref().unwrap_or_default();
    let head = format!(
        "Lease {id} on the {} {target} is ready. It lasts {minutes} minutes and ends after \
         {idle_minutes} minutes without a call. Call lease_close with it when you're done.",
        kind_label(lease.kind)
    );
    let select_all = if lease.kind == TestKind::AndroidEmulator {
        "Ctrl+A"
    } else {
        "Cmd+A"
    };
    let body = if lease.kind == TestKind::Linux {
        "Run one program at a time with lease_run, such as [\"uname\", \"-a\"]. Copy a build in \
         with lease_install."
            .to_owned()
    } else {
        format!(
            "Drive it with lease_run and one agent-device command, without --platform, --udid, \
             --serial, --config or --session, which MaxHQ adds:\n\
             - [\"open\", \"<bundle-or-package-id>\"] launches the app and starts the session \
             the other commands need.\n\
             - [\"snapshot\", \"-i\"] lists what's on screen with @eN refs.\n\
             - [\"press\", \"@e3\"] and [\"fill\", \"@e5\", \"text\"] act on a ref.\n\
             - [\"alert\", \"accept\"], [\"back\"] and [\"home\"] do what they say.\n\
             - {{\"keys\": [\"{select_all}\", \"Backspace\"]}} in place of a command presses \
             keys, \"repeat\" presses them more than once, and {{\"orientation\": \
             \"landscape-left\"}} turns the screen.\n\
             Prefer refs from a snapshot to coordinates. Install a build with lease_install and \
             look at the screen with lease_screenshot. Don't use simctl or adb for these; they \
             don't reach lease {id}."
        )
    };
    format!("{head}\n{body}")
}
