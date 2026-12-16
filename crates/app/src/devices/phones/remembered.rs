// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The addresses a phone's book keeps for a device after the device stops
//! listing them. A phone hears of a new book only over a connection, so an
//! address the book drops while the phone is away, such as the tailnet one
//! while Tailscale is off on the Mac, can leave it no way in. So the Mac
//! keeps each address a device's network access listed, under the pin of
//! its certificate, with when it last saw it there. Each book gets the
//! addresses the device lists now, in its order, and after them the ones
//! it listed lately, the latest first. A dead address costs the phone a
//! moment of stagger, a missing one its way in. How long and how many is
//! the device's own setting, 30 days and 8 unless you pick otherwise.

use std::collections::BTreeMap;

use maxhq_protocol::ids::DeviceId;
use maxhq_protocol::netaccess::{PhoneNetwork, RememberedAddresses};
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Serialize};

/// What the Mac saw of each device's network access, by device.
pub(super) type Sightings = BTreeMap<DeviceId, Seen>;

/// The addresses one device's network access listed under one pin.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Seen {
    /// The pin of the certificate they go with. Another pin is another
    /// install of the device, so its addresses start over.
    pin: String,
    /// The addresses the device listed at the last look, in its order.
    listed: Vec<String>,
    /// The addresses it listed before but not at the last look, each with
    /// when the Mac saw it stop.
    gone: BTreeMap<String, Timestamp>,
}

