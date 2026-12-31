// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The host key check, against your `known_hosts` the way your config
//! asks. A host certificate passes when a `@cert-authority` line for the
//! host trusts the authority that signed it and the certificate names the
//! host, as ssh checks it. RSA host keys and RSA authorities can't be
//! checked: russh verifies an RSA signature only with the `rsa` crate,
//! which this build leaves out (see [`super::rsa`]).

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use russh::client;
use russh::keys::known_hosts::{known_host_keys_path, learn_known_hosts_path};
use russh::keys::ssh_key::certificate::CertType;
use russh::keys::ssh_key::known_hosts::{Entry, HostPatterns, Marker};
use russh::keys::ssh_key::public::KeyData;
use russh::keys::{Algorithm, Certificate, HashAlg, PublicKey, PublicKeyOrCertificate};
use russh::{AlgorithmKind, Names, Preferred};
use tracing::debug;

use super::{Plan, Policy};
use crate::transport::channel::Agreed;
use crate::transport::DialError;

/// What a login knows of the host's keys before it connects.
#[derive(Debug, Default)]
pub(super) struct HostKeys {
    /// The keys `known_hosts` keeps for the host.
    pub known: Vec<PublicKey>,
    /// The keys marked `@revoked` for any host.
    pub revoked: Vec<PublicKey>,
    /// The authorities `@cert-authority` lines trust for the host.
    pub authorities: Vec<PublicKey>,
}

impl HostKeys {
    /// The keys `plan`'s files keep for its host.
    pub fn read(plan: &Plan) -> Result<Self, DialError> {
        let mut keys = Self::default();
        for file in plan.known_hosts.iter().chain(&plan.global_known_hosts) {
            match known_host_keys_path(&plan.name, 22, file) {
                Ok(found) => keys.known.extend(found.into_iter().map(|(_, key)| key)),
                Err(err) => {
                    debug!(%err, file = %file.display(), "a known_hosts file doesn't read");
                    return Err(DialError::refused(
                        "a known_hosts line for this host doesn't read",
                    ));
                }
            }
            if let Ok(text) = std::fs::read_to_string(file) {
                keys.marked(&text, &plan.name);
            }
        }
        Ok(keys)
    }

    /// Keeps a `known_hosts` file's `@revoked` keys, and the authorities
    /// its `@cert-authority` lines trust for `name`. russh's reader skips
    /// lines with a marker, so they're read here.
    pub fn marked(&mut self, text: &str, name: &str) {
        for line in text.lines() {
            if !line.trim_start().starts_with('@') {
                continue;
            }
            // The parser splits on single spaces only.
            let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
            let Ok(entry) = line.parse::<Entry>() else {
                continue;
            };
            match entry.marker() {
                Some(Marker::Revoked) => self.revoked.push(entry.public_key().clone()),
                Some(Marker::CertAuthority) if host_matches(entry.host_patterns(), name) => {
                    self.authorities.push(entry.public_key().clone());
                }
                _ => {}
            }
        }
    }

    /// What to do with the key the host shows.
    pub fn verdict(&self, policy: Policy, key: &PublicKey) -> Verdict {
        let same = |other: &PublicKey| other.key_data() == key.key_data();
        if self.revoked.iter().any(same) {
            Verdict::Revoked
        } else if self.known.iter().any(same) {
            Verdict::Known
        } else if policy == Policy::Accept {
            Verdict::Accept
        } else if self
            .known
            .iter()
            .any(|known| known.algorithm() == key.algorithm())
        {
            Verdict::Changed
        } else if policy == Policy::AcceptNew {
            Verdict::Learn
        } else if !self.known.is_empty()
            && self.known.iter().all(|known| known.algorithm().is_rsa())
        {
            Verdict::OnlyRsa
        } else {
            Verdict::Unknown
        }
    }

    /// What to do with the certificate the host shows, for a host whose
    /// certificates name it `principal`. One from an authority nothing
    /// trusts for the host is judged by the key inside it, as ssh does.
    pub fn certificate(&self, policy: Policy, cert: &Certificate, principal: &str) -> Verdict {
        let authority = cert.signature_key();
        let revoked = |key: &KeyData| self.revoked.iter().any(|known| known.key_data() == key);
        if revoked(authority) || revoked(cert.public_key()) {
            return Verdict::Revoked;
        }
        if !self
            .authorities
            .iter()
            .any(|trusted| trusted.key_data() == authority)
        {
            return self.verdict(policy, &inner_key(cert));
        }
        if authority.is_rsa() {
            return Verdict::RsaAuthority;
        }
        let fingerprint = authority.fingerprint(HashAlg::Sha256);
        let principals = cert.valid_principals();
        let fits = cert.validate([&fingerprint]).is_ok()
            && cert.cert_type() == CertType::Host
            && (principals.is_empty() || principals.iter().any(|name| name == principal))
            && cert.critical_options().is_empty();
        if fits {
            Verdict::Certified
        } else {
            Verdict::BadCertificate
        }
    }

    /// The host key algorithms to ask for, the ones `known_hosts` has for
    /// the host first, so the host shows a key it can be checked by.
    pub fn preferred(&self) -> Vec<Algorithm> {
        let recorded =
            |algorithm: &Algorithm| self.known.iter().any(|key| key.algorithm() == *algorithm);
        let (mut first, rest): (Vec<_>, Vec<_>) =
            checkable().partition(|algorithm| recorded(algorithm));
        first.extend(rest);
        first
    }

    /// The host certificate kinds to ask for: none unless an authority is
    /// trusted for the host, so a host shows a plain key it can be checked
    /// by otherwise.
    pub fn certificates(&self) -> Vec<Algorithm> {
        if self.authorities.is_empty() {
            return Vec::new();
        }
        checkable().collect()
    }
}

