// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Key files and the agent: RSA keys in each file form ssh writes, which
//! ring signs with, keys behind a passphrase, and the agent that signs for
//! them.

use ring::signature::{
    RsaPublicKeyComponents, RSA_PKCS1_2048_8192_SHA256, RSA_PKCS1_2048_8192_SHA512,
};
use russh::keys::agent::client::AgentClient;
use russh::keys::agent::AgentIdentity;
use russh::keys::ssh_encoding::base64::{Base64, Encoding};
use russh::keys::ssh_key::private::{RsaKeypair, RsaPrivateKey};
use russh::keys::ssh_key::public::{KeyData, RsaPublicKey};
use russh::keys::ssh_key::{Cipher, Kdf, Mpint};
use russh::keys::HashAlg;
use russh::Signer;

use super::*;
use crate::transport::system::sessions::rsa::RsaKey;
use crate::transport::system::sessions::sign_in::{open, Secret};

// A throwaway 2048-bit RSA key made for these tests and nothing else, as
// hex: ring can't make RSA keys, and the `rsa` crate is left out.
const N: &str = concat!(
    "baee012152566dbc34250c0ff7810b7a7ab209b3650dcea15ce726d94b58706c",
    "e2e91aa500a4538cc9baf966298fa3185fed40f73251e37480cf5a0e67e9fddd",
    "f55d3483453e040ad88cd22784a686179af95e120f3fdf8501e99be6ec4e090b",
    "02e7fc43780d47350fb819266ff1edc74b9adc4a049ffcf26fd99dd107e2d3bb",
    "7ccdd6ea6a8c06f81a4f9774a27889e1459a61c48fe55ea44d430639e53ad237",
    "7ef03dfe8914dbfd22f163ab1e23a73b4ad0ce9bb0931a62e1fd68f407711029",
    "7e5f88b3b8f89c8db02c30186efaf38d288530a6a0832cd01584c15161aed89b",
    "287e5159a198036e6ca2412880faa63a81cfed0f231e7e385ee5a1d513733289",
);

const D: &str = concat!(
    "aefa899e4a77d302c08109588ce383fe238a32e075b0c602707783fb15b7748d",
    "c89e51adb0fb21a681537f8fad49e26eb7a4dc12494d3430633f35da945509a9",
    "d2bb6ba391966aac48671175a28b4aac200a5b8f662cf12b8d4dc2fd17a83878",
    "d1409cf7ff11d6dd0998d81a0de216255f5557ee058449801b49469c5bd86d3e",
    "d238fc74f0db6e0b83b06d04e7a63e7c039d245a44ca9681f179757ba1bcf3b1",
    "5ab7ad1e257640ac9ecad3da47b80b894c28ec63e5e157909c5ab30aa57f4ff3",
    "52109f5a2c60035e8109ee0bbe7f008259c0dafd564a3a21de1d19fc83b951fd",
    "a67dffdd71db022d7d9c6cd23c8c5f78d1646e6dab9c5d9b892e3da908fb894d",
);

const P: &str = concat!(
    "e9913c581a9f49323b2369e1a44912def852febcfda16adb224c55cac5b70088",
    "8109738aa6d4575f5811e63b8c8b755fef3254c1f4604c4499cb9a90b9321231",
    "108a1ae7b301b27ba738b1779e2fd5d4eb4dc6794f79ece5ad99346c0a316364",
    "2140aaf4f249ba714688f9aa3784a701ac97773105f9e05fff348d5bc79661fb",
);

const Q: &str = concat!(
    "cce214a2c1b20831b3e846c6013d4a170533d2f391d3ef86f37504a1c94fa8be",
    "cd30aeba657d9d366470eb808125bdc468621eacfed70a1591b45c49ec5e7125",
    "7387b26e4dac1a2750c3200fb7fd824ed74b6f022ef50ad5bc72bce85b19b321",
    "2f53f50e6d1caf55576e9e805d12477e3bfde28f9734f1ce58d50f62c3831a4b",
);

