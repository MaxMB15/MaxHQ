// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Turns the rate limits Codex reports into usage windows. The app-server
//! names fields in camel case and rollouts in snake case, and both give a
//! limit a primary and a secondary window. The app-server also says how
//! many resets the account has banked, which a rollout doesn't, and when
//! asked, lists them with when each expires.

use maxhq_protocol::model::{Usage, UsagePeriod, UsageSource, UsageWindow};
use maxhq_protocol::time::Timestamp;
use serde_json::{json, Value};

/// The limit every Codex plan has. Its windows are the account's own, so
/// they have no scope.
pub const OWN_LIMIT: &str = "codex";

/// The windows of one Codex limit.
#[derive(Clone, Debug, PartialEq)]
pub struct Limit {
    /// The limit's ID, such as `codex`.
    pub id: String,
    /// Its windows, or `None` when Codex sent none, which keeps the ones
    /// read before.
    pub windows: Option<Vec<UsageWindow>>,
}

/// One report of an account's limits.
#[derive(Clone, Debug, PartialEq)]
pub struct Reading {
    /// When Codex reported them.
    pub checked_at: Timestamp,
    /// Where they came from.
    pub source: UsageSource,
    /// The limits reported.
    pub limits: Vec<Limit>,
    /// Whether `limits` holds every limit the account has, so any other one
    /// shown is gone. The app-server reports them all, and a rollout only
    /// the one its session used.
    pub complete: bool,
    /// The resets the account has banked, when the report said. A reading
    /// that doesn't say leaves the count to the hub, which keeps the last
    /// one read.
    pub reset_credits: Option<u32>,
    /// When each banked reset the report listed expires, soonest first and
    /// `None` for one that never expires. `None` when the report listed
    /// none, as one read without the list doesn't.
    pub reset_credit_expiry: Option<Vec<Option<Timestamp>>>,
}

/// The params of `account/rateLimits/read`. Listing the banked resets is a
/// separate lookup on Codex's side, so only a read that needs their expiry
/// dates asks for it, and the rest get only the count.
pub fn params(list_resets: bool) -> Value {
    json!({ "excludeResetCreditDetails": !list_resets })
}

/// The field names in one format.
struct Keys {
    name: &'static str,
    used: &'static str,
    minutes: &'static str,
    resets: &'static str,
}

/// The app-server's field names.
const APP_SERVER: Keys = Keys {
    name: "limitName",
    used: "usedPercent",
    minutes: "windowDurationMins",
    resets: "resetsAt",
};

/// The field names in rollouts.
const ROLLOUT: Keys = Keys {
    name: "limit_name",
    used: "used_percent",
    minutes: "window_minutes",
    resets: "resets_at",
};

/// The limits in an `account/rateLimits/read` result, read at `checked_at`.
/// An older app-server without `rateLimitsByLimitId` still sends
/// `rateLimits`.
pub fn from_app_server(result: &Value, checked_at: Timestamp) -> Reading {
    let limits = match result.get("rateLimitsByLimitId").and_then(Value::as_object) {
        Some(by_id) => by_id
            .iter()
            .map(|(id, snapshot)| limit(id, snapshot, &APP_SERVER))
            .collect(),
        None => result
            .get("rateLimits")
            .filter(|snapshot| snapshot.is_object())
            .map(|snapshot| {
                let id = snapshot
                    .get("limitId")
                    .and_then(Value::as_str)
                    .unwrap_or(OWN_LIMIT);
                vec![limit(id, snapshot, &APP_SERVER)]
            })
            .unwrap_or_default(),
    };
    Reading {
        checked_at,
        source: UsageSource::CodexAppServer,
        limits,
        complete: true,
        reset_credits: reset_credits(result),
        reset_credit_expiry: reset_credit_expiry(result),
    }
}

/// How many resets a rate-limit result says are banked.
fn reset_credits(result: &Value) -> Option<u32> {
    let count = result
        .get("rateLimitResetCredits")?
        .get("availableCount")?
        .as_u64()?;
    Some(u32::try_from(count).unwrap_or(u32::MAX))
}

/// When each banked reset in a rate-limit result expires, soonest first
/// and never last, or None when the result has no list. Only resets still
/// available count, and one whose expiry is neither a time nor null is
/// left out rather than guessed. Codex may cap the list, so it can hold
/// fewer than the count.
fn reset_credit_expiry(result: &Value) -> Option<Vec<Option<Timestamp>>> {
    let credits = result
        .get("rateLimitResetCredits")?
        .get("credits")?
        .as_array()?;
    let mut expiry: Vec<Option<Timestamp>> = credits
        .iter()
        .filter(|credit| credit.get("status").and_then(Value::as_str) == Some("available"))
        .filter_map(|credit| match credit.get("expiresAt")? {
            Value::Null => Some(None),
            at => at
                .as_u64()
                .map(|secs| Some(Timestamp(secs.saturating_mul(1000)))),
        })
        .collect();
    expiry.sort_by_key(|at| at.map_or(u64::MAX, |at| at.0));
    Some(expiry)
}

