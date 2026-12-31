// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use maxhq_protocol::model::{DeviceSettings, Usage, UsageSource, Vendor};
use maxhq_protocol::state::EntityKey;

use super::*;
use crate::hub::default_settings;
use crate::secrets::testing::hub_for;

const DAY: u64 = 24 * HOUR;

/// When the test's reset expires.
const EXPIRES: u64 = 1_800_000_000_000;

fn me() -> DeviceId {
    DeviceId::derive("devbox")
}

fn account(device: DeviceId, origin: Option<AccountId>, expiry: Vec<Option<u64>>) -> Account {
    Account {
        id: AccountId::derive("codex"),
        device,
        vendor: Vendor::Codex,
        label: "Work".into(),
        config_dir: "/home/dev/.codex".into(),
        email: None,
        organization: None,
        plan: None,
        models: Vec::new(),
        usage: Some(Usage {
            checked_at: Timestamp(EXPIRES - 10 * DAY),
            source: UsageSource::CodexAppServer,
            windows: Vec::new(),
            reset_credits: Some(u32::try_from(expiry.len()).unwrap()),
            reset_credit_expiry: Some(expiry.into_iter().map(|at| at.map(Timestamp)).collect()),
        }),
        usage_failure: None,
        acp: None,
        login: Default::default(),
        origin,
        model_server: None,
        reset_notice: None,
        models_version: None,
        by_use: None,
    }
}

fn mine() -> Account {
    account(me(), None, vec![Some(EXPIRES), None])
}

fn notice(hours: u16) -> Due {
    Due {
        account: AccountId::derive("codex"),
        notice: ResetNotice {
            expires_at: Timestamp(EXPIRES),
            hours,
        },
    }
}

#[test]
fn a_notice_falls_due_its_lead_time_before_the_reset_expires() {
    let accounts = [mine()];
    for hours in [1, 24, 72] {
        let lead = u64::from(hours) * HOUR;
        let at = |ms: u64| due(&expiring(&accounts, &[], me()), hours, Timestamp(ms));
        assert_eq!(at(EXPIRES - lead - 1), [], "{hours} h: too early");
        assert_eq!(at(EXPIRES - lead), [notice(hours)], "{hours} h: on time");
        assert_eq!(at(EXPIRES - 1), [notice(hours)], "{hours} h: late");
        assert_eq!(at(EXPIRES), [], "{hours} h: expired");
        assert_eq!(
            next(
                &expiring(&accounts, &[], me()),
                hours,
                Timestamp(EXPIRES - lead - 1)
            ),
            Some(Timestamp(EXPIRES - lead)),
            "{hours} h: next"
        );
        assert_eq!(
            next(
                &expiring(&accounts, &[], me()),
                hours,
                Timestamp(EXPIRES - lead)
            ),
            None
        );
    }
}

#[test]
fn off_or_another_devices_account_has_no_notice() {
    let now = Timestamp(EXPIRES - HOUR);
    assert_eq!(due(&expiring(&[mine()], &[], me()), 0, now), []);
    assert_eq!(next(&expiring(&[mine()], &[], me()), 0, Timestamp(0)), None);
    let theirs = account(DeviceId::derive("other"), None, vec![Some(EXPIRES)]);
    assert_eq!(due(&expiring(&[theirs], &[], me()), 24, now), []);
    let copy = account(me(), Some(AccountId::derive("theirs")), vec![Some(EXPIRES)]);
    assert_eq!(due(&expiring(&[copy], &[], me()), 24, now), []);
}

#[test]
fn a_reset_you_noted_gets_its_notice_too() {
    let mut claude = account(me(), None, Vec::new());
    claude.vendor = Vendor::Claude;
    claude.usage = None;
    let note = |account, expires_at| ResetNote {
        account,
        count: 1,
        expires_at,
        refilled_at: None,
    };
    let mine = note(claude.id, Some(Timestamp(EXPIRES)));
    let never = note(claude.id, None);
    let other = note(AccountId::derive("gone"), Some(Timestamp(EXPIRES)));
    let resets = expiring(&[claude], &[mine, never, other], me());
    assert_eq!(resets, [(AccountId::derive("codex"), Timestamp(EXPIRES))]);
    let now = Timestamp(EXPIRES - HOUR);
    assert_eq!(due(&resets, 24, now), [notice(24)]);
}

#[test]
fn two_resets_expiring_together_get_one_notice() {
    let both = account(me(), None, vec![Some(EXPIRES), Some(EXPIRES)]);
    assert_eq!(
        due(&expiring(&[both], &[], me()), 24, Timestamp(EXPIRES - HOUR)),
        [notice(24)]
    );
}