const DP: &str = concat!(
    "4fd9641ce6b50fec0945b91bf7f3376d5ccddae2b77ee8ae13d2aefdcc8c1cb5",
    "8e0fb21d739d626569116d796c39fd1d9803c7f02ae085126ad5ad78cea76c8a",
    "b391d352e4e2aea7116b1358c68ea9f6c99ee43c72cc470dda4467248c7387fc",
    "22561e5bf13cfd6d5e64d39dbaaf31fd238900a994d6713bc05eb1f8ef89dce3",
);

const DQ: &str = concat!(
    "c788bef42b94096aee7d9ebfa3e15ed0c09e522a28b1b12b4adb8221567fa026",
    "028c10ff336c7cb9c6643ad731efe1baf0b5ee8e28baa0f594ab84ddf1b7a096",
    "0ac7f33c7da4c8ebd539d375bb88c769a53fafe2fe7c638af936fd4785c1a7b4",
    "fff4d24ab4752545061b937e0c268b3e238b052536ebb73b71443ef1bedb65b5",
);

const QINV: &str = concat!(
    "3db54b06b36076dfe9c7b0aed792d0c95b5e2b17809ab526a997f2fcfd8655e5",
    "30fe0728884b988286d4efd50c12b023aac0154142d3d6c10604a565e7fbe334",
    "f41bb662012f27348af66853505e2e23ad3d79a78cdc77496da3f1b360aade76",
    "1ce3afe2fdadfa7b446b7ff8af3cb09d6730b36cdb7ba51a303d2a7b6f0694ec",
);

/// The public exponent, 65537.
const E: &str = "010001";

fn hex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap())
        .collect()
}

/// The test RSA key as ssh-key holds it.
pub(super) fn rsa_keypair() -> RsaKeypair {
    let mpint = |text: &str| Mpint::from_positive_bytes(&hex(text));
    RsaKeypair::new(
        RsaPublicKey::new(mpint(E), mpint(N)).unwrap(),
        RsaPrivateKey::new(mpint(D), mpint(QINV), mpint(P), mpint(Q)).unwrap(),
    )
    .unwrap()
}

/// The test RSA key's public half.
pub(super) fn rsa_public() -> PublicKey {
    PublicKey::from(KeyData::Rsa(rsa_keypair().public().clone()))
}

/// The test RSA key in an OpenSSH key file.
fn openssh_rsa() -> String {
    PrivateKey::from(rsa_keypair())
        .to_openssh(LineEnding::LF)
        .unwrap()
        .as_str()
        .to_owned()
}

/// A DER element.
fn der(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    let len = body.len();
    match u8::try_from(len) {
        Ok(short) if short < 0x80 => out.push(short),
        Ok(byte) => out.extend([0x81, byte]),
        Err(_) => out.extend([0x82, (len >> 8) as u8, len as u8]),
    }
    out.extend_from_slice(body);
    out
}

/// A positive DER integer from its big-endian bytes.
fn integer(bytes: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    if bytes.first().is_none_or(|first| first & 0x80 != 0) {
        body.push(0);
    }
    body.extend_from_slice(bytes);
    der(0x02, &body)
}

/// The test RSA key as PKCS#1 `RSAPrivateKey` DER.
fn pkcs1() -> Vec<u8> {
    let mut body = integer(&[]);
    for part in [N, E, D, P, Q, DP, DQ, QINV] {
        body.extend(integer(&hex(part)));
    }
    der(0x30, &body)
}

/// The test RSA key as PKCS#8 `PrivateKeyInfo` DER.
fn pkcs8() -> Vec<u8> {
    // rsaEncryption, with its NULL parameters.
    let algorithm = der(0x30, &hex("06092a864886f70d0101010500"));
    der(
        0x30,
        &[integer(&[]), algorithm, der(0x04, &pkcs1())].concat(),
    )
}

