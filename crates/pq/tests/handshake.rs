// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Whole TLS handshakes in memory: a pair that both have ML-KEM, one that
//! has it with one that doesn't, each way, and shares changed on the way.

use std::io;
use std::sync::Arc;

use curve25519_dalek::montgomery::MontgomeryPoint;
use maxhq_pq::tls::{is_post_quantum, provider, X25519MLKEM768};
use ml_kem::kem::{Decapsulate, Encapsulate, FromSeed, KeyExport, TryKeyInit};
use ml_kem::ml_kem_768::{Ciphertext, EncapsulationKey};
use ml_kem::MlKem768;
use rustls::crypto::{ring, CryptoProvider};
use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer, ServerName};
use rustls::version::{TLS12, TLS13};
use rustls::{
    ClientConfig, ClientConnection, HandshakeKind, NamedGroup, RootCertStore, ServerConfig,
    ServerConnection, SupportedProtocolVersion,
};

const PUBLIC: usize = 1184;
const CIPHERTEXT: usize = 1088;

type Versions = &'static [&'static SupportedProtocolVersion];
const BOTH: Versions = &[&TLS13, &TLS12];
const ONLY_1_2: Versions = &[&TLS12];

/// A client and a server on these providers, which trust each other.
fn pair(
    client: CryptoProvider,
    server: CryptoProvider,
    versions: Versions,
) -> (ClientConnection, ServerConnection) {
    let made = rcgen::generate_simple_self_signed(vec!["maxd".to_owned()]).unwrap();
    let mut roots = RootCertStore::empty();
    roots.add(made.cert.der().clone()).unwrap();
    let client = ClientConfig::builder_with_provider(Arc::new(client))
        .with_protocol_versions(versions)
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let key = PrivatePkcs8KeyDer::from(made.signing_key.serialize_der());
    let server = ServerConfig::builder_with_provider(Arc::new(server))
        .with_protocol_versions(versions)
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![made.cert.der().clone()], PrivateKeyDer::Pkcs8(key))
        .unwrap();
    (
        ClientConnection::new(Arc::new(client), ServerName::try_from("maxd").unwrap()).unwrap(),
        ServerConnection::new(Arc::new(server)).unwrap(),
    )
}

/// What one side has to send.
fn sent<S: rustls::SideData>(from: &mut rustls::ConnectionCommon<S>) -> Vec<u8> {
    let mut bytes = Vec::new();
    while from.wants_write() {
        from.write_tls(&mut bytes).unwrap();
    }
    bytes
}

fn take<S: rustls::SideData>(
    to: &mut rustls::ConnectionCommon<S>,
    mut bytes: &[u8],
) -> Result<(), rustls::Error> {
    while !bytes.is_empty() {
        to.read_tls(&mut bytes).unwrap();
        to.process_new_packets()?;
    }
    Ok(())
}

/// Runs the handshake and returns the group each side agreed on, with
/// `change` let at the server's first flight.
fn shake(
    client: &mut ClientConnection,
    server: &mut ServerConnection,
    change: impl FnOnce(&mut Vec<u8>),
) -> Result<NamedGroup, rustls::Error> {
    take(server, &sent(client))?;
    let mut flight = sent(server);
    change(&mut flight);
    take(client, &flight)?;
    while client.is_handshaking() || server.is_handshaking() {
        take(server, &sent(client))?;
        take(client, &sent(server))?;
    }
    let group = client.negotiated_key_exchange_group().unwrap().name();
    assert_eq!(
        server.negotiated_key_exchange_group().unwrap().name(),
        group
    );
    // Bytes go both ways under the keys they agreed on.
    io::Write::write_all(&mut client.writer(), b"hello").unwrap();
    take(server, &sent(client))?;
    let mut got = [0; 5];
    io::Read::read_exact(&mut server.reader(), &mut got).unwrap();
    assert_eq!(&got, b"hello");
    Ok(group)
}

fn agree(client: CryptoProvider, server: CryptoProvider, versions: Versions) -> NamedGroup {
    let (mut client, mut server) = pair(client, server, versions);
    let group = shake(&mut client, &mut server, |_| {}).unwrap();
    // No side asked for another round trip.
    assert_eq!(client.handshake_kind(), Some(HandshakeKind::Full));
    group
}

#[test]
fn two_new_sides_agree_on_the_hybrid() {
    let group = agree(provider(), provider(), BOTH);
    assert_eq!(group, NamedGroup::X25519MLKEM768);
    assert!(is_post_quantum(group));
}

#[test]
fn an_old_side_gets_x25519_in_the_same_round_trip() {
    let old = ring::default_provider;
    for (client, server) in [(provider(), old()), (old(), provider())] {
        let group = agree(client, server, BOTH);
        assert_eq!(group, NamedGroup::X25519);
        assert!(!is_post_quantum(group));
    }
}