#[test]
fn a_claim_holds_until_the_reset_expires() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.lock();
    let before = Timestamp(EXPIRES - HOUR);
    assert!(claim(&conn, notice(24), before).unwrap());
    assert!(!claim(&conn, notice(24), before).unwrap(), "sent before");
    assert!(
        claim(&conn, notice(1), before).unwrap(),
        "another lead time"
    );
    let later = Due {
        notice: ResetNotice {
            expires_at: Timestamp(EXPIRES + DAY),
            hours: 24,
        },
        ..notice(24)
    };
    assert!(claim(&conn, later, Timestamp(EXPIRES)).unwrap());
    let left: i64 = conn
        .query_row("SELECT COUNT(*) FROM reset_notices", [], |row| row.get(0))
        .unwrap();
    assert_eq!(left, 1, "only the later reset's row is left");
}

/// A hub on `me()` with `account`, and its device settings stored with
/// `hours` when given.
fn setup(account: Account, hours: Option<u16>) -> (Hub, Db) {
    let hub = hub_for("devbox");
    let db = Db::open_in_memory().unwrap();
    if let Some(hours) = hours {
        let settings = DeviceSettings {
            reset_notice_hours: hours,
            ..default_settings(hub.device())
        };
        db.set_device_settings(&settings).unwrap();
    }
    hub.apply([Change::Upsert {
        value: Entity::Account(account),
    }]);
    (hub, db)
}

fn logged(db: &Db) -> Vec<(String, String)> {
    let conn = db.lock();
    let mut rows = conn
        .prepare("SELECT agent, record FROM notices ORDER BY id")
        .unwrap();
    rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn marked(hub: &Hub) -> Option<ResetNotice> {
    match hub.get(&EntityKey::Account(AccountId::derive("codex"))) {
        Some(Entity::Account(account)) => account.reset_notice,
        _ => None,
    }
}

#[test]
fn a_look_sends_a_notice_once_and_never_again_after_a_restart() {
    let (hub, db) = setup(mine(), None);
    let mut watch = Watch::new(hub.clone(), db.clone());
    let early = Timestamp(EXPIRES - 2 * DAY);
    assert_eq!(watch.look(early), LOOK_AGAIN, "nothing due for a day");
    assert_eq!(logged(&db), []);
    assert_eq!(marked(&hub), None);

    let now = Timestamp(EXPIRES - DAY + 1);
    watch.look(now);
    let rows = logged(&db);
    assert_eq!(rows.len(), 1, "one row by the default lead time");
    assert_eq!(rows[0].0, "", "about no agent");
    assert!(rows[0].1.contains("\"reset_expiring\""), "{}", rows[0].1);
    assert!(rows[0].1.contains("\"Work\""), "{}", rows[0].1);
    assert_eq!(marked(&hub), Some(notice(24).notice));

    watch.look(Timestamp(now.0 + HOUR));
    let mut restarted = Watch::new(hub_for("devbox"), db.clone());
    restarted.hub.apply([Change::Upsert {
        value: Entity::Account(mine()),
    }]);
    restarted.look(Timestamp(now.0 + 2 * HOUR));
    assert_eq!(logged(&db).len(), 1, "no second notice");
    assert_eq!(marked(&restarted.hub), None, "nothing new to show");
}

#[test]
fn each_lead_time_sends_its_own_notice_and_off_sends_none() {
    let (hub, db) = setup(mine(), Some(0));
    let mut watch = Watch::new(hub.clone(), db.clone());
    watch.look(Timestamp(EXPIRES - HOUR / 2));
    assert_eq!(logged(&db), [], "off");

    let mut settings = db.device_settings(me()).unwrap().unwrap();
    settings.reset_notice_hours = 72;
    db.set_device_settings(&settings).unwrap();
    let soon = Duration::from_secs(5 * 60);
    let wait = watch.look(Timestamp(EXPIRES - 72 * HOUR - 5 * 60 * 1000));
    assert_eq!(wait, soon, "looks again as the notice falls due");
    watch.look(Timestamp(EXPIRES - 72 * HOUR));
    assert_eq!(logged(&db).len(), 1, "three days before");
    assert_eq!(marked(&hub), Some(notice(72).notice));

    settings.reset_notice_hours = 1;
    db.set_device_settings(&settings).unwrap();
    watch.look(Timestamp(EXPIRES - HOUR / 2));
    assert_eq!(logged(&db).len(), 2, "an hour before");
    assert_eq!(marked(&hub), Some(notice(1).notice));
}

#[test]
fn only_account_and_settings_changes_wake_the_watch() {
    assert!(about_resets(&Change::Upsert {
        value: Entity::Account(mine()),
    }));
    let hub = hub_for("devbox");
    assert!(about_resets(&Change::Upsert {
        value: Entity::DeviceSettings(default_settings(hub.device())),
    }));
    assert!(!about_resets(&Change::Upsert {
        value: Entity::Device(hub.device().clone()),
    }));
}