/// `der` in a PEM block under `label`, with `headers` before it.
fn pem(label: &str, headers: &str, der: &[u8]) -> String {
    let body = Base64::encode_string(der);
    let lines: Vec<&str> = body
        .as_bytes()
        .chunks(64)
        .map(|chunk| std::str::from_utf8(chunk).unwrap())
        .collect();
    format!(
        "-----BEGIN {label}-----\n{headers}{}\n-----END {label}-----\n",
        lines.join("\n")
    )
}

/// Each signature `key` makes over `message`: its algorithm name and its
/// bytes, from the agent-style answer russh sends on.
async fn sign(
    key: &mut RsaKey,
    hash: Option<HashAlg>,
    message: &[u8],
) -> Option<(String, Vec<u8>)> {
    let identity = AgentIdentity::PublicKey {
        key: key.public().clone(),
        comment: String::new(),
    };
    let signed = key
        .auth_sign(&identity, hash, message.to_vec())
        .await
        .ok()?;
    let mut rest = signed.strip_prefix(message).unwrap();
    let mut blob = field(&mut rest);
    assert!(rest.is_empty());
    let name = String::from_utf8(field(&mut blob).to_vec()).unwrap();
    let signature = field(&mut blob).to_vec();
    assert!(blob.is_empty());
    Some((name, signature))
}

/// The SSH string at the start of `bytes`, which it moves past.
fn field<'a>(bytes: &mut &'a [u8]) -> &'a [u8] {
    let len = u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize;
    let (field, rest) = bytes[4..].split_at(len);
    *bytes = rest;
    field
}

#[test]
fn an_rsa_key_opens_from_each_file_form_ssh_writes() {
    let forms = [
        openssh_rsa(),
        pem("RSA PRIVATE KEY", "", &pkcs1()),
        pem("PRIVATE KEY", "", &pkcs8()),
    ];
    for text in &forms {
        let (secret, public) = open(text);
        let Secret::Rsa(key) = secret else {
            panic!("an RSA key file didn't open as one");
        };
        assert_eq!(key.public().key_data(), rsa_public().key_data());
        assert_eq!(public.unwrap().key_data(), rsa_public().key_data());
    }
}

#[test]
fn key_files_behind_a_passphrase_are_locked() {
    let headers =
        "Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00000000000000000000000000000000\n\n";
    let (secret, _) = open(&pem("RSA PRIVATE KEY", headers, &pkcs1()));
    assert!(matches!(secret, Secret::Locked));
    let (secret, _) = open(&pem("ENCRYPTED PRIVATE KEY", "", &pkcs8()));
    assert!(matches!(secret, Secret::Locked));

    // An OpenSSH one keeps its public half where it can be read.
    let (secret, public) = open(&locked(&key(3)));
    assert!(matches!(secret, Secret::Locked));
    assert_eq!(public.unwrap().key_data(), key(3).public_key().key_data());

    let (secret, public) = open("not a key");
    assert!(matches!(secret, Secret::Unreadable));
    assert!(public.is_none());
}

#[tokio::test]
async fn an_rsa_key_signs_with_sha2_and_never_sha1() {
    let message = b"the session's exchange hash and request";
    let public = RsaPublicKeyComponents {
        n: hex(N),
        e: hex(E),
    };
    let mut from_openssh = RsaKey::from_openssh(&rsa_keypair()).unwrap();
    let mut from_pkcs1 = RsaKey::from_pkcs1(&pkcs1()).unwrap();
    let mut from_pkcs8 = RsaKey::from_pkcs8(&pkcs8()).unwrap();
    for (hash, name, check) in [
        (HashAlg::Sha512, "rsa-sha2-512", &RSA_PKCS1_2048_8192_SHA512),
        (HashAlg::Sha256, "rsa-sha2-256", &RSA_PKCS1_2048_8192_SHA256),
    ] {
        let (named, signature) = sign(&mut from_openssh, Some(hash), message).await.unwrap();
        assert_eq!(named, name);
        public.verify(check, message, &signature).unwrap();
        // PKCS#1 v1.5 signatures are the same each time, so the exponents
        // worked out for an OpenSSH file are the ones the others keep.
        for other in [&mut from_pkcs1, &mut from_pkcs8] {
            let (_, again) = sign(other, Some(hash), message).await.unwrap();
            assert_eq!(again, signature);
        }
    }
    assert!(sign(&mut from_openssh, None, message).await.is_none());
    assert!(sign(&mut from_openssh, Some(HashAlg::Sha512), message)
        .await
        .is_some());
}

