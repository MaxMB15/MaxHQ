// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a reader of the network asks the IP Helper API, which answers
//! from the system's own tables without starting `netstat` or `route`:
//! the TCP ports that listen with the process each belongs to, and the
//! gateway the default route goes through.

use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use windows_sys::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GetBestRoute2, GetExtendedTcpTable, GetIpNetEntry2, MIB_IPFORWARD_ROW2, MIB_IPNET_ROW2,
    MIB_TCP6ROW_OWNER_PID, MIB_TCP6TABLE_OWNER_PID, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
    TCP_TABLE_OWNER_PID_LISTENER,
};
use windows_sys::Win32::Networking::WinSock::{
    NlnsDelay, NlnsPermanent, NlnsProbe, NlnsReachable, NlnsStale, AF_INET, AF_INET6, SOCKADDR_INET,
};

/// One TCP socket that listens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Listener {
    /// The address it listens on: unspecified for every address.
    pub address: IpAddr,
    pub port: u16,
    /// The process it belongs to.
    pub pid: u32,
}

/// How many times a table is asked for when it grows between the call
/// that sizes it and the one that fills it.
const TRIES: usize = 4;

/// Every TCP socket that listens, IPv4 and IPv6, with the process each
/// belongs to.
#[allow(unsafe_code)]
pub fn listeners() -> io::Result<Vec<Listener>> {
    let mut found = Vec::new();
    let v4 = table(AF_INET)?;
    // SAFETY: the call filled the buffer with a table of IPv4 rows.
    let v4_rows = unsafe { rows::<MIB_TCPTABLE_OWNER_PID, MIB_TCPROW_OWNER_PID>(&v4) };
    found.extend(v4_rows.iter().map(|row| Listener {
        address: IpAddr::V4(Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes())),
        port: port(row.dwLocalPort),
        pid: row.dwOwningPid,
    }));
    let v6 = table(AF_INET6)?;
    // SAFETY: the call filled the buffer with a table of IPv6 rows.
    let v6_rows = unsafe { rows::<MIB_TCP6TABLE_OWNER_PID, MIB_TCP6ROW_OWNER_PID>(&v6) };
    found.extend(v6_rows.iter().map(|row| Listener {
        address: IpAddr::V6(Ipv6Addr::from(row.ucLocalAddr)),
        port: port(row.dwLocalPort),
        pid: row.dwOwningPid,
    }));
    Ok(found)
}

/// A port as the table holds it: in network order, in the low two bytes
/// of a 32-bit field.
fn port(field: u32) -> u16 {
    let bytes = field.to_ne_bytes();
    u16::from_be_bytes([bytes[0], bytes[1]])
}

