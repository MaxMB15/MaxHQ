// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! This device's network addresses: `getifaddrs` on Unix, and
//! `GetAdaptersAddresses` on Windows. And taking a listener's connections
//! at a pace when the system has none to give.

use std::future::Future;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use tokio::net::{TcpListener, TcpStream};

#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as imp;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as imp;

/// Every address of every interface, loopback and link-local ones too, as
/// the system lists them. An address on two interfaces is there twice.
pub fn addresses() -> io::Result<Vec<IpAddr>> {
    imp::addresses()
}

/// How long [`accept`] waits after a try that failed.
const ACCEPT_PAUSE: Duration = Duration::from_millis(100);

/// The next connection `listener` takes, however many tries fail first.
///
/// A try mostly fails because this process is out of file handles, and then
/// each one fails at once until a handle frees up. A loop that went straight
/// on would use a whole core just when the device can least spare it, so
/// each failure is followed by a pause.
pub async fn accept(listener: &TcpListener) -> (TcpStream, SocketAddr) {
    paced(|| listener.accept()).await
}

/// What `take` gives once it works, with a pause after each failure. The
/// first failure is logged, and the ones that follow it say nothing new.
async fn paced<T, Fut>(mut take: impl FnMut() -> Fut) -> T
where
    Fut: Future<Output = io::Result<T>>,
{
    let mut said = false;
    loop {
        match take().await {
            Ok(taken) => return taken,
            Err(err) => {
                if !said {
                    tracing::warn!(%err, "couldn't accept a connection, trying again");
                    said = true;
                }
                tokio::time::sleep(ACCEPT_PAUSE).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;

    #[test]
    fn this_device_lists_its_loopback_address() {
        assert!(addresses().unwrap().iter().any(IpAddr::is_loopback));
    }

    #[tokio::test]
    async fn a_listener_that_keeps_failing_is_tried_at_a_pace() {
        let mut tries = 0;
        let started = Instant::now();
        let taken = paced(|| {
            tries += 1;
            std::future::ready(if tries < 4 {
                Err(io::Error::other("too many open files"))
            } else {
                Ok(tries)
            })
        });
        assert_eq!(taken.await, 4);
        assert!(started.elapsed() >= 3 * ACCEPT_PAUSE);
    }

    #[tokio::test]
    async fn a_connection_is_taken_with_its_address() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let from = TcpStream::connect(listener.local_addr().unwrap());
        let ((_, peer), from) = tokio::join!(accept(&listener), from);
        assert_eq!(peer, from.unwrap().local_addr().unwrap());
    }
}