/// The devbox, taking only the test RSA key and listing `keys` as the
/// signature algorithms it takes.
fn rsa_rig(keys: Vec<Algorithm>) -> (Rig, SshConfig) {
    let rig = Rig::new();
    rig.trust();
    rig.write("id_rsa", &openssh_rsa());
    rig.net.change(DEVBOX, PORT, |server| {
        server.allowed = rsa_public();
        server.keys = keys;
    });
    let config = SshConfig {
        identity_files: vec!["~/id_rsa".into()],
        ..Rig::config("true")
    };
    (rig, config)
}

#[tokio::test]
async fn an_rsa_key_file_is_offered_with_sha2() {
    let (rig, config) = rsa_rig(vec![
        Algorithm::Ed25519,
        Algorithm::Rsa {
            hash: Some(HashAlg::Sha512),
        },
        Algorithm::Rsa {
            hash: Some(HashAlg::Sha256),
        },
    ]);
    // The server takes the key and asks for its signature. It can't check
    // an RSA signature itself, since russh needs the `rsa` crate for that,
    // so the signature is checked against ring above and refused here.
    let refused = reason(rig.dial_with(&config).await);
    assert_eq!(refused, "SSH sign-in was refused");
    let offers = rig.net.offers();
    assert_eq!(offers.len(), 1, "{offers:?}");
    assert_eq!(
        offers[0].0,
        Algorithm::Rsa {
            hash: Some(HashAlg::Sha512)
        }
    );
    assert_eq!(offers[0].1.key_data(), rsa_public().key_data());
}

#[tokio::test]
async fn an_rsa_key_isnt_offered_to_a_server_that_takes_only_sha1() {
    let (rig, config) = rsa_rig(vec![Algorithm::Ed25519, Algorithm::Rsa { hash: None }]);
    let refused = reason(rig.dial_with(&config).await);
    assert_eq!(
        refused,
        "the device takes RSA keys only with SHA-1 (ssh-rsa), which MaxHQ won't use"
    );
    assert!(rig.net.offers().is_empty());
}

/// `key` in an OpenSSH key file behind the passphrase `pw`.
fn locked(key: &PrivateKey) -> String {
    let kdf = Kdf::Bcrypt {
        salt: vec![7; 16],
        rounds: 1,
    };
    key.encrypt_with(Cipher::Aes256Ctr, kdf, 1, "pw")
        .unwrap()
        .to_openssh(LineEnding::LF)
        .unwrap()
        .as_str()
        .to_owned()
}

/// The devbox, taking key 3, which is in `~/id_ed25519` behind a
/// passphrase.
fn locked_rig() -> Rig {
    let rig = Rig::new();
    rig.trust();
    rig.write("id_ed25519", &locked(&key(3)));
    rig.net.change(DEVBOX, PORT, |server| {
        server.allowed = key(3).public_key().clone();
    });
    rig
}

#[tokio::test]
async fn a_locked_key_with_no_agent_says_to_start_one() {
    let rig = locked_rig();
    let refused = reason(rig.dial("true").await);
    let file = rig.dir.join("id_ed25519").display().to_string();
    assert!(
        refused.starts_with(&format!(
            "{file} has a passphrase and no SSH agent is running"
        )),
        "{refused}"
    );
    assert!(refused.ends_with(&format!("ssh-add {file}")), "{refused}");
}

