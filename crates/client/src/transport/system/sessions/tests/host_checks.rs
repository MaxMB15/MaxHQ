// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Host key checks: the verdicts, the order host keys are asked for in,
//! host certificates against `@cert-authority` lines, and how those lines
//! match a host.

use ring::hmac;
use russh::keys::ssh_encoding::base64::{Base64, Encoding};
use russh::keys::ssh_key::certificate::{Builder, CertType};

use super::keys::{rsa_keypair, rsa_public};
use super::*;
use crate::transport::system::sessions::host_keys::glob;

/// An RSA authority made with `ssh-keygen` for this test alone, and an
/// Ed25519 host certificate it signed for devbox.example.
const RSA_CA: &str = concat!(
    "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDgzFO3tYojM0tFKFJyvsWfs93WbLDU+knMwhb/G/dALE9atMlo",
    "LLpMO2QhJEljDF9IGx3aTN7SxKCpN0d7oq0vZ76nkdBBguoPtY6AtGl2/lFD1sByUGUUEItGi+omTfaFJeEhewqN",
    "cBL8sCCTLoQX3HDG51PlKrNEzqttdTStMUj549DsDKcDJ61VPBGJXdtKAq4IGEIeezTgWSL6Q7JMhXaW7eqGAd1T",
    "vCSMVY6zfXNIrbLFBpbMgqiOhOPFqVVMoUmapEEyWYfoI4DBAvn+HUPwMxIi8MwrafjxS8n5TlsPQ8IXBnOkeFcs",
    "E4z4YhSW72zCl8nuTcVFq8YwQh9X",
);
const RSA_SIGNED: &str = concat!(
    "ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAAILGi",
    "fgSrHjQJt0ap3praIBXaWl1wegLEqSL77toGccIQAAAAIIt0LiP+8x58qVPn/bLYzUVo2gQmTDRQPaTC0OcnvSQD",
    "AAAAAAAAAAAAAAACAAAABHRlc3QAAAASAAAADmRldmJveC5leGFtcGxlAAAAAAAAAAD//////////wAAAAAAAAAA",
    "AAAAAAAAARcAAAAHc3NoLXJzYQAAAAMBAAEAAAEBAODMU7e1iiMzS0UoUnK+xZ+z3dZssNT6SczCFv8b90AsT1q0",
    "yWgsukw7ZCEkSWMMX0gbHdpM3tLEoKk3R3uirS9nvqeR0EGC6g+1joC0aXb+UUPWwHJQZRQQi0aL6iZN9oUl4SF7",
    "Co1wEvywIJMuhBfccMbnU+Uqs0TOq211NK0xSPnj0OwMpwMnrVU8EYld20oCrggYQh57NOBZIvpDskyFdpbt6oYB",
    "3VO8JIxVjrN9c0itssUGlsyCqI6E48WpVUyhSZqkQTJZh+gjgMEC+f4dQ/AzEiLwzCtp+PFLyflOWw9DwhcGc6R4",
    "VywTjPhiFJbvbMKXye5NxUWrxjBCH1cAAAEUAAAADHJzYS1zaGEyLTUxMgAAAQBKOdHjXiGk1Q2G1P/A4So+aMHP",
    "vSeDWWjcBZMAT4aLMrSW+OI4LIXdUK9CooAiPj6znxYIS5qDKZaieMKFNaB8paw1AipfnTLyDscIvoH3uLPgostB",
    "mRiuZlAECGEdPmiMmhKLO6m0FbdGIVaPup82xV+ac80TaGuko4p3G2YMyZYrerCpYElr4xUaoZm4bFt+BsAER4Kv",
    "xIgIKCi3HjgIwEXUTIKRqRroCDZjCyc53ZB0xSopEw5Hq+Ji4xgM53SuX2kuUDjz7KjXSZ24csghsqtfy2Wxwrr4",
    "giuI7/JofxVfJD6OVqeNx7fkayPapmMpW1OCZ0HsjegFd1qduTCO",
);