/// The table of listening sockets of one family, in a buffer aligned for
/// its rows.
#[allow(unsafe_code)]
fn table(family: u16) -> io::Result<Vec<u64>> {
    let mut size = 0u32;
    for _ in 0..TRIES {
        let mut buffer = vec![0u64; usize::try_from(size).map_err(io::Error::other)?.div_ceil(8)];
        let mut capacity = u32::try_from(buffer.len() * 8).map_err(io::Error::other)?;
        // SAFETY: the buffer is `capacity` bytes, which the call fills at
        // most, and it sets `capacity` to the size it needs.
        let code = unsafe {
            GetExtendedTcpTable(
                buffer.as_mut_ptr().cast(),
                &mut capacity,
                0,
                u32::from(family),
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        match code {
            NO_ERROR => return Ok(buffer),
            // Room for a few more, as sockets open between the calls.
            ERROR_INSUFFICIENT_BUFFER => size = capacity.saturating_add(1024),
            code => {
                return Err(io::Error::from_raw_os_error(
                    i32::try_from(code).unwrap_or(i32::MAX),
                ));
            }
        }
    }
    Err(io::Error::other(
        "the table of listening sockets kept growing while it was read",
    ))
}

/// The rows of a table `GetExtendedTcpTable` wrote: a count, then that
/// many rows, as far as the buffer holds them.
///
/// # Safety
///
/// `buffer` holds a `Table` whose rows are `Row`s, with the count first.
#[allow(unsafe_code)]
unsafe fn rows<Table, Row>(buffer: &[u64]) -> &[Row] {
    // Both tables put their rows after a count, aligned for the row.
    let start = size_of::<u32>().next_multiple_of(align_of::<Row>());
    let bytes = buffer.len() * 8;
    if bytes < start || size_of::<Table>() > bytes {
        return &[];
    }
    // SAFETY: the count is the table's first field, at the start.
    let count = unsafe { *buffer.as_ptr().cast::<u32>() };
    let fits = (bytes - start) / size_of::<Row>();
    let count = usize::try_from(count).unwrap_or(usize::MAX).min(fits);
    // SAFETY: `count` rows follow the count, all inside the buffer, whose
    // u64s align them.
    unsafe {
        std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>().add(start).cast::<Row>(), count)
    }
}

/// The neighbor states in which the table's hardware address is one the
/// gateway answered with.
const KNOWN: [i32; 5] = [
    NlnsReachable,
    NlnsStale,
    NlnsDelay,
    NlnsProbe,
    NlnsPermanent,
];

/// The IPv4 gateway the system's best route to anywhere goes through, and
/// its hardware address when the neighbor table holds it. `None` when
/// there's no default route, or it leads to no gateway. Only the system's
/// tables are read: nothing is sent on the network.
#[allow(unsafe_code)]
pub fn gateway() -> Option<(Ipv4Addr, Option<Vec<u8>>)> {
    let mut anywhere = SOCKADDR_INET::default();
    anywhere.si_family = AF_INET;
    let mut route = MIB_IPFORWARD_ROW2::default();
    let mut source = SOCKADDR_INET::default();
    // SAFETY: no interface and no source let the system pick, the
    // destination is a whole IPv4 address, and the call writes one route
    // and one address.
    let code = unsafe {
        GetBestRoute2(
            std::ptr::null(),
            0,
            std::ptr::null(),
            &anywhere,
            0,
            &mut route,
            &mut source,
        )
    };
    if code != NO_ERROR {
        return None;
    }
    // SAFETY: every field of the union is plain data, and the family says
    // which one the call wrote.
    let (family, next_hop) = unsafe {
        (
            route.NextHop.si_family,
            route.NextHop.Ipv4.sin_addr.S_un.S_addr,
        )
    };
    if family != AF_INET {
        return None;
    }
    let gateway = Ipv4Addr::from(next_hop.to_ne_bytes());
    // An unspecified next hop is a link with nothing past it.
    if gateway.is_unspecified() {
        return None;
    }
    let mut neighbor = MIB_IPNET_ROW2 {
        Address: route.NextHop,
        InterfaceIndex: route.InterfaceIndex,
        ..MIB_IPNET_ROW2::default()
    };
    // SAFETY: the row names the address and interface to look up, and the
    // call fills in the rest.
    let found = unsafe { GetIpNetEntry2(&mut neighbor) } == NO_ERROR;
    let len = usize::try_from(neighbor.PhysicalAddressLength).unwrap_or(0);
    let mac = (found && KNOWN.contains(&neighbor.State))
        .then(|| neighbor.PhysicalAddress.get(..len).map(<[u8]>::to_vec))
        .flatten()
        .filter(|mac| mac.iter().any(|&byte| byte != 0));
    Some((gateway, mac))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ports_come_out_of_network_order() {
        // 5173 is 0x1435, stored as the bytes 14 35 and then two zeros.
        assert_eq!(port(u32::from_ne_bytes([0x14, 0x35, 0, 0])), 5173);
    }

    #[test]
    fn a_listener_this_process_opens_is_listed_with_its_id() {
        let v4 = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let v6 = std::net::TcpListener::bind("[::1]:0").ok();
        let all = listeners().unwrap();
        let me = std::process::id();
        let port = v4.local_addr().unwrap().port();
        assert!(
            all.iter().any(|listener| listener.port == port
                && listener.pid == me
                && listener.address == IpAddr::V4(Ipv4Addr::LOCALHOST)),
            "{all:?}"
        );
        if let Some(v6) = v6 {
            let port = v6.local_addr().unwrap().port();
            assert!(
                all.iter().any(|listener| listener.port == port
                    && listener.pid == me
                    && listener.address == IpAddr::V6(Ipv6Addr::LOCALHOST)),
                "{all:?}"
            );
        }
    }

    #[test]
    fn the_gateway_if_any_is_a_real_address() {
        // A runner may have no default route, so this only checks what
        // comes back.
        if let Some((gateway, mac)) = gateway() {
            assert!(!gateway.is_unspecified());
            assert!(mac.is_none_or(|mac| !mac.is_empty()));
        }
    }
}