/// `now`, the network part `device` publishes now, followed by the
/// addresses it listed lately, as of `at` and as long and as many as
/// `keep` says, and notes in `seen` what it lists now and what it stopped
/// listing. The first time the Mac sees the device under this pin, the
/// hosts in `was`, the part a book has for it, count as just gone when
/// they're under the same pin, so a book from before the Mac kept this
/// loses none. None when there's no address at all.
pub(super) fn with_remembered(
    seen: &mut Sightings,
    device: DeviceId,
    now: PhoneNetwork,
    was: Option<&PhoneNetwork>,
    at: Timestamp,
    keep: RememberedAddresses,
) -> Option<PhoneNetwork> {
    let fresh = seen.get(&device).is_none_or(|have| have.pin != now.pin);
    let record = seen.entry(device).or_default();
    if fresh {
        *record = Seen {
            pin: now.pin.clone(),
            ..Seen::default()
        };
        if let Some(was) = was.filter(|was| was.pin == now.pin) {
            record.listed.clone_from(&was.hosts);
        }
    }
    for host in &record.listed {
        if !now.hosts.contains(host) {
            record.gone.insert(host.clone(), at);
        }
    }
    for host in &now.hosts {
        record.gone.remove(host);
    }
    // Off keeps none, so the books drop what they had at once.
    let keep_for = keep.keep_for();
    let mut gone: Vec<(String, Timestamp)> = std::mem::take(&mut record.gone)
        .into_iter()
        .filter(|&(_, seen_at)| keep_for.is_some_and(|keep_for| seen_at.after(keep_for) > at))
        .collect();
    // The latest first, and the address breaks a tie so books don't churn.
    gone.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    gone.truncate(keep.most());
    record.gone = gone.iter().cloned().collect();
    record.listed.clone_from(&now.hosts);
    let mut hosts = now.hosts.clone();
    hosts.extend(gone.into_iter().map(|(host, _)| host));
    (!hosts.is_empty()).then(|| PhoneNetwork { hosts, ..now })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    /// How long a book keeps an address by default.
    const REMEMBER_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);

    /// How many a book keeps by default.
    const REMEMBERED: usize = 8;

    /// When the tests start.
    const START: Timestamp = Timestamp(1_000_000);

    fn network(hosts: &[&str], pin: &str) -> PhoneNetwork {
        PhoneNetwork {
            hosts: hosts.iter().map(|&host| host.to_owned()).collect(),
            port: 7466,
            pin: pin.to_owned(),
            code: None,
        }
    }

    /// The hosts a book gets for the Mac at `at`, when it lists `hosts`
    /// under `pin` and the book had `was`, with the default setting.
    fn look(
        seen: &mut Sightings,
        listed: (&[&str], &str),
        was: Option<&PhoneNetwork>,
        at: Timestamp,
    ) -> Vec<String> {
        look_with(seen, listed, was, at, RememberedAddresses::default())
    }

    /// [`look`] with the device's setting at `keep`.
    fn look_with(
        seen: &mut Sightings,
        (hosts, pin): (&[&str], &str),
        was: Option<&PhoneNetwork>,
        at: Timestamp,
        keep: RememberedAddresses,
    ) -> Vec<String> {
        let mac = DeviceId::derive("mac");
        with_remembered(seen, mac, network(hosts, pin), was, at, keep)
            .map(|network| network.hosts)
            .unwrap_or_default()
    }

    const BOTH: (&[&str], &str) = (&["100.101.1.5", "192.168.1.20"], "pin");
    const LAN: (&[&str], &str) = (&["192.168.1.20"], "pin");

    #[test]
    fn an_address_the_device_stops_listing_stays_after_the_current_ones() {
        let mut seen = Sightings::new();
        assert_eq!(
            look(&mut seen, BOTH, None, START),
            ["100.101.1.5", "192.168.1.20"]
        );
        // Tailscale goes off on the Mac: the tailnet address stays, after.
        let off = START.after(DAY);
        let kept = ["192.168.1.20", "100.101.1.5"];
        assert_eq!(look(&mut seen, LAN, None, off), kept);
        // A look that changes nothing keeps it as it was.
        assert_eq!(look(&mut seen, LAN, None, off.after(DAY)), kept);
        // Back on, it's a current one again, in the device's order.
        let on = off.after(2 * DAY);
        assert_eq!(
            look(&mut seen, BOTH, None, on),
            ["100.101.1.5", "192.168.1.20"]
        );
        // Off for longer than the Mac remembers, and it's gone.
        let off = on.after(DAY);
        assert_eq!(look(&mut seen, LAN, None, off), kept);
        let past = off.after(REMEMBER_FOR);
        assert_eq!(look(&mut seen, LAN, None, past), ["192.168.1.20"]);
    }

    #[test]
    fn the_latest_seen_come_first_and_only_so_many_stay() {
        let mut seen = Sightings::new();
        let mut at = START;
        let count = REMEMBERED + 2;
        for n in 0..count {
            let host = format!("10.0.0.{n}");
            look(&mut seen, (&[host.as_str()], "pin"), None, at);
            at = at.after(DAY / 24);
        }
        let expected: Vec<String> = (0..count)
            .rev()
            .take(REMEMBERED)
            .map(|n| format!("10.0.0.{n}"))
            .collect();
        assert_eq!(look(&mut seen, (&[], "pin"), None, at), expected);
        assert_eq!(seen[&DeviceId::derive("mac")].gone.len(), REMEMBERED);
    }

    #[test]
    fn another_pin_starts_over() {
        let mut seen = Sightings::new();
        look(&mut seen, BOTH, None, START);
        let old = network(BOTH.0, "pin");
        let new = (LAN.0, "new");
        assert_eq!(
            look(&mut seen, new, Some(&old), START.after(DAY)),
            ["192.168.1.20"]
        );
    }

    #[test]
    fn a_book_from_before_keeps_its_addresses_once() {
        let mut seen = Sightings::new();
        let book = network(BOTH.0, "pin");
        assert_eq!(
            look(&mut seen, LAN, Some(&book), START),
            ["192.168.1.20", "100.101.1.5"]
        );
        // Once it lapses, a book that still has it doesn't bring it back.
        let past = START.after(REMEMBER_FOR);
        assert_eq!(look(&mut seen, LAN, Some(&book), past), ["192.168.1.20"]);
        // A book under another pin gives nothing.
        let mut seen = Sightings::new();
        let other = network(BOTH.0, "other");
        assert_eq!(look(&mut seen, LAN, Some(&other), START), ["192.168.1.20"]);
    }

    #[test]
    fn no_address_at_all_is_none() {
        let mut seen = Sightings::new();
        let mac = DeviceId::derive("mac");
        let empty = network(&[], "pin");
        let keep = RememberedAddresses::default();
        assert_eq!(
            with_remembered(&mut seen, mac, empty, None, START, keep),
            None
        );
    }

    #[test]
    fn the_devices_setting_says_how_long_and_how_many() {
        let week = RememberedAddresses { days: 7, count: 8 };
        let mut seen = Sightings::new();
        look_with(&mut seen, BOTH, None, START, week);
        let off = START.after(DAY);
        let kept = ["192.168.1.20", "100.101.1.5"];
        assert_eq!(look_with(&mut seen, LAN, None, off, week), kept);
        // A week on, a week's setting has let it go.
        let past = off.after(7 * DAY);
        assert_eq!(
            look_with(&mut seen, LAN, None, past, week),
            ["192.168.1.20"]
        );

        // Off keeps none, and drops one kept before at once.
        let mut seen = Sightings::new();
        look(&mut seen, BOTH, None, START);
        assert_eq!(look(&mut seen, LAN, None, off), kept);
        let none = RememberedAddresses { days: 0, count: 8 };
        assert_eq!(
            look_with(&mut seen, LAN, None, off.after(DAY), none),
            ["192.168.1.20"]
        );

        // A count of two keeps the latest two.
        let two = RememberedAddresses { days: 30, count: 2 };
        let mut seen = Sightings::new();
        let mut at = START;
        for n in 0..4 {
            let host = format!("10.0.0.{n}");
            look_with(&mut seen, (&[host.as_str()], "pin"), None, at, two);
            at = at.after(DAY / 24);
        }
        assert_eq!(
            look_with(&mut seen, (&[], "pin"), None, at, two),
            ["10.0.0.3", "10.0.0.2"]
        );
    }
}