/// The host key algorithms russh's own list has that aren't RSA.
fn checkable() -> Vec<Algorithm> {
    Preferred::DEFAULT
        .key
        .iter()
        .filter(|algorithm| !matches!(algorithm, Algorithm::Rsa { .. }))
        .cloned()
        .collect()
}

#[test]
fn host_key_checks_follow_the_config() {
    assert_eq!(Policy::from_config(Some("true")), Policy::Strict);
    assert_eq!(Policy::from_config(Some("ask")), Policy::Strict);
    assert_eq!(Policy::from_config(None), Policy::Strict);
    assert_eq!(Policy::from_config(Some("accept-new")), Policy::AcceptNew);
    assert_eq!(Policy::from_config(Some("false")), Policy::Accept);

    let shown = key(1).public_key().clone();
    let other = key(2).public_key().clone();
    let keys = |known: &[&PublicKey], revoked: &[&PublicKey]| HostKeys {
        known: known.iter().map(|key| (*key).clone()).collect(),
        revoked: revoked.iter().map(|key| (*key).clone()).collect(),
        authorities: Vec::new(),
    };
    let none = keys(&[], &[]);
    assert_eq!(none.verdict(Policy::Strict, &shown), Verdict::Unknown);
    assert_eq!(none.verdict(Policy::AcceptNew, &shown), Verdict::Learn);
    assert_eq!(none.verdict(Policy::Accept, &shown), Verdict::Accept);
    let known = keys(&[&other, &shown], &[]);
    assert_eq!(known.verdict(Policy::Strict, &shown), Verdict::Known);
    let changed = keys(&[&other], &[]);
    assert_eq!(changed.verdict(Policy::AcceptNew, &shown), Verdict::Changed);
    assert_eq!(changed.verdict(Policy::Accept, &shown), Verdict::Accept);
    let revoked = keys(&[&shown], &[&shown]);
    assert_eq!(revoked.verdict(Policy::Accept, &shown), Verdict::Revoked);
    // Only an RSA key is kept, which a host can't show here.
    let rsa = rsa_public();
    let only_rsa = keys(&[&rsa], &[]);
    assert_eq!(only_rsa.verdict(Policy::Strict, &shown), Verdict::OnlyRsa);
    assert_eq!(only_rsa.verdict(Policy::AcceptNew, &shown), Verdict::Learn);
    for verdict in [
        Verdict::Revoked,
        Verdict::Changed,
        Verdict::Unknown,
        Verdict::OnlyRsa,
        Verdict::BadCertificate,
        Verdict::RsaAuthority,
    ] {
        assert!(!verdict.trusts());
    }
    assert!(Verdict::Certified.trusts());
}

#[test]
fn the_host_shows_a_key_known_hosts_has_first() {
    let ecdsa = PublicKey::from_openssh(
        "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBMFCbMNeoNiJCJlHqjYRa3en6HDiNQMK/gEOaC92ddat6+RwjGqmzcpGwflo6Zq+6RrJ2bAOKQYmPiAbyKC0edA=",
    );
    let keys = HostKeys {
        known: ecdsa.into_iter().collect(),
        ..HostKeys::default()
    };
    let order = keys.preferred();
    assert_eq!(
        order[0],
        Algorithm::Ecdsa {
            curve: russh::keys::EcdsaCurve::NistP256
        }
    );
    assert!(!checkable().is_empty());
    assert_eq!(order.len(), checkable().len());
    assert_eq!(HostKeys::default().preferred(), checkable());

    // Certificates are asked for only when an authority is trusted.
    assert!(keys.certificates().is_empty());
    let trusting = HostKeys {
        authorities: vec![key(7).public_key().clone()],
        ..HostKeys::default()
    };
    assert_eq!(trusting.certificates(), checkable());
}

/// A certificate for host key 1 that authority key 7 signed, valid until
/// `valid_before`, with what `fill` gives it.
fn certificate(valid_before: u64, fill: impl FnOnce(&mut Builder)) -> Certificate {
    let mut builder = Builder::new(
        [0; 16],
        key(1).public_key().key_data().clone(),
        0,
        valid_before,
    )
    .unwrap();
    fill(&mut builder);
    builder.sign(&key(7)).unwrap()
}

