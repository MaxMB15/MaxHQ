// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::sync::{Mutex as Lock, OnceLock};

use rcgen::{generate_simple_self_signed, CertifiedKey};
use tokio::net::TcpListener;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};
use tokio_rustls::rustls::pki_types::PrivatePkcs8KeyDer;
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::TlsAcceptor;

use super::*;
use crate::tests::block_on;

const HOUR: u64 = 60 * 60 * 1000;

/// A counter of the test's own, with a real certificate for `localhost`.
fn certificate() -> &'static CertifiedKey<rcgen::KeyPair> {
    static CERTIFICATE: OnceLock<CertifiedKey<rcgen::KeyPair>> = OnceLock::new();
    CERTIFICATE.get_or_init(|| generate_simple_self_signed(["localhost".to_owned()]).unwrap())
}

fn own_root() -> RootCertStore {
    let mut roots = RootCertStore::empty();
    roots.add(certificate().cert.der().clone()).unwrap();
    roots
}

/// What reached the test's counter: a connection, then the request on it.
#[derive(Debug, PartialEq, Eq)]
enum Heard {
    Connected,
    Request(String),
}

/// Starts a counter that answers with `answer`, or never does without one.
async fn listen(answer: Option<&'static str>) -> (String, UnboundedReceiver<Heard>) {
    let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
    let key = PrivatePkcs8KeyDer::from(certificate().signing_key.serialize_der());
    let config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![certificate().cert.der().clone()], key.into())
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!(
        "https://localhost:{}/count",
        listener.local_addr().unwrap().port()
    );
    let (tell, heard) = unbounded_channel();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let _ = tell.send(Heard::Connected);
            let Some(answer) = answer else {
                // Holds the line and says nothing.
                std::mem::forget(tcp);
                continue;
            };
            let Ok(mut tls) = acceptor.accept(tcp).await else {
                continue;
            };
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            while !request.ends_with(b"}") {
                match tls.read(&mut buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => request.extend_from_slice(&buffer[..n]),
                }
            }
            let _ = tell.send(Heard::Request(String::from_utf8(request).unwrap()));
            let _ = tls.write_all(answer.as_bytes()).await;
            let _ = tls.shutdown().await;
        }
    });
    (address, heard)
}

const TAKEN: Option<&str> = Some("HTTP/1.1 204 No Content\r\n\r\n");
const BROKEN: Option<&str> = Some("HTTP/1.1 500 Internal Server Error\r\n\r\n");

fn no_variables(_: &str) -> Option<String> {
    None
}

fn counter(address: &str) -> Counter {
    Counter::new(Some(address), no_variables, own_root)
}

fn registry() -> Lock<Registry> {
    Lock::new(Registry::in_memory().unwrap())
}

fn allow(counter: &Counter, registry: &Lock<Registry>, allowed: bool) {
    counter.allow(&registry.lock().unwrap(), allowed).unwrap();
}

async fn count(counter: &Counter, registry: &Lock<Registry>, now: Timestamp) {
    counter.count(|| registry.lock().unwrap(), now).await;
}

fn state(counter: &Counter, registry: &Lock<Registry>, now: Timestamp) -> Counting {
    counter.state(&registry.lock().unwrap(), now).unwrap()
}

fn at(text: &str) -> Timestamp {
    let at: jiff::Timestamp = text.parse().unwrap();
    Timestamp(at.as_millisecond().try_into().unwrap())
}