/// The limit in a `token_count` event's `rate_limits`, written at
/// `checked_at`.
pub fn from_rollout(rate_limits: &Value, checked_at: Timestamp) -> Option<Reading> {
    if !rate_limits.is_object() {
        return None;
    }
    let id = rate_limits
        .get("limit_id")
        .and_then(Value::as_str)
        .unwrap_or(OWN_LIMIT);
    Some(Reading {
        checked_at,
        source: UsageSource::CodexRollout,
        limits: vec![limit(id, rate_limits, &ROLLOUT)],
        complete: false,
        reset_credits: None,
        reset_credit_expiry: None,
    })
}

/// The usage to show once `reading` arrives, given what showed before. A
/// reading older than that changes nothing. The count of banked resets and
/// their expiry dates are the reading's own and aren't carried here: a
/// count carried with a newer reading would win over a newer count read
/// after a reset was spent, so the hub keeps the last ones read instead.
pub fn merge(earlier: Option<Usage>, reading: &Reading) -> Option<Usage> {
    if let Some(shown) = &earlier
        && shown.checked_at > reading.checked_at
    {
        return earlier;
    }
    let mut windows = earlier.map(|usage| usage.windows).unwrap_or_default();
    windows.retain(|window| {
        match reading
            .limits
            .iter()
            .find(|limit| scope(&limit.id) == window.scope)
        {
            // A limit that sent no windows keeps the ones it had.
            Some(limit) => limit.windows.is_none(),
            None => !reading.complete,
        }
    });
    for limit in &reading.limits {
        windows.extend(limit.windows.iter().flatten().cloned());
    }
    // No scope sorts first, so the account's own windows lead.
    windows.sort_by(|a, b| (&a.scope, a.window_minutes).cmp(&(&b.scope, b.window_minutes)));
    Some(Usage {
        checked_at: reading.checked_at,
        source: reading.source,
        windows,
        reset_credits: reading.reset_credits,
        reset_credit_expiry: reading.reset_credit_expiry.clone(),
    })
}

/// The scope of a limit's windows: none for the account's own limit, and
/// the limit's ID for any other.
pub fn scope(id: &str) -> Option<String> {
    (id != OWN_LIMIT).then(|| id.to_owned())
}

/// One limit's windows from a snapshot, each with the limit's name when
/// Codex gives one.
fn limit(id: &str, snapshot: &Value, keys: &Keys) -> Limit {
    let name = snapshot.get(keys.name).and_then(Value::as_str);
    let windows: Vec<UsageWindow> = ["primary", "secondary"]
        .into_iter()
        .filter_map(|which| window(snapshot.get(which)?, scope(id), name, keys))
        .collect();
    Limit {
        id: id.to_owned(),
        windows: (!windows.is_empty()).then_some(windows),
    }
}

