// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Notices when a Claude account's limit is refilled before its reset time.
//! You use a Claude reset on claude.ai or in Claude's own apps, and none of
//! them tells `maxd`, so the account's next reading does: until its reset
//! time a limit only fills up, so one that reads far lower was refilled.
//! The agents it held can then carry on. Codex needs none of this, as
//! `maxd` spends its resets itself.

use std::collections::HashMap;

use maxhq_protocol::ids::AccountId;
use maxhq_protocol::model::{Account, UsageWindow, Vendor};
use maxhq_protocol::state::{Change, Entity};
use tokio::sync::broadcast::error::RecvError;

use crate::hub::Hub;

/// A limit at or above this percentage is used up, as the apps show it.
const USED_UP: f64 = 99.0;

/// How many percentage points lower a limit reads at least once it's
/// refilled. It also reads under half of what it did. Two readings of one
/// limit, from the CLI's own report and from a check, can differ by less.
const DROP: f64 = 5.0;

/// The limits each account had at its latest reading.
#[derive(Default)]
struct Readings(HashMap<AccountId, Vec<UsageWindow>>);

impl Readings {
    /// Takes in the account's latest reading, and says whether it shows a
    /// limit that was refilled. An account limit that's still used up holds
    /// every agent, so nothing counts while one is.
    fn read(&mut self, account: &Account) -> bool {
        let Some(usage) = &account.usage else {
            return false;
        };
        let before = self.0.insert(account.id, usage.windows.clone());
        let refilled = before.unwrap_or_default().iter().any(|was| {
            was.resets_at.is_none_or(|at| at > usage.checked_at)
                && (usage.windows.iter()).any(|is| same_limit(was, is) && dropped(was, is))
        });
        refilled && !usage.windows.iter().any(holds_all)
    }
}

/// Whether both read the same limit: the account's own or one model's, of
/// one length.
fn same_limit(was: &UsageWindow, is: &UsageWindow) -> bool {
    was.scope == is.scope && was.window_minutes == is.window_minutes
}

/// Whether the limit reads so much lower that it was refilled.
fn dropped(was: &UsageWindow, is: &UsageWindow) -> bool {
    was.used_percent - is.used_percent >= DROP && is.used_percent < was.used_percent / 2.0
}

/// Whether the limit is used up and covers the whole account.
fn holds_all(window: &UsageWindow) -> bool {
    window.scope.is_none() && window.used_percent >= USED_UP
}

/// The Claude account a change shows, if it's one.
fn claude(change: &Change) -> Option<&Account> {
    match change {
        Change::Upsert {
            value: Entity::Account(account),
        } if account.vendor == Vendor::Claude => Some(account),
        _ => None,
    }
}

/// Calls `refilled` with each Claude account whose limit was refilled,
/// until the hub stops.
pub async fn watch(hub: Hub, refilled: impl Fn(AccountId)) {
    let mut deltas = hub.subscribe(None).deltas;
    let mut readings = Readings::default();
    let mut look = |account: &Account| {
        if readings.read(account) {
            tracing::info!(account = %account.id, "a Claude limit was refilled before its reset time");
            refilled(account.id);
        }
    };
    loop {
        match deltas.recv().await {
            Ok(delta) => delta.changes.iter().filter_map(claude).for_each(&mut look),
            // Changes went missing, and the accounts as they stand cover them.
            Err(RecvError::Lagged(_)) => hub
                .pick(|entity| match entity {
                    Entity::Account(account) if account.vendor == Vendor::Claude => {
                        Some(account.clone())
                    }
                    _ => None,
                })
                .iter()
                .for_each(&mut look),
            Err(RecvError::Closed) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::ids::DeviceId;
    use maxhq_protocol::model::{LoginKind, Usage, UsagePeriod, UsageSource};
    use maxhq_protocol::time::Timestamp;

    use super::*;

    const RESETS: Timestamp = Timestamp(10_000);

    /// A Claude account read at `at`, with what each limit has used.
    fn account(at: u64, windows: &[(Option<&str>, f64)]) -> Account {
        Account {
            id: AccountId::derive("claude"),
            device: DeviceId::derive("test"),
            vendor: Vendor::Claude,
            label: "Claude".into(),
            config_dir: "/srv/claude".into(),
            email: None,
            organization: None,
            plan: None,
            models: Vec::new(),
            usage: Some(Usage {
                checked_at: Timestamp(at),
                source: UsageSource::ClaudeProbe,
                windows: windows
                    .iter()
                    .map(|(scope, used_percent)| UsageWindow {
                        scope: scope.map(str::to_owned),
                        name: None,
                        window_minutes: 10_080,
                        used_percent: *used_percent,
                        resets_at: Some(RESETS),
                        period: UsagePeriod::Rolling,
                        spend: None,
                    })
                    .collect(),
                reset_credits: None,
                reset_credit_expiry: None,
            }),
            usage_failure: None,
            acp: None,
            login: LoginKind::ConfigDir,
            origin: None,
            model_server: None,
            reset_notice: None,
            models_version: None,
        }
    }

    /// Whether each reading, in order, shows a refill.
    fn read(readings: &[Account]) -> Vec<bool> {
        let mut known = Readings::default();
        readings.iter().map(|one| known.read(one)).collect()
    }

    #[test]
    fn a_limit_that_reads_far_lower_was_refilled_once() {
        for used in [100.0, 42.0, 8.0] {
            assert_eq!(
                read(&[
                    account(1_000, &[(None, used)]),
                    account(2_000, &[(None, 1.0)]),
                    account(3_000, &[(None, 0.0)]),
                ]),
                [false, true, false],
                "from {used}%"
            );
        }
    }

    #[test]
    fn the_same_limit_read_a_little_lower_was_not() {
        assert_eq!(
            read(&[
                account(1_000, &[(None, 100.0)]),
                account(2_000, &[(None, 94.0)]),
                account(3_000, &[(None, 4.0)]),
                account(4_000, &[(None, 0.0)]),
            ]),
            [false, false, true, false]
        );
    }

    #[test]
    fn a_limit_that_reached_its_reset_time_was_not() {
        assert_eq!(
            read(&[
                account(1_000, &[(None, 100.0)]),
                account(RESETS.0, &[(None, 0.0)]),
            ]),
            [false, false]
        );
    }

    #[test]
    fn a_models_own_limit_counts_unless_the_week_is_used_up() {
        assert_eq!(
            read(&[
                account(1_000, &[(None, 60.0), (Some("fable"), 100.0)]),
                account(2_000, &[(None, 40.0), (Some("fable"), 0.0)]),
            ]),
            [false, true]
        );
        assert_eq!(
            read(&[
                account(1_000, &[(None, 100.0), (Some("fable"), 100.0)]),
                account(2_000, &[(None, 100.0), (Some("fable"), 0.0)]),
                account(3_000, &[(None, 0.0), (Some("fable"), 0.0)]),
            ]),
            [false, false, true]
        );
    }
}