/// A host certificate for the devbox.
fn for_devbox(builder: &mut Builder) {
    builder
        .cert_type(CertType::Host)
        .unwrap()
        .valid_principal(DEVBOX)
        .unwrap();
}

#[test]
fn a_certificate_passes_as_ssh_would_pass_it() {
    let authority = key(7).public_key().clone();
    let trusting = |revoked: Vec<PublicKey>| HostKeys {
        revoked,
        authorities: vec![authority.clone()],
        ..HostKeys::default()
    };
    let check =
        |keys: &HostKeys, cert: &Certificate| keys.certificate(Policy::Strict, cert, DEVBOX);
    let good = certificate(u64::MAX, for_devbox);
    assert_eq!(check(&trusting(Vec::new()), &good), Verdict::Certified);
    assert_eq!(
        trusting(Vec::new()).certificate(Policy::Strict, &good, "other.example"),
        Verdict::BadCertificate
    );

    let any_host = certificate(u64::MAX, |builder| {
        builder
            .cert_type(CertType::Host)
            .unwrap()
            .all_principals_valid()
            .unwrap();
    });
    assert_eq!(check(&trusting(Vec::new()), &any_host), Verdict::Certified);

    let expired = certificate(1, for_devbox);
    let for_a_user = certificate(u64::MAX, |builder| {
        builder
            .cert_type(CertType::User)
            .unwrap()
            .valid_principal(DEVBOX)
            .unwrap();
    });
    let with_an_option = certificate(u64::MAX, |builder| {
        for_devbox(builder);
        builder.critical_option("force-command", "true").unwrap();
    });
    for bad in [&expired, &for_a_user, &with_an_option] {
        assert_eq!(check(&trusting(Vec::new()), bad), Verdict::BadCertificate);
    }

    // A revoked authority or host key fails whatever else holds.
    assert_eq!(
        check(&trusting(vec![authority.clone()]), &good),
        Verdict::Revoked
    );
    assert_eq!(
        check(&trusting(vec![key(1).public_key().clone()]), &good),
        Verdict::Revoked
    );

    // From an authority nobody trusts, the key inside is what's judged.
    let elsewhere = |known: Vec<PublicKey>| HostKeys {
        known,
        authorities: vec![key(8).public_key().clone()],
        ..HostKeys::default()
    };
    assert_eq!(
        check(&elsewhere(vec![key(1).public_key().clone()]), &good),
        Verdict::Known
    );
    assert_eq!(check(&elsewhere(Vec::new()), &good), Verdict::Unknown);
    assert_eq!(
        elsewhere(Vec::new()).certificate(Policy::AcceptNew, &good, DEVBOX),
        Verdict::Learn
    );
}

#[test]
fn a_certificate_from_an_rsa_authority_is_refused_with_a_reason() {
    let keys = HostKeys {
        authorities: vec![PublicKey::from_openssh(RSA_CA).unwrap()],
        ..HostKeys::default()
    };
    let cert = Certificate::from_openssh(RSA_SIGNED).unwrap();
    assert_eq!(
        keys.certificate(Policy::Strict, &cert, DEVBOX),
        Verdict::RsaAuthority
    );
    let refused = Verdict::RsaAuthority.refusal().reason;
    assert!(refused.contains("RSA authority"), "{refused}");
}