/// The host key algorithms russh can check here: its own list without
/// RSA.
fn checkable() -> impl Iterator<Item = Algorithm> {
    Preferred::DEFAULT
        .key
        .iter()
        .filter(|algorithm| !matches!(algorithm, Algorithm::Rsa { .. }))
        .cloned()
}

/// The key a certificate holds.
fn inner_key(cert: &Certificate) -> PublicKey {
    PublicKey::new(cert.public_key().clone(), "")
}

/// Whether a `known_hosts` line's host patterns take `name`, as ssh
/// matches them: a hashed name, or a comma list of patterns with `*` and
/// `?`, where a match on a `!` pattern rules the name out.
fn host_matches(patterns: &HostPatterns, name: &str) -> bool {
    match patterns {
        HostPatterns::Patterns(patterns) => {
            let name = name.to_ascii_lowercase();
            let mut matched = false;
            for pattern in patterns {
                let pattern = pattern.to_ascii_lowercase();
                match pattern.strip_prefix('!') {
                    Some(negated) if glob(negated.as_bytes(), name.as_bytes()) => return false,
                    Some(_) => {}
                    None => matched |= glob(pattern.as_bytes(), name.as_bytes()),
                }
            }
            matched
        }
        HostPatterns::HashedName { salt, hash } => {
            let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, salt);
            ring::hmac::verify(&key, name.as_bytes(), hash).is_ok()
        }
    }
}

/// Whether `text` fits `pattern`, where `*` stands for any run of bytes
/// and `?` for one.
pub(super) fn glob(pattern: &[u8], text: &[u8]) -> bool {
    let (mut p, mut t) = (0, 0);
    // Where the last `*` was, and where in `text` it's matched up to.
    let mut star: Option<(usize, usize)> = None;
    while t < text.len() {
        match pattern.get(p) {
            Some(b'*') => {
                star = Some((p, t));
                p += 1;
            }
            Some(&c) if c == b'?' || c == text[t] => {
                p += 1;
                t += 1;
            }
            _ => match star {
                Some((at, matched)) => {
                    p = at + 1;
                    t = matched + 1;
                    star = Some((at, matched + 1));
                }
                None => return false,
            },
        }
    }
    pattern[p..].iter().all(|&c| c == b'*')
}

/// What a host key check decided.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Verdict {
    Known,
    /// Unknown, and kept, as `accept-new` asks.
    Learn,
    /// Not checked, as `no` asks.
    Accept,
    /// A certificate a trusted authority signed for the host.
    Certified,
    Revoked,
    /// Another key of the same kind is kept for the host.
    Changed,
    Unknown,
    /// Unknown, and `known_hosts` keeps only RSA keys for the host.
    OnlyRsa,
    /// A certificate from a trusted authority that doesn't hold up.
    BadCertificate,
    /// A certificate from a trusted RSA authority.
    RsaAuthority,
}

impl Verdict {
    /// Whether the login goes on.
    pub fn trusts(self) -> bool {
        matches!(
            self,
            Self::Known | Self::Learn | Self::Accept | Self::Certified
        )
    }

    /// Why the login stopped.
    pub fn refusal(self) -> DialError {
        DialError::refused(match self {
            Self::Revoked => "the device's host key is revoked in known_hosts",
            Self::OnlyRsa => {
                "known_hosts keeps only an RSA key for the device, which MaxHQ can't check on Windows yet"
            }
            Self::BadCertificate => {
                "the device's host certificate doesn't pass known_hosts' @cert-authority check"
            }
            Self::RsaAuthority => {
                "the device's host certificate is signed by an RSA authority, which MaxHQ can't check on Windows yet"
            }
            _ => "the host key isn't trusted, so ssh to it once by hand",
        })
    }
}

/// Why a login that failed before its host key check failed, when it's
/// the host keys it offered.
pub(super) fn no_common_key(err: &russh::Error) -> Option<DialError> {
    let russh::Error::NoCommonAlgo {
        kind: AlgorithmKind::Key,
        theirs,
        ..
    } = err
    else {
        return None;
    };
    Some(DialError::refused(
        if theirs.iter().any(|name| name.contains("rsa")) {
            "the device offers only RSA host keys, which MaxHQ can't check on Windows yet"
        } else {
            "the device offers no host key MaxHQ can check"
        },
    ))
}

/// Checks the host key and keeps what it decided.
pub(super) struct Checker {
    pub keys: HostKeys,
    pub policy: Policy,
    /// The name the host's certificate must hold.
    pub principal: String,
    /// Where a new key goes, and the name it goes under.
    pub learn: Option<(PathBuf, String)>,
    pub verdict: Arc<Mutex<Option<Verdict>>>,
    pub agreed: Agreed,
}

impl client::Handler for Checker {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        shown: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let (verdict, key) = match shown {
            PublicKeyOrCertificate::PublicKey { key, .. } => {
                (self.keys.verdict(self.policy, key), key.clone())
            }
            PublicKeyOrCertificate::Certificate(cert) => (
                self.keys.certificate(self.policy, cert, &self.principal),
                inner_key(cert),
            ),
        };
        if verdict == Verdict::Learn
            && let Some((file, name)) = &self.learn
            && let Err(err) = learn_known_hosts_path(name, 22, &key, file)
        {
            debug!(%err, "couldn't keep the new host key");
        }
        *self.verdict.lock().unwrap_or_else(PoisonError::into_inner) = Some(verdict);
        Ok(verdict.trusts())
    }

    async fn kex_done(
        &mut self,
        _shared_secret: Option<&[u8]>,
        names: &Names,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        self.agreed.note(names);
        Ok(())
    }
}