#[tokio::test]
async fn a_locked_key_with_the_agent_off_says_to_turn_it_on() {
    let rig = locked_rig();
    let config = SshConfig {
        identity_agent: Some("none".into()),
        ..Rig::config("true")
    };
    let refused = reason(rig.dial_with(&config).await);
    assert!(
        refused.contains("your SSH config turns the agent off for this host"),
        "{refused}"
    );
}

#[tokio::test]
async fn a_locked_key_the_agent_doesnt_hold_says_to_add_it() {
    let mut rig = locked_rig();
    let agent = start_agent(&rig.dir, &[key(2)]).await;
    rig.use_agent(agent);
    let refused = reason(rig.dial("true").await);
    let file = rig.dir.join("id_ed25519").display().to_string();
    assert_eq!(
        refused,
        format!("{file} has a passphrase, so add it to your SSH agent with ssh-add {file}")
    );
}

#[tokio::test]
async fn a_locked_key_signs_in_through_the_agent() {
    let mut rig = locked_rig();
    let agent = start_agent(&rig.dir, &[key(2), key(3)]).await;
    rig.use_agent(agent);
    let config = SshConfig {
        identities_only: true,
        ..Rig::config("true")
    };
    let conn = rig.dial_with(&config).await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
    // `IdentitiesOnly` kept the agent's other key back.
    let offered: Vec<_> = rig.net.offers().into_iter().map(|(_, key)| key).collect();
    assert_eq!(offered, vec![key(3).public_key().clone()]);
}

#[tokio::test]
async fn a_locked_key_the_server_doesnt_take_isnt_named() {
    let rig = locked_rig();
    rig.net.change(DEVBOX, PORT, |server| {
        server.allowed = key(2).public_key().clone();
    });
    let refused = reason(rig.dial("true").await);
    assert_eq!(refused, "SSH sign-in was refused");
}

/// Starts an agent holding `keys` and returns where it listens.
async fn start_agent(dir: &Path, keys: &[PrivateKey]) -> String {
    let path = listen_agent(dir);
    #[cfg(unix)]
    let mut client = AgentClient::connect_uds(&path).await.unwrap();
    #[cfg(windows)]
    let mut client = AgentClient::connect_named_pipe(&path).await.unwrap();
    for key in keys {
        client.add_identity(key, &[]).await.unwrap();
    }
    path
}

#[cfg(unix)]
fn listen_agent(dir: &Path) -> String {
    let path = dir.join("agent");
    let listener = tokio::net::UnixListener::bind(&path).unwrap();
    let accepted = futures::stream::unfold(listener, |listener| async move {
        let stream = listener.accept().await.map(|(stream, _)| stream);
        Some((stream, listener))
    });
    tokio::spawn(russh::keys::agent::server::serve(Box::pin(accepted), ()));
    path.to_string_lossy().into_owned()
}

#[cfg(windows)]
fn listen_agent(_dir: &Path) -> String {
    use tokio::net::windows::named_pipe::ServerOptions;

    let name = format!(r"\\.\pipe\maxhq-test-agent-{:x}", fastrand::u64(..));
    let first = ServerOptions::new()
        .first_pipe_instance(true)
        .create(&name)
        .unwrap();
    let pipe = name.clone();
    let accepted = futures::stream::unfold(Some(first), move |server| {
        let pipe = pipe.clone();
        async move {
            let server = server?;
            // The next one is there before this one is taken, so a client
            // never finds the pipe busy.
            let next = ServerOptions::new().create(&pipe).ok();
            let connected = server.connect().await.map(|()| server);
            Some((connected, next))
        }
    });
    tokio::spawn(russh::keys::agent::server::serve(Box::pin(accepted), ()));
    name
}