#[test]
fn cert_authority_lines_match_hosts_as_ssh_does() {
    let authority = key(7).public_key().to_openssh().unwrap();
    let trusts = |patterns: &str, name: &str| {
        let mut keys = HostKeys::default();
        keys.marked(&format!("@cert-authority {patterns} {authority}\n"), name);
        !keys.authorities.is_empty()
    };
    assert!(trusts("*.example", "devbox.example"));
    assert!(trusts("*.EXAMPLE", "DevBox.example"));
    assert!(trusts("other.example,devbox.example", "devbox.example"));
    assert!(!trusts("*.example,!devbox.example", "devbox.example"));
    assert!(!trusts("!devbox.example", "other.example"));
    // A host on another port goes by `[host]:port`, as in ssh.
    assert!(!trusts("*.example", "[devbox.example]:2222"));
    assert!(trusts("[*.example]:2222", "[devbox.example]:2222"));

    let salt = [9; 20];
    let hash = hmac::sign(
        &hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &salt),
        DEVBOX.as_bytes(),
    );
    let hashed = format!(
        "|1|{}|{}",
        Base64::encode_string(&salt),
        Base64::encode_string(hash.as_ref())
    );
    assert!(trusts(&hashed, DEVBOX));
    assert!(!trusts(&hashed, "other.example"));

    // Spaces as people type them, and lines that aren't marked.
    let mut keys = HostKeys::default();
    keys.marked(
        &format!("devbox.example {authority}\n  @cert-authority   *.example   {authority}\n"),
        DEVBOX,
    );
    assert_eq!(keys.authorities.len(), 1);
    assert!(keys.known.is_empty());
}

#[test]
fn globs_match_as_ssh_matches_them() {
    for (pattern, text, fits) in [
        ("*", "", true),
        ("*", "anything", true),
        ("", "", true),
        ("", "a", false),
        ("a?c", "abc", true),
        ("a?c", "ac", false),
        ("*.example", "devbox.example", true),
        ("*.example", "devbox.example.org", false),
        ("d*b*x", "devbox", true),
        ("dev*box*", "devbox", true),
        ("*x*", "abc", false),
        ("*a*a", "banana", true),
    ] {
        assert_eq!(
            glob(pattern.as_bytes(), text.as_bytes()),
            fits,
            "{pattern} against {text}"
        );
    }
}

/// The devbox showing `cert` besides its plain key, with `known_hosts`
/// holding `lines`.
fn certified_rig(cert: Certificate, lines: &str) -> Rig {
    let rig = Rig::new();
    rig.net
        .change(DEVBOX, PORT, |server| server.certificates = vec![cert]);
    std::fs::write(rig.known_hosts(), lines).unwrap();
    rig
}

/// An `@cert-authority` line trusting key 7 for `patterns`.
fn authority_line(patterns: &str) -> String {
    format!(
        "@cert-authority {patterns} {}\n",
        key(7).public_key().to_openssh().unwrap()
    )
}

#[tokio::test]
async fn a_host_certificate_from_a_trusted_authority_lets_the_login_in() {
    // `known_hosts` has no key for the devbox, only its authority.
    let rig = certified_rig(
        certificate(u64::MAX, for_devbox),
        &authority_line("[*.example]:2222"),
    );
    let conn = rig.dial("true").await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
}

#[tokio::test]
async fn a_host_certificate_for_another_host_is_refused() {
    let cert = certificate(u64::MAX, |builder| {
        builder
            .cert_type(CertType::Host)
            .unwrap()
            .valid_principal("other.example")
            .unwrap();
    });
    let rig = certified_rig(cert, &authority_line("[*.example]:2222"));
    let refused = reason(rig.dial("true").await);
    assert_eq!(
        refused,
        "the device's host certificate doesn't pass known_hosts' @cert-authority check"
    );
}

#[tokio::test]
async fn without_a_trusted_authority_the_plain_key_is_checked() {
    let lines = authority_line("*.other");
    let rig = certified_rig(certificate(u64::MAX, for_devbox), &lines);
    let refused = reason(rig.dial("true").await);
    assert!(refused.contains("isn't trusted"), "{refused}");

    let known = format!("{lines}{}", line(NAME, rig.host_key.public_key()));
    std::fs::write(rig.known_hosts(), known).unwrap();
    let conn = rig.dial("true").await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
}

#[tokio::test]
async fn a_device_with_only_rsa_host_keys_is_refused_with_a_reason() {
    let rig = Rig::new();
    rig.trust();
    rig.net.change(DEVBOX, PORT, |server| {
        server.host_key = PrivateKey::from(rsa_keypair());
    });
    let refused = reason(rig.dial("true").await);
    assert_eq!(
        refused,
        "the device offers only RSA host keys, which MaxHQ can't check on Windows yet"
    );
}