fn use_of(week: bool, month: bool) -> String {
    let version = env!("CARGO_PKG_VERSION");
    format!(r#"{{"system":"{SYSTEM}","version":"{version}","week":{week},"month":{month}}}"#)
}

#[test]
fn nothing_leaves_without_a_yes() {
    block_on(async {
        let (address, mut heard) = listen(TAKEN).await;
        let now = at("2027-01-04T09:00:00Z");
        // Never asked, then a no: not even a connection.
        let (counter, registry) = (counter(&address), registry());
        assert_eq!(state(&counter, &registry, now).allowed, None);
        count(&counter, &registry, now).await;
        allow(&counter, &registry, false);
        count(&counter, &registry, now).await;
        assert_eq!(heard.try_recv().ok(), None);
        // A yes sends nothing by itself.
        allow(&counter, &registry, true);
        assert_eq!(heard.try_recv().ok(), None);
        // The same counter does hear the count after it, so it was listening.
        count(&counter, &registry, now).await;
        assert_eq!(heard.recv().await, Some(Heard::Connected));
    });
}

#[test]
fn a_yes_sends_this_and_nothing_else_once_a_day() {
    block_on(async {
        let (address, mut heard) = listen(TAKEN).await;
        let (counter, registry) = (counter(&address), registry());
        let now = at("2027-01-06T09:00:00Z");
        allow(&counter, &registry, true);
        assert_eq!(
            state(&counter, &registry, now).message,
            use_of(true, true),
            "the message is shown before it's sent"
        );
        count(&counter, &registry, now).await;
        count(&counter, &registry, Timestamp(now.0 + 5 * HOUR)).await;

        let message = use_of(true, true);
        let request = format!(
            "POST /count HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{message}",
            message.len()
        );
        assert_eq!(heard.recv().await, Some(Heard::Connected));
        assert_eq!(heard.recv().await, Some(Heard::Request(request)));
        assert_eq!(heard.try_recv().ok(), None);
        let last = Some(Counted { at: now, message });
        assert_eq!(state(&counter, &registry, now).last, last);
    });
}

#[test]
fn a_counter_that_fails_isnt_asked_again_that_day() {
    block_on(async {
        let (address, mut heard) = listen(BROKEN).await;
        let (first, registry) = (counter(&address), registry());
        let now = at("2027-01-06T09:00:00Z");
        allow(&first, &registry, true);
        count(&first, &registry, now).await;
        // Also not once the app starts again.
        count(&counter(&address), &registry, now).await;
        assert_eq!(heard.recv().await, Some(Heard::Connected));
        assert!(matches!(heard.recv().await, Some(Heard::Request(_))));
        assert_eq!(heard.try_recv().ok(), None);
    });
}

#[test]
fn a_counter_out_of_reach_leaves_the_day_open_and_is_left_alone_a_while() {
    block_on(async {
        let (address, mut heard) = listen(TAKEN).await;
        // It trusts nobody, so the message never leaves.
        let wary = Counter::new(Some(&address), no_variables, RootCertStore::empty);
        let registry = registry();
        let now = at("2027-01-06T09:00:00Z");
        allow(&wary, &registry, true);
        count(&wary, &registry, now).await;
        count(&wary, &registry, now).await;
        assert_eq!(heard.recv().await, Some(Heard::Connected));
        assert_eq!(heard.try_recv().ok(), None);
        assert_eq!(state(&wary, &registry, now).last, None);
    });
}

#[test]
fn a_no_stops_a_message_on_its_way() {
    block_on(async {
        let (address, mut heard) = listen(None).await;
        let (counter, registry) = (counter(&address), registry());
        let now = at("2027-01-06T09:00:00Z");
        allow(&counter, &registry, true);
        tokio::time::timeout(TIMEOUT / 2, async {
            tokio::join!(count(&counter, &registry, now), async {
                assert_eq!(heard.recv().await, Some(Heard::Connected));
                allow(&counter, &registry, false);
            })
        })
        .await
        .expect("the no ends the count at once");
        assert_eq!(state(&counter, &registry, now).last, None);
    });
}

#[test]
fn a_variable_turns_it_off_whatever_you_answered() {
    block_on(async {
        let (address, mut heard) = listen(TAKEN).await;
        let now = at("2027-01-06T09:00:00Z");
        for name in OFF_VARIABLES {
            let set = move |asked: &str| (asked == name).then(|| "1".to_owned());
            let (counter, registry) = (Counter::new(Some(&address), set, own_root), registry());
            allow(&counter, &registry, true);
            count(&counter, &registry, now).await;
            let off = Some(NoCounting::Variable { name: name.into() });
            assert_eq!(state(&counter, &registry, now).off, off);
        }
        assert_eq!(heard.try_recv().ok(), None);
    });
    for (value, off) in [
        ("1", true),
        ("true", true),
        ("yes", true),
        ("", false),
        ("0", false),
        ("false", false),
    ] {
        assert_eq!(turns_off(value), off, "{value:?}");
    }
}

#[test]
fn a_build_without_an_address_never_counts() {
    assert_eq!(COUNTER, None, "a development build has none");
    for address in [
        None,
        Some(""),
        Some("counter"),
        Some("http://counter.test/count"),
    ] {
        let counter = Counter::new(address, no_variables, own_root);
        let now = at("2027-01-06T09:00:00Z");
        let off = state(&counter, &registry(), now).off;
        assert_eq!(off, Some(NoCounting::Build), "{address:?}");
    }
    assert_eq!(
        Address::read("https://counter.test/count"),
        Some(Address {
            host: "counter.test".into(),
            port: 443,
            path: "/count".into()
        })
    );
}

#[test]
fn weeks_start_on_monday_and_days_are_in_utc() {
    let after = |last: &str, now: &str| {
        let last = Counted {
            at: at(last),
            message: String::new(),
        };
        message(Some(&last), at(now))
    };
    let thursday = "2027-01-07T12:00:00Z";
    assert_eq!(
        after(thursday, "2027-01-08T12:00:00Z"),
        use_of(false, false)
    );
    assert_eq!(
        after("2027-01-10T23:59:00Z", "2027-01-11T00:00:00Z"),
        use_of(true, false)
    );
    // This week runs from one year into the next.
    assert_eq!(
        after("2026-12-31T12:00:00Z", "2027-01-01T12:00:00Z"),
        use_of(false, true)
    );
    // The same week and month of another year are others.
    assert_eq!(
        after("2026-01-12T12:00:00Z", "2027-01-20T12:00:00Z"),
        use_of(true, true)
    );
    // A clock that was ahead for a while doesn't stop the counting.
    assert_eq!(after("2036-05-01T12:00:00Z", thursday), use_of(true, true));
}

#[test]
fn the_built_in_authorities_load() {
    assert!(mozilla_roots().len() > 100);
}
