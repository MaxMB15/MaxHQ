// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Seals a message to a key someone published, for a push that passes
//! through Apple or Google. It's plain HPKE (RFC 9180, base mode, no
//! associated data) with X-Wing, which is ML-KEM-768 and X25519 in one, then
//! HKDF-SHA256 and ChaCha20-Poly1305. A private key is X-Wing's 32-byte
//! seed. Sealed bytes are the encapsulated key ([`KEY_LEN`]) and then the
//! ciphertext with its tag.

use hpke::aead::ChaCha20Poly1305;
use hpke::kdf::HkdfSha256;
use hpke::kem::{Kem, XWingRejectNonContrib as XWing};
use hpke::{Deserializable, OpModeR, OpModeS, Serializable};

/// A public key's length.
pub const PUBLIC_LEN: usize = 1216;
/// The encapsulated key's length, which starts what's sealed.
pub const KEY_LEN: usize = 1120;
/// The `info` of a push, which the phone's extension and push service name
/// too.
pub const PUSH_INFO: &[u8] = b"maxhq push 2";
/// How much longer what's sealed is than its message.
pub const OVERHEAD: usize = KEY_LEN + 16;

/// A key to seal to, checked as it's read.
pub struct Public(<XWing as Kem>::PublicKey);

impl Public {
    /// The key `bytes` hold, or none when they aren't one.
    pub fn read(bytes: &[u8]) -> Option<Self> {
        <XWing as Kem>::PublicKey::from_bytes(bytes).ok().map(Self)
    }

    /// `message` sealed so only the key's private half opens it. `info`
    /// names what it's for, and opens nothing else.
    pub fn seal(&self, info: &[u8], message: &[u8]) -> Option<Vec<u8>> {
        let (key, body) = hpke::single_shot_seal::<ChaCha20Poly1305, HkdfSha256, XWing>(
            &OpModeS::Base,
            &self.0,
            info,
            message,
            &[],
        )
        .ok()?;
        Some([key.to_bytes().as_slice(), &body].concat())
    }
}

/// The public half of the key made from `private`.
pub fn public(private: &[u8; 32]) -> Vec<u8> {
    XWing::sk_to_pk(&read(private)).to_bytes().to_vec()
}

/// What [`Public::seal`] sealed to `private`'s public half for `info`, or
/// none when it wasn't, or it changed on the way.
pub fn open(private: &[u8; 32], info: &[u8], sealed: &[u8]) -> Option<Vec<u8>> {
    open_with(private, info, &[], sealed)
}

fn open_with(private: &[u8; 32], info: &[u8], aad: &[u8], sealed: &[u8]) -> Option<Vec<u8>> {
    let (key, body) = sealed.split_at_checked(KEY_LEN)?;
    let key = <XWing as Kem>::EncappedKey::from_bytes(key).ok()?;
    hpke::single_shot_open::<ChaCha20Poly1305, HkdfSha256, XWing>(
        &OpModeR::Base,
        &read(private),
        &key,
        info,
        body,
        aad,
    )
    .ok()
}

fn read(private: &[u8; 32]) -> <XWing as Kem>::PrivateKey {
    <XWing as Kem>::PrivateKey::from_bytes(private).expect("any 32 bytes are an X-Wing seed")
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    const PRIVATE: [u8; 32] = [7; 32];

    /// `fixtures/hpke-xwing.json`, from the HPKE post-quantum draft's own
    /// vectors.
    #[derive(Deserialize)]
    struct Vector {
        private: String,
        public: String,
        info: String,
        aad: String,
        encapsulated: String,
        ciphertext: String,
        plaintext: String,
    }

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn it_opens_the_drafts_own_vector() {
        let vector: Vector =
            serde_json::from_str(include_str!("../fixtures/hpke-xwing.json")).unwrap();
        let private = hex(&vector.private).try_into().unwrap();
        assert_eq!(public(&private), hex(&vector.public));
        let sealed = [hex(&vector.encapsulated), hex(&vector.ciphertext)].concat();
        let opened = open_with(&private, &hex(&vector.info), &hex(&vector.aad), &sealed);
        assert_eq!(opened.unwrap(), hex(&vector.plaintext));
    }

    #[test]
    fn only_the_right_key_and_info_open_it() {
        let to = Public::read(&public(&PRIVATE)).unwrap();
        let sealed = to.seal(b"a", b"hello").unwrap();
        assert_eq!(sealed.len(), 5 + OVERHEAD);
        assert_eq!(open(&PRIVATE, b"a", &sealed).unwrap(), b"hello");
        assert_eq!(open(&PRIVATE, b"b", &sealed), None);
        assert_eq!(open(&[8; 32], b"a", &sealed), None);
        assert_ne!(sealed, to.seal(b"a", b"hello").unwrap(), "a fresh key each");
    }

    /// One bit changed in ML-KEM's part, X25519's, the text or the tag.
    #[test]
    fn a_change_anywhere_stops_it_opening() {
        let to = Public::read(&public(&PRIVATE)).unwrap();
        let sealed = to.seal(b"a", b"hello").unwrap();
        for at in [0, 1087, 1088, KEY_LEN - 2, KEY_LEN, sealed.len() - 1] {
            let mut changed = sealed.clone();
            changed[at] ^= 1;
            assert_eq!(open(&PRIVATE, b"a", &changed), None, "byte {at}");
        }
        for cut in [0, 31, KEY_LEN, sealed.len() - 1] {
            assert_eq!(open(&PRIVATE, b"a", &sealed[..cut]), None, "{cut} bytes");
        }
    }

    #[test]
    fn bytes_that_arent_a_key_dont_read() {
        let good = public(&PRIVATE);
        assert_eq!(good.len(), PUBLIC_LEN);
        assert!(Public::read(&good[1..]).is_none());
        assert!(Public::read(&good[..32]).is_none());
        // A number past ML-KEM's modulus.
        let mut high = good;
        high[..3].fill(0xff);
        assert!(Public::read(&high).is_none());
    }
}
