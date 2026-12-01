// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The default gateway on Windows, from the IP Helper API: the system's
//! best route to anywhere, and its neighbor table for the gateway's MAC.
//! Both are table reads that start no process and send nothing.

/// The default gateway's IP and MAC address, or none when there's no
/// default route through a gateway. A gateway the neighbor table doesn't
/// hold yet has no MAC.
#[cfg(windows)]
pub(super) async fn gateway() -> Option<(String, Option<String>)> {
    // The calls block, briefly, so they run off the async threads.
    let (gateway, mac) = tokio::task::spawn_blocking(maxhq_os::win::ip::gateway)
        .await
        .ok()??;
    Some((gateway.to_string(), mac.as_deref().and_then(mac_text)))
}

/// A MAC address the way the other systems print it: lower-case hex pairs
/// joined by colons. None for an empty or all-zero one, which the table
/// holds for a neighbor it hasn't heard from.
fn mac_text(bytes: &[u8]) -> Option<String> {
    if bytes.iter().all(|&byte| byte == 0) {
        return None;
    }
    let pairs: Vec<String> = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Some(pairs.join(":"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mac_prints_as_lower_case_pairs() {
        assert_eq!(
            mac_text(&[0xa4, 0x2b, 0xb0, 0x12, 0x34, 0x05]).as_deref(),
            Some("a4:2b:b0:12:34:05")
        );
    }

    #[test]
    fn an_empty_or_zero_mac_is_none() {
        assert_eq!(mac_text(&[]), None);
        assert_eq!(mac_text(&[0; 6]), None);
    }
}
