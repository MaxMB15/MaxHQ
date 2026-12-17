// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Follows the behavior of MIT-licensed code listed in THIRD_PARTY_NOTICES:
// where the signature sits and how it's written. ring checks the digest in
// constant time.

//! Checks a webhook request's HMAC-SHA256 signature against the task's
//! signing secret: of its body alone, as GitHub and most senders sign, or
//! of its ID, time and body, as the Standard Webhooks scheme signs, which
//! GitLab's signed webhooks use since GitLab 19.1.

use std::collections::BTreeMap;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use maxhq_protocol::tasks::{DigestEncoding, SignatureCheck};
use ring::hmac;

/// Whether `headers` carry a signature of `body` made with `secret`, in
/// the header, encoding and prefix `check` names. The prefix, such as
/// GitHub's `sha256=`, matches in any case. An empty secret signs
/// nothing, since anyone can sign with it.
pub fn verify(
    check: &SignatureCheck,
    secret: &[u8],
    headers: &BTreeMap<String, String>,
    body: &[u8],
) -> bool {
    if secret.is_empty() {
        return false;
    }
    let Some(value) = headers.get(&check.header.to_ascii_lowercase()) else {
        return false;
    };
    let value = value.trim();
    let n = check.prefix.len();
    if !value
        .get(..n)
        .is_some_and(|head| head.eq_ignore_ascii_case(&check.prefix))
    {
        return false;
    }
    let candidate = &value[n..];
    let tag = match check.encoding {
        DigestEncoding::Hex => from_hex(candidate),
        DigestEncoding::Base64 => STANDARD.decode(candidate).ok(),
    };
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret);
    tag.is_some_and(|tag| hmac::verify(&key, body, &tag).is_ok())
}

/// The header with a Standard Webhooks delivery's ID, the same in each
/// retry of it.
pub const SIGNED_ID: &str = "webhook-id";
/// The header with when it was sent, in seconds since 1970.
pub const SIGNED_AT: &str = "webhook-timestamp";
/// The header with its signatures, each `v1,` and a base64 digest, apart
/// by spaces.
pub const SIGNED: &str = "webhook-signature";
/// How far a signed delivery's time may be from now, either way, as the
/// scheme advises, so an old one can't be sent again.
pub const SIGNED_TOLERANCE_SECS: u64 = 5 * 60;

/// What a Standard Webhooks check of a delivery found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Signed {
    /// A signature checks out, on the delivery with this ID.
    Valid {
        /// Its `webhook-id`.
        id: String,
    },
    /// It carries no signature.
    Missing,
    /// It carries one that doesn't check out, or no ID or time to check it
    /// with.
    Bad,
    /// Its signature checks out, but its time is too far from now.
    Stale,
}

/// The key a Standard Webhooks signing secret holds: what follows its
/// `whsec_`, in base64. None for anything else.
pub fn signing_key(secret: &str) -> Option<Vec<u8>> {
    let key = STANDARD
        .decode(secret.trim().strip_prefix("whsec_")?)
        .ok()?;
    (!key.is_empty()).then_some(key)
}

/// Checks a delivery signed the Standard Webhooks way with `key`: an
/// HMAC-SHA256 of its `webhook-id`, `webhook-timestamp` and body, joined
/// by dots, that any one of its `v1` signatures matches, sent within
/// [`SIGNED_TOLERANCE_SECS`] of `now`, in seconds since 1970. An empty key
/// signs nothing.
pub fn verify_signed(
    key: &[u8],
    headers: &BTreeMap<String, String>,
    body: &[u8],
    now: u64,
) -> Signed {
    let Some(signatures) = headers.get(SIGNED).map(|value| value.trim()) else {
        return Signed::Missing;
    };
    let id = headers.get(SIGNED_ID).map(|id| id.trim());
    let at = headers.get(SIGNED_AT).map(|at| at.trim());
    let (Some(id), Some(at)) = (id, at) else {
        return Signed::Bad;
    };
    let Ok(sent) = at.parse::<u64>() else {
        return Signed::Bad;
    };
    if key.is_empty() || id.is_empty() || signatures.is_empty() {
        return Signed::Bad;
    }
    let mut signed = Vec::with_capacity(id.len() + at.len() + body.len() + 2);
    signed.extend_from_slice(id.as_bytes());
    signed.push(b'.');
    signed.extend_from_slice(at.as_bytes());
    signed.push(b'.');
    signed.extend_from_slice(body);
    let key = hmac::Key::new(hmac::HMAC_SHA256, key);
    let matches = signatures.split(' ').any(|one| {
        one.strip_prefix("v1,")
            .and_then(|digest| STANDARD.decode(digest).ok())
            .is_some_and(|tag| hmac::verify(&key, &signed, &tag).is_ok())
    });
    if !matches {
        return Signed::Bad;
    }
    if sent.abs_diff(now) > SIGNED_TOLERANCE_SECS {
        return Signed::Stale;
    }
    Signed::Valid { id: id.to_owned() }
}