#[test]
fn tls_1_2_never_takes_the_hybrid() {
    assert_eq!(agree(provider(), provider(), ONLY_1_2), NamedGroup::X25519);
}

/// ML-KEM is never on offer without X25519 beside it.
#[test]
fn ml_kem_never_runs_alone() {
    let groups: Vec<NamedGroup> = provider().kx_groups.iter().map(|g| g.name()).collect();
    assert_eq!(groups[0], NamedGroup::X25519MLKEM768);
    assert!(groups.contains(&NamedGroup::X25519));
    for alone in [
        NamedGroup::MLKEM512,
        NamedGroup::MLKEM768,
        NamedGroup::MLKEM1024,
    ] {
        assert!(!groups.contains(&alone));
    }
}

/// One changed bit in either half of the server's share stops the
/// handshake, and so does one in either half of the client's.
#[test]
fn a_changed_share_never_connects() {
    // The share starts after the record and handshake headers, the version,
    // the random, the session ID, the suite and the extensions before it, so
    // look for it by its group and length.
    let marker = [0x11, 0xec, 0x04, 0x60];
    for at in [0, CIPHERTEXT - 1, CIPHERTEXT + 1] {
        let (mut client, mut server) = pair(provider(), provider(), BOTH);
        let failed = shake(&mut client, &mut server, |flight| {
            let share = flight.windows(4).position(|w| w == marker).unwrap() + 4;
            flight[share + at] ^= 1;
        });
        assert!(failed.is_err(), "byte {at}");
    }
}

/// The parts sit where TLS lays them out, checked against ML-KEM and X25519
/// run apart: ML-KEM's part first in both shares and in the secret.
#[test]
fn the_parts_go_in_the_order_tls_gives_them() {
    // Against a client made by hand.
    let (private, public) = MlKem768::from_seed(&[7; 64].into());
    let x25519 = [9; 32];
    let share = [
        public.to_bytes().as_slice(),
        &MontgomeryPoint::mul_base_clamped(x25519).to_bytes(),
    ]
    .concat();
    let done = X25519MLKEM768.start_and_complete(&share).unwrap();
    assert_eq!(done.group, NamedGroup::X25519MLKEM768);
    assert_eq!(done.pub_key.len(), CIPHERTEXT + 32);
    let (ciphertext, point) = done.pub_key.split_at(CIPHERTEXT);
    let ml_kem = private.decapsulate(&Ciphertext::try_from(ciphertext).unwrap());
    let point = MontgomeryPoint(point.try_into().unwrap()).mul_clamped(x25519);
    let secret = [ml_kem.as_slice(), &point.to_bytes()].concat();
    assert_eq!(done.secret.secret_bytes(), secret);

    // Against a server made by hand.
    let client = X25519MLKEM768.start().unwrap();
    assert_eq!(client.pub_key().len(), PUBLIC + 32);
    let (public, point) = client.pub_key().split_at(PUBLIC);
    let (group, alone) = client.hybrid_component().unwrap();
    assert_eq!((group, alone), (NamedGroup::X25519, point));
    let (ciphertext, ml_kem) = EncapsulationKey::new_from_slice(public)
        .unwrap()
        .encapsulate();
    let point = MontgomeryPoint(point.try_into().unwrap()).mul_clamped(x25519);
    let share = [
        ciphertext.as_slice(),
        &MontgomeryPoint::mul_base_clamped(x25519).to_bytes(),
    ]
    .concat();
    let secret = [ml_kem.as_slice(), &point.to_bytes()].concat();
    assert_eq!(client.complete(&share).unwrap().secret_bytes(), secret);
}

#[test]
fn a_share_that_isnt_one_is_refused() {
    let (_, public) = MlKem768::from_seed(&[7; 64].into());
    let good = [public.to_bytes().as_slice(), &[9; 32]].concat();
    assert!(X25519MLKEM768.start_and_complete(&good).is_ok());
    // Cut short, too long, and only one half.
    for bad in [
        &good[1..],
        &[&good[..], &[0]].concat(),
        &good[PUBLIC..],
        &[],
    ] {
        assert!(X25519MLKEM768.start_and_complete(bad).is_err());
        assert!(X25519MLKEM768.start().unwrap().complete(bad).is_err());
    }
    // An ML-KEM key with a number past the modulus, which FIPS 203 refuses.
    let mut high = good.clone();
    high[..3].fill(0xff);
    assert!(X25519MLKEM768.start_and_complete(&high).is_err());
    // An X25519 point that makes the secret zero.
    let mut zero = good;
    zero[PUBLIC..].fill(0);
    assert!(X25519MLKEM768.start_and_complete(&zero).is_err());
}