/// One window, or None when it is null or lacks its length or use.
fn window(
    value: &Value,
    scope: Option<String>,
    name: Option<&str>,
    keys: &Keys,
) -> Option<UsageWindow> {
    let window_minutes = u32::try_from(value.get(keys.minutes)?.as_u64()?).ok()?;
    let used_percent = value.get(keys.used)?.as_f64()?;
    let resets_at = value
        .get(keys.resets)
        .and_then(Value::as_u64)
        .map(|secs| Timestamp(secs.saturating_mul(1000)));
    Some(UsageWindow {
        scope,
        name: name.map(str::to_owned),
        window_minutes,
        used_percent,
        resets_at,
        period: UsagePeriod::Rolling,
        spend: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const RATE_LIMITS: &str = include_str!("fixtures/rate_limits.json");

    fn window(scope: Option<&str>, minutes: u32, used: f64, resets: u64) -> UsageWindow {
        UsageWindow {
            scope: scope.map(str::to_owned),
            name: None,
            window_minutes: minutes,
            used_percent: used,
            resets_at: Some(Timestamp(resets * 1000)),
            period: UsagePeriod::Rolling,
            spend: None,
        }
    }

    fn app_server_reading() -> Reading {
        let result: Value = serde_json::from_str(RATE_LIMITS).unwrap();
        from_app_server(&result, Timestamp(1_000))
    }

    #[test]
    fn app_server_limits_become_windows() {
        let usage = merge(None, &app_server_reading()).unwrap();
        assert_eq!(usage.source, UsageSource::CodexAppServer);
        assert_eq!(usage.checked_at, Timestamp(1_000));
        assert_eq!(
            usage.windows,
            vec![
                window(None, 300, 41.0, 1_792_907_222),
                window(None, 10_080, 12.0, 1_793_494_022),
                UsageWindow {
                    name: Some("Codex Mini".into()),
                    ..window(Some("codex_mini"), 300, 3.0, 1_792_906_000)
                },
            ]
        );
    }

    #[test]
    fn a_rollout_carries_the_limit_name() {
        let rate_limits = json!({
            "limit_id": "codex_mini",
            "limit_name": "Codex Mini",
            "primary": { "used_percent": 8.0, "window_minutes": 300, "resets_at": 1_792_906_000 },
            "secondary": { "used_percent": 2.0, "window_minutes": 10080, "resets_at": 1_793_494_022 }
        });
        let reading = from_rollout(&rate_limits, Timestamp(1)).unwrap();
        let windows = reading.limits[0].windows.as_ref().unwrap();
        let names: Vec<_> = windows
            .iter()
            .map(|w| (w.scope.as_deref(), w.name.as_deref(), w.window_minutes))
            .collect();
        assert_eq!(
            names,
            [
                (Some("codex_mini"), Some("Codex Mini"), 300),
                (Some("codex_mini"), Some("Codex Mini"), 10_080)
            ]
        );
    }

    #[test]
    fn null_windows_keep_the_earlier_ones() {
        let earlier = Usage {
            checked_at: Timestamp(500),
            source: UsageSource::CodexAppServer,
            windows: vec![
                window(None, 300, 1.0, 1),
                window(Some("codex_premium"), 10_080, 77.0, 9),
                window(Some("codex_retired"), 10_080, 5.0, 9),
            ],
            reset_credits: Some(5),
            reset_credit_expiry: None,
        };
        let usage = merge(Some(earlier), &app_server_reading()).unwrap();
        let scopes: Vec<_> = usage
            .windows
            .iter()
            .map(|w| (w.scope.as_deref(), w.window_minutes, w.used_percent))
            .collect();
        assert_eq!(
            scopes,
            vec![
                (None, 300, 41.0),
                (None, 10_080, 12.0),
                (Some("codex_mini"), 300, 3.0),
                // codex_premium came back with null windows, so it keeps
                // its last numbers. codex_retired is gone.
                (Some("codex_premium"), 10_080, 77.0),
            ]
        );
    }

    #[test]
    fn rollout_limits_update_only_their_own_limit_when_newer() {
        let shown = merge(None, &app_server_reading());
        let rate_limits = json!({
            "limit_id": "codex",
            "limit_name": null,
            "primary": { "used_percent": 55.5, "window_minutes": 300, "resets_at": 1_792_907_222 },
            "secondary": { "used_percent": 13.0, "window_minutes": 10080, "resets_at": 1_793_494_022 },
            "credits": null,
            "plan_type": "plus"
        });
        let newer = from_rollout(&rate_limits, Timestamp(2_000)).unwrap();
        let usage = merge(shown.clone(), &newer).unwrap();
        assert_eq!(usage.source, UsageSource::CodexRollout);
        assert_eq!(usage.windows[0].used_percent, 55.5);
        assert_eq!(usage.windows[1].used_percent, 13.0);
        assert_eq!(
            usage.windows[2].scope.as_deref(),
            Some("codex_mini"),
            "a rollout reports one limit, so the others stay"
        );

        let older = from_rollout(&rate_limits, Timestamp(10)).unwrap();
        assert_eq!(merge(shown.clone(), &older), shown);
    }

    #[test]
    fn the_banked_resets_come_from_the_app_server_only() {
        let usage = merge(None, &app_server_reading()).unwrap();
        assert_eq!(usage.reset_credits, Some(2), "the fixture banks two");

        // An app-server that doesn't say leaves the count unset.
        let result = json!({ "rateLimits": { "limitId": "codex", "primary": null } });
        let reading = from_app_server(&result, Timestamp(2_000));
        assert_eq!(reading.reset_credits, None);
        assert_eq!(
            merge(Some(usage.clone()), &reading).unwrap().reset_credits,
            None
        );

        // A rollout never says, and leaves the count to the hub.
        let rate_limits = json!({
            "limit_id": "codex",
            "primary": { "used_percent": 5.0, "window_minutes": 300, "resets_at": 1 }
        });
        let rollout = from_rollout(&rate_limits, Timestamp(3_000)).unwrap();
        assert_eq!(rollout.reset_credits, None);
        assert_eq!(merge(Some(usage), &rollout).unwrap().reset_credits, None);

        // None left reads as zero.
        let result = json!({ "rateLimitResetCredits": { "availableCount": 0, "credits": null } });
        assert_eq!(
            from_app_server(&result, Timestamp(1)).reset_credits,
            Some(0)
        );
    }

    /// A reset as Codex lists it, expiring at `expires` in unix seconds.
    fn credit(id: &str, status: &str, expires: Value) -> Value {
        json!({
            "id": id,
            "grantedAt": 1_790_000_000,
            "expiresAt": expires,
            "status": status,
            "resetType": "codexRateLimits",
            "title": null,
            "description": null
        })
    }

    /// The expiry dates a result with `count` banked and `credits` listed
    /// shows.
    fn listed(count: u32, credits: Value) -> Option<Vec<Option<Timestamp>>> {
        let result = json!({
            "rateLimitResetCredits": { "availableCount": count, "credits": credits }
        });
        let reading = from_app_server(&result, Timestamp(1));
        assert_eq!(reading.reset_credits, Some(count));
        let usage = merge(None, &reading).unwrap();
        assert_eq!(usage.reset_credit_expiry, reading.reset_credit_expiry);
        reading.reset_credit_expiry
    }

    #[test]
    fn a_read_without_the_list_has_no_dates() {
        assert_eq!(listed(2, Value::Null), None);
        assert_eq!(app_server_reading().reset_credit_expiry, None);
        // A rollout never lists them.
        let rate_limits = json!({ "limit_id": "codex", "primary": null });
        let rollout = from_rollout(&rate_limits, Timestamp(1)).unwrap();
        assert_eq!(rollout.reset_credit_expiry, None);
    }

    #[test]
    fn an_empty_list_has_no_dates_to_show() {
        assert_eq!(listed(0, json!([])), Some(Vec::new()));
    }

    #[test]
    fn listed_resets_expire_soonest_first_and_never_last() {
        let credits = json!([
            credit("later", "available", json!(1_800_000_000)),
            credit("never", "available", Value::Null),
            credit("soon", "available", json!(1_795_000_000)),
        ]);
        assert_eq!(
            listed(3, credits),
            Some(vec![
                Some(Timestamp(1_795_000_000_000)),
                Some(Timestamp(1_800_000_000_000)),
                None
            ])
        );
    }

    #[test]
    fn a_capped_list_shows_only_the_dates_it_has() {
        let credits = json!([credit("one", "available", json!(1_795_000_000))]);
        assert_eq!(
            listed(5, credits),
            Some(vec![Some(Timestamp(1_795_000_000_000))])
        );
    }

    #[test]
    fn spent_resets_and_unreadable_dates_are_left_out() {
        let credits = json!([
            credit("spent", "redeemed", json!(1_790_000_000)),
            credit("spending", "redeeming", json!(1_790_000_000)),
            credit("odd", "unknown", json!(1_790_000_000)),
            credit("garbled", "available", json!("next week")),
            json!({ "id": "bare", "status": "available" }),
            credit("kept", "available", json!(1_795_000_000)),
        ]);
        assert_eq!(
            listed(2, credits),
            Some(vec![Some(Timestamp(1_795_000_000_000))])
        );
    }

    #[test]
    fn only_a_read_that_lists_the_resets_asks_for_them() {
        assert_eq!(params(true), json!({ "excludeResetCreditDetails": false }));
        assert_eq!(params(false), json!({ "excludeResetCreditDetails": true }));
    }

    #[test]
    fn a_missing_by_id_map_falls_back_to_the_main_limit() {
        let result = json!({
            "rateLimits": {
                "limitId": "codex",
                "primary": { "usedPercent": 99, "windowDurationMins": 300, "resetsAt": 1_792_907_222 },
                "secondary": null
            },
            "rateLimitsByLimitId": null
        });
        let usage = merge(None, &from_app_server(&result, Timestamp(1))).unwrap();
        assert_eq!(usage.windows, vec![window(None, 300, 99.0, 1_792_907_222)]);
    }

    #[test]
    fn a_window_without_a_length_is_skipped() {
        let rate_limits = json!({
            "primary": { "used_percent": 10.0, "window_minutes": null, "resets_at": null },
            "secondary": { "used_percent": 20.0, "window_minutes": 10080 }
        });
        let reading = from_rollout(&rate_limits, Timestamp(1)).unwrap();
        assert_eq!(reading.limits[0].id, OWN_LIMIT);
        let windows = reading.limits[0].windows.as_ref().unwrap();
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].window_minutes, 10_080);
        assert_eq!(windows[0].resets_at, None);
    }
}