/// The bytes `text` writes in hex, in either case.
fn from_hex(text: &str) -> Option<Vec<u8>> {
    let digit = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    bytes
        .chunks(2)
        .map(|pair| Some(digit(pair[0])? << 4 | digit(pair[1])?))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 4231, test case 2.
    const SECRET: &[u8] = b"Jefe";
    const BODY: &[u8] = b"what do ya want for nothing?";
    const HEX: &str = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";
    const BASE64: &str = "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=";

    fn github() -> SignatureCheck {
        SignatureCheck {
            header: "X-Hub-Signature-256".into(),
            encoding: DigestEncoding::Hex,
            prefix: "sha256=".into(),
            has_secret: true,
        }
    }

    fn headers(name: &str, value: &str) -> BTreeMap<String, String> {
        BTreeMap::from([(name.to_owned(), value.to_owned())])
    }

    #[test]
    fn accepts_a_hex_signature_after_its_prefix_in_any_case() {
        let sent = headers(
            "x-hub-signature-256",
            &format!(" SHA256={} ", HEX.to_uppercase()),
        );
        assert!(verify(&github(), SECRET, &sent, BODY));
    }

    #[test]
    fn rejects_a_changed_body_another_secret_no_header_and_no_prefix() {
        let sent = headers("x-hub-signature-256", &format!("sha256={HEX}"));
        assert!(!verify(
            &github(),
            SECRET,
            &sent,
            b"what do ya want for something?"
        ));
        assert!(!verify(&github(), b"other", &sent, BODY));
        assert!(!verify(&github(), SECRET, &BTreeMap::new(), BODY));
        assert!(!verify(
            &github(),
            SECRET,
            &headers("x-hub-signature-256", HEX),
            BODY
        ));
        assert!(!verify(
            &github(),
            SECRET,
            &headers("x-hub-signature-256", "sha256=zz"),
            BODY
        ));
    }

    #[test]
    fn an_empty_secret_signs_nothing() {
        let key = hmac::Key::new(hmac::HMAC_SHA256, b"");
        let tag = hmac::sign(&key, BODY);
        let hex: String = tag.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        let sent = headers("x-hub-signature-256", &format!("sha256={hex}"));
        assert!(!verify(&github(), b"", &sent, BODY));
    }

    #[test]
    fn accepts_a_base64_signature_without_a_prefix() {
        let check = SignatureCheck {
            header: "X-Signature".into(),
            encoding: DigestEncoding::Base64,
            prefix: String::new(),
            has_secret: true,
        };
        assert!(verify(
            &check,
            SECRET,
            &headers("x-signature", BASE64),
            BODY
        ));
        assert!(!verify(&check, SECRET, &headers("x-signature", HEX), BODY));
    }

    /// The example the Standard Webhooks scheme gives.
    const SIGNED_SECRET: &str = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    const SIGNED_BODY: &[u8] = br#"{"test": 2432232314}"#;
    const SIGNED_SENT: u64 = 1_614_265_330;
    const SIGNED_DIGEST: &str = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";

    fn signed(signature: Option<&str>) -> BTreeMap<String, String> {
        let mut headers = BTreeMap::from([
            (
                SIGNED_ID.to_owned(),
                "msg_p5jXN8AQM9LWM0D4loKWxJek".to_owned(),
            ),
            (SIGNED_AT.to_owned(), SIGNED_SENT.to_string()),
        ]);
        if let Some(signature) = signature {
            headers.insert(SIGNED.to_owned(), signature.to_owned());
        }
        headers
    }

    #[test]
    fn checks_a_standard_webhooks_signature_over_id_time_and_body() {
        let key = signing_key(SIGNED_SECRET).unwrap();
        let valid = Signed::Valid {
            id: "msg_p5jXN8AQM9LWM0D4loKWxJek".into(),
        };
        let check = |headers: &BTreeMap<String, String>, body: &[u8], now| {
            verify_signed(&key, headers, body, now)
        };
        assert_eq!(
            check(&signed(Some(SIGNED_DIGEST)), SIGNED_BODY, SIGNED_SENT),
            valid
        );
        // Another signature beside it, as GitLab may send one day.
        let two = format!("v1,bm90IGl0 {SIGNED_DIGEST}");
        assert_eq!(
            check(&signed(Some(&two)), SIGNED_BODY, SIGNED_SENT + 60),
            valid
        );
        assert_eq!(
            check(&signed(None), SIGNED_BODY, SIGNED_SENT),
            Signed::Missing
        );
        assert_eq!(
            check(&signed(Some(SIGNED_DIGEST)), br#"{"test": 1}"#, SIGNED_SENT),
            Signed::Bad
        );
        let mut moved = signed(Some(SIGNED_DIGEST));
        moved.insert(SIGNED_AT.to_owned(), (SIGNED_SENT + 1).to_string());
        assert_eq!(check(&moved, SIGNED_BODY, SIGNED_SENT), Signed::Bad);
        assert_eq!(
            check(&signed(Some(SIGNED_DIGEST)), SIGNED_BODY, SIGNED_SENT + 301),
            Signed::Stale
        );
        // The body alone, as the other mode signs, doesn't count.
        let body_only = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &key), SIGNED_BODY);
        let body_only = format!("v1,{}", STANDARD.encode(body_only.as_ref()));
        assert_eq!(
            check(&signed(Some(&body_only)), SIGNED_BODY, SIGNED_SENT),
            Signed::Bad
        );
        assert_eq!(
            verify_signed(&[], &signed(Some(SIGNED_DIGEST)), SIGNED_BODY, SIGNED_SENT),
            Signed::Bad
        );
        assert_eq!(signing_key("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"), None);
    }
}
