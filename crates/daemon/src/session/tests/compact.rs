// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where an agent's conversation compacts: the point its CLI starts with,
//! and the one a running CLI takes when you pick another or the device's
//! default changes.

use maxhq_protocol::model::{DeviceSettingChange, InboxChange, DEFAULT_COMPACT_AT};

use super::*;

impl Harness {
    /// Picks the agent's own compaction point, or none for the device's.
    pub(super) async fn compact_at(&mut self, agent: AgentId, tokens: Option<u32>) {
        let change = InboxChange::CompactAt { tokens };
        let outcome = self
            .act(|key| ClientMessage::SetInbox { key, agent, change })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
        assert_eq!(self.agent(agent).inbox.compact_at, tokens);
    }

    /// The compaction points drivers were told, oldest first.
    pub(super) fn told_compact(&self) -> Vec<String> {
        self.vendors
            .log()
            .into_iter()
            .filter(|entry| entry.starts_with("compact "))
            .collect()
    }

    /// The compaction point the newest Claude Code CLI started with.
    pub(super) fn launched_compact(&self) -> Option<u32> {
        self.vendors
            .claude_places()
            .last()
            .expect("a Claude Code CLI started")
            .compact_at
    }
}

/// Sets the device's default for Claude Code or Codex agents.
async fn default_for(h: &mut Harness, vendor: Vendor, value: u32) {
    let change = match vendor {
        Vendor::Claude => DeviceSettingChange::ClaudeCompactAt { value },
        Vendor::Codex => DeviceSettingChange::CodexCompactAt { value },
        other => panic!("no default for {other:?}"),
    };
    let outcome = h
        .act(|key| ClientMessage::UpdateDeviceSettings {
            key,
            device: device().id,
            changes: vec![change],
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
}

#[tokio::test]
async fn a_running_claude_cli_takes_the_point_you_pick_at_once() {
    let mut h = Harness::new();
    let (agent, _) = h.start_claude(Some("work")).await;
    assert_eq!(h.launched_compact(), Some(DEFAULT_COMPACT_AT));

    h.compact_at(agent, Some(150_000)).await;
    h.logged(&format!("compact {agent} at 150000")).await;
    h.compact_at(agent, Some(0)).await;
    h.logged(&format!("compact {agent} at the model's point"))
        .await;
    // Less than Claude Code takes reads as its least.
    h.compact_at(agent, Some(50_000)).await;
    h.logged(&format!("compact {agent} at 100000")).await;
    h.compact_at(agent, None).await;
    h.logged(&format!("compact {agent} at 200000")).await;

    // The device's default picked as a number is the point it has.
    h.compact_at(agent, Some(DEFAULT_COMPACT_AT)).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(
        h.told_compact(),
        [
            format!("compact {agent} at 150000"),
            format!("compact {agent} at the model's point"),
            format!("compact {agent} at 100000"),
            format!("compact {agent} at 200000"),
        ]
    );
}

#[tokio::test]
async fn a_new_default_reaches_only_the_agents_without_a_point_of_their_own() {
    let mut h = Harness::new();
    h.cursor_account(LoginKind::ConfigDir);
    let (plain, _) = h.start_claude(Some("one")).await;
    let (own, _) = h.start_claude(Some("two")).await;
    let (codex, _) = h.start_codex("thread-1").await;
    let (cursor, _) = h.start_cursor().await;
    h.compact_at(own, Some(300_000)).await;
    h.logged(&format!("compact {own} at 300000")).await;

    default_for(&mut h, Vendor::Claude, 250_000).await;
    h.logged(&format!("compact {plain} at 250000")).await;
    default_for(&mut h, Vendor::Codex, 0).await;
    h.logged(&format!("compact {codex} at the model's point"))
        .await;
    // A Cursor agent compacts at its own point, whatever you pick.
    h.compact_at(cursor, Some(400_000)).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(
        h.told_compact(),
        [
            format!("compact {own} at 300000"),
            format!("compact {plain} at 250000"),
            format!("compact {codex} at the model's point"),
        ]
    );

    // A new agent starts at the new default.
    h.start_claude(Some("three")).await;
    assert_eq!(h.launched_compact(), Some(250_000));
}
