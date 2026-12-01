// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! RSA key files. russh signs only with what ssh-key can sign with, and
//! ssh-key's RSA signing needs the `rsa` crate, which has an open timing
//! advisory (RUSTSEC-2023-0071), so this build leaves it out and ring
//! signs instead. It signs with SHA-512 or SHA-256 and never with SHA-1.

use crypto_bigint::{BoxedUint, NonZero};
use ring::rand::SystemRandom;
use ring::rsa::{KeyPair, KeyPairComponents, PublicKeyComponents};
use ring::signature::{RSA_PKCS1_SHA256, RSA_PKCS1_SHA512};
use russh::keys::agent::AgentIdentity;
use russh::keys::ssh_encoding::Encode;
use russh::keys::ssh_key::private::RsaKeypair;
use russh::keys::ssh_key::public::{KeyData, RsaPublicKey};
use russh::keys::ssh_key::Mpint;
use russh::keys::{HashAlg, PublicKey};
use russh::Signer;

/// Why a key didn't sign.
#[derive(Debug, thiserror::Error)]
pub(super) enum SignError {
    #[error(transparent)]
    Send(#[from] russh::SendError),
    #[error("{0}")]
    Refused(&'static str),
}

/// An RSA key ring signs with, and its public half as SSH names it.
pub(super) struct RsaKey {
    pair: KeyPair,
    public: PublicKey,
}

impl RsaKey {
    /// The key in an OpenSSH key file. The file keeps `d`, `p`, `q` and
    /// `q⁻¹ mod p` but not the two exponents ring's CRT signing needs, so
    /// they're worked out here.
    pub fn from_openssh(key: &RsaKeypair) -> Option<Self> {
        let private = key.private();
        let d = positive(private.d())?;
        let p = positive(private.p())?;
        let q = positive(private.q())?;
        let d_p = crt_exponent(d, p)?;
        let d_q = crt_exponent(d, q)?;
        let pair = KeyPair::from_components(&KeyPairComponents {
            public_key: PublicKeyComponents {
                n: positive(key.public().n())?,
                e: positive(key.public().e())?,
            },
            d,
            p,
            q,
            dP: d_p.as_slice(),
            dQ: d_q.as_slice(),
            qInv: positive(private.iqmp())?,
        })
        .ok()?;
        Self::new(pair)
    }

    /// The key in a PKCS#1 `RSA PRIVATE KEY`'s DER.
    pub fn from_pkcs1(der: &[u8]) -> Option<Self> {
        Self::new(KeyPair::from_der(der).ok()?)
    }

    /// The key in a PKCS#8 `PRIVATE KEY`'s DER.
    pub fn from_pkcs8(der: &[u8]) -> Option<Self> {
        Self::new(KeyPair::from_pkcs8(der).ok()?)
    }

    fn new(pair: KeyPair) -> Option<Self> {
        let parts = PublicKeyComponents::<Vec<u8>>::from(pair.public());
        let public = RsaPublicKey::new(
            Mpint::from_positive_bytes(&parts.e),
            Mpint::from_positive_bytes(&parts.n),
        )
        .ok()?;
        Some(Self {
            pair,
            public: PublicKey::from(KeyData::Rsa(public)),
        })
    }

    pub fn public(&self) -> &PublicKey {
        &self.public
    }
}

impl Signer for RsaKey {
    type Error = SignError;

    /// Appends the signature of all of `to_sign` the way an agent's
    /// answer reads, which is what russh sends on.
    async fn auth_sign(
        &mut self,
        _key: &AgentIdentity,
        hash: Option<HashAlg>,
        mut to_sign: Vec<u8>,
    ) -> Result<Vec<u8>, Self::Error> {
        let (name, padding) = match hash {
            Some(HashAlg::Sha512) => ("rsa-sha2-512", &RSA_PKCS1_SHA512),
            Some(HashAlg::Sha256) => ("rsa-sha2-256", &RSA_PKCS1_SHA256),
            _ => return Err(SignError::Refused("RSA signs only with SHA-2 here")),
        };
        let mut signature = vec![0; self.pair.public().modulus_len()];
        self.pair
            .sign(padding, &SystemRandom::new(), &to_sign, &mut signature)
            .map_err(|_| SignError::Refused("ring didn't sign"))?;
        let encoded = (name.len() + signature.len() + 8)
            .encode(&mut to_sign)
            .and_then(|()| name.encode(&mut to_sign))
            .and_then(|()| signature.as_slice().encode(&mut to_sign));
        encoded.map_err(|_| SignError::Refused("the signature didn't encode"))?;
        Ok(to_sign)
    }
}

/// An SSH integer's big-endian bytes with no leading zero, as ring takes
/// them.
fn positive(value: &Mpint) -> Option<&[u8]> {
    value.as_positive_bytes()
}

/// `d mod (prime - 1)`, one of the CRT exponents.
fn crt_exponent(d: &[u8], prime: &[u8]) -> Option<Vec<u8>> {
    let bits = u32::try_from(d.len().max(prime.len()).checked_mul(8)?).ok()?;
    let d = BoxedUint::from_be_slice(d, bits).ok()?;
    let prime = BoxedUint::from_be_slice(prime, bits).ok()?;
    let less = prime.wrapping_sub(BoxedUint::one_with_precision(bits));
    let less = NonZero::new(less).into_option()?;
    let exponent = d.rem(&less).to_be_bytes();
    let start = exponent
        .iter()
        .position(|byte| *byte != 0)
        .unwrap_or(exponent.len());
    Some(exponent[start..].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_crt_exponent_is_d_mod_p_less_one() {
        // 1000 mod (97 - 1) = 40
        assert_eq!(crt_exponent(&1000u16.to_be_bytes(), &[97]), Some(vec![40]));
        // A prime of 1 leaves nothing to divide by.
        assert_eq!(crt_exponent(&[5], &[1]), None);
    }
}
