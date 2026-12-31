// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `X25519MLKEM768` for rustls on ring, which has no ML-KEM of its own. The
//! X25519 half is ring's, the ML-KEM half is the `ml-kem` crate russh uses,
//! and the shares and the secret are joined as RFC 10024 lays them out:
//! ML-KEM's part first, then X25519's.
//!
//! A client also offers the X25519 half alone, at no extra cost, so a peer
//! without ML-KEM answers in the same round trip.

use ml_kem::kem::{Decapsulate, Encapsulate, Kem, KeyExport, TryKeyInit};
use ml_kem::ml_kem_768::{Ciphertext, DecapsulationKey, EncapsulationKey};
use ml_kem::MlKem768;
use rustls::crypto::ring::kx_group::X25519;
use rustls::crypto::{
    ActiveKeyExchange, CompletedKeyExchange, CryptoProvider, SharedSecret, SupportedKxGroup,
};
use rustls::ffdhe_groups::FfdheGroup;
use rustls::{Error, NamedGroup, PeerMisbehaved, ProtocolVersion};

/// The length of ML-KEM-768's public key, which the client sends.
const PUBLIC_LEN: usize = 1184;
/// The length of ML-KEM-768's ciphertext, which the server answers with.
const CIPHERTEXT_LEN: usize = 1088;
/// The length of an X25519 public key.
const X25519_LEN: usize = 32;

/// The hybrid key exchange, for a list of groups.
pub static X25519MLKEM768: &dyn SupportedKxGroup = &Hybrid;

/// The TLS crypto every connection uses: ring's, with [`X25519MLKEM768`]
/// tried first and ring's own groups for a peer that lacks it.
pub fn provider() -> CryptoProvider {
    let mut provider = rustls::crypto::ring::default_provider();
    provider.kx_groups.insert(0, X25519MLKEM768);
    provider
}

/// Makes [`provider`] the process's own, for reqwest, which is built
/// without one. The first one installed stays, so the apps call this before
/// anything else can bring its own.
pub fn install() {
    if CryptoProvider::get_default().is_none() {
        // Another thread may have just done the same.
        let _ = provider().install_default();
    }
    debug_assert!(is_default(), "another TLS provider was installed first");
}

/// Whether the process's own TLS crypto tries [`X25519MLKEM768`] first.
fn is_default() -> bool {
    CryptoProvider::get_default()
        .and_then(|provider| provider.kx_groups.first())
        .is_some_and(|group| is_post_quantum(group.name()))
}

/// Whether the keys of a connection that agreed on `group` hold against a
/// quantum computer.
pub fn is_post_quantum(group: NamedGroup) -> bool {
    group == NamedGroup::X25519MLKEM768
}

const BAD_SHARE: Error = Error::PeerMisbehaved(PeerMisbehaved::InvalidKeyShare);

/// Joins ML-KEM's part and X25519's, in that order.
fn join(ml_kem: &[u8], x25519: &[u8]) -> Vec<u8> {
    [ml_kem, x25519].concat()
}

/// Splits a peer's share into ML-KEM's part, `len` long, and X25519's.
fn split(share: &[u8], len: usize) -> Result<(&[u8], &[u8]), Error> {
    if share.len() != len + X25519_LEN {
        return Err(BAD_SHARE);
    }
    Ok(share.split_at(len))
}

#[derive(Debug)]
struct Hybrid;

impl SupportedKxGroup for Hybrid {
    /// The client's side: a fresh key of each kind.
    fn start(&self) -> Result<Box<dyn ActiveKeyExchange>, Error> {
        let x25519 = X25519.start()?;
        let (private, public) = MlKem768::generate_keypair();
        Ok(Box::new(Active {
            share: join(&public.to_bytes(), x25519.pub_key()),
            private,
            x25519,
        }))
    }

    /// The server's side: a secret sealed to the client's ML-KEM key, and an
    /// X25519 exchange. Reading the key checks it as FIPS 203 asks.
    fn start_and_complete(&self, client: &[u8]) -> Result<CompletedKeyExchange, Error> {
        let (public, x25519) = split(client, PUBLIC_LEN)?;
        let public = EncapsulationKey::new_from_slice(public).map_err(|_| BAD_SHARE)?;
        let x25519 = X25519.start_and_complete(x25519)?;
        let (ciphertext, secret) = public.encapsulate();
        Ok(CompletedKeyExchange {
            group: self.name(),
            pub_key: join(&ciphertext, &x25519.pub_key),
            secret: SharedSecret::from(join(&secret, x25519.secret.secret_bytes())),
        })
    }

    fn ffdhe_group(&self) -> Option<FfdheGroup<'static>> {
        None
    }

    fn name(&self) -> NamedGroup {
        NamedGroup::X25519MLKEM768
    }

    fn usable_for_version(&self, version: ProtocolVersion) -> bool {
        version == ProtocolVersion::TLSv1_3
    }
}

/// A client's exchange that waits for the server's share.
struct Active {
    private: DecapsulationKey,
    x25519: Box<dyn ActiveKeyExchange>,
    share: Vec<u8>,
}

impl ActiveKeyExchange for Active {
    /// A changed ciphertext gives another secret rather than an error, as
    /// ML-KEM means it to, so the handshake fails at the next message.
    fn complete(self: Box<Self>, server: &[u8]) -> Result<SharedSecret, Error> {
        let (ciphertext, x25519) = split(server, CIPHERTEXT_LEN)?;
        let ciphertext = Ciphertext::try_from(ciphertext).map_err(|_| BAD_SHARE)?;
        let x25519 = self.x25519.complete(x25519)?;
        let secret = self.private.decapsulate(&ciphertext);
        Ok(SharedSecret::from(join(&secret, x25519.secret_bytes())))
    }

    fn hybrid_component(&self) -> Option<(NamedGroup, &[u8])> {
        Some((self.x25519.group(), self.x25519.pub_key()))
    }

    fn complete_hybrid_component(self: Box<Self>, server: &[u8]) -> Result<SharedSecret, Error> {
        self.x25519.complete(server)
    }

    fn pub_key(&self) -> &[u8] {
        &self.share
    }

    fn ffdhe_group(&self) -> Option<FfdheGroup<'static>> {
        None
    }

    fn group(&self) -> NamedGroup {
        NamedGroup::X25519MLKEM768
    }
}
