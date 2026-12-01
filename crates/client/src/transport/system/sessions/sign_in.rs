// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Signing in: your agent's keys first, then your key files, as ssh does.
//! A key file behind a passphrase signs only through the agent, since the
//! app has nowhere to ask for a passphrase and keeping one is a risk. When
//! the device would take such a key, the refusal says to `ssh-add` it.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use russh::client::Handle;
use russh::keys::agent::client::{AgentClient, AgentStream};
use russh::keys::agent::AgentIdentity;
use russh::keys::ssh_encoding::base64::{Base64, Encoding};
use russh::keys::ssh_key::private::KeypairData;
use russh::keys::{HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKey};
use russh::Signer;
use tracing::debug;

use super::host_keys::Checker;
use super::rsa::{RsaKey, SignError};
use super::Plan;
use crate::transport::channel::ssh_failure;
use crate::transport::DialError;

/// Why a device that takes RSA keys only the old way gets none.
const ONLY_SHA1: &str =
    "the device takes RSA keys only with SHA-1 (ssh-rsa), which MaxHQ won't use";

/// A key file, as far as it opens.
pub(super) struct KeyFile {
    path: PathBuf,
    /// From the file, or from the `.pub` beside it.
    public: Option<PublicKey>,
    secret: Secret,
}

/// What a key file's private half is to this.
pub(super) enum Secret {
    /// Signs through russh.
    Plain(PrivateKey),
    /// Signs through ring.
    Rsa(RsaKey),
    /// Behind a passphrase, so only the agent can sign with it.
    Locked,
    /// In a form this can't use.
    Unreadable,
}

/// The key files that are there, in order.
pub(super) fn key_files(files: &[PathBuf]) -> Vec<KeyFile> {
    files.iter().filter_map(|path| key_file(path)).collect()
}

/// A key file, or none when neither it nor its `.pub` is there.
fn key_file(path: &Path) -> Option<KeyFile> {
    let (secret, public) = match std::fs::read_to_string(path) {
        Ok(text) => open(&text),
        Err(_) => (Secret::Unreadable, None),
    };
    let public = public.or_else(|| {
        let mut file = path.as_os_str().to_owned();
        file.push(".pub");
        russh::keys::load_public_key(PathBuf::from(file)).ok()
    });
    if matches!(secret, Secret::Unreadable) && public.is_none() {
        return None;
    }
    Some(KeyFile {
        path: path.to_owned(),
        public,
        secret,
    })
}

/// A key file's text as a secret, and its public half when the file has
/// it.
pub(super) fn open(text: &str) -> (Secret, Option<PublicKey>) {
    let rsa = |key: Option<RsaKey>| match key {
        Some(key) => {
            let public = key.public().clone();
            (Secret::Rsa(key), Some(public))
        }
        None => (Secret::Unreadable, None),
    };
    // russh reads neither of these without the `rsa` crate.
    if text.contains("-----BEGIN RSA PRIVATE KEY-----") {
        if text.contains("ENCRYPTED") {
            return (Secret::Locked, None);
        }
        return rsa(pem_body(text).and_then(|der| RsaKey::from_pkcs1(&der)));
    }
    if text.contains("-----BEGIN ENCRYPTED PRIVATE KEY-----") {
        return (Secret::Locked, None);
    }
    match russh::keys::decode_secret_key(text, None) {
        Ok(key) => match key.key_data() {
            KeypairData::Rsa(pair) => rsa(RsaKey::from_openssh(pair)),
            _ => {
                let public = key.public_key().clone();
                (Secret::Plain(key), Some(public))
            }
        },
        // An OpenSSH key file keeps its public half outside the
        // encryption.
        Err(russh::keys::Error::KeyIsEncrypted) => (
            Secret::Locked,
            PrivateKey::from_openssh(text)
                .ok()
                .map(|key| key.public_key().clone()),
        ),
        Err(_) if text.contains("-----BEGIN PRIVATE KEY-----") => {
            rsa(pem_body(text).and_then(|der| RsaKey::from_pkcs8(&der)))
        }
        Err(err) => {
            debug!(%err, "a key file doesn't open");
            (Secret::Unreadable, None)
        }
    }
}

/// The DER inside a PEM block, past headers such as `Proc-Type`.
fn pem_body(text: &str) -> Option<Vec<u8>> {
    let body: String = text
        .lines()
        .map(str::trim)
        .skip_while(|line| !line.starts_with("-----BEGIN "))
        .skip(1)
        .take_while(|line| !line.starts_with("-----END "))
        .filter(|line| !line.contains(':'))
        .collect();
    Base64::decode_vec(&body).ok()
}

/// An agent of either kind.
type Agent = AgentClient<Box<dyn AgentStream + Send + Unpin>>;

/// Reaches the agent at `path`: a named pipe on Windows, a socket on Unix.
async fn agent(path: &str) -> Result<Agent, russh::keys::Error> {
    #[cfg(windows)]
    let agent = AgentClient::connect_named_pipe(path).await?.dynamic();
    #[cfg(unix)]
    let agent = AgentClient::connect_uds(path).await?.dynamic();
    Ok(agent)
}

/// The host takes RSA signatures only with SHA-1.
struct OnlySha1;

/// The hash a key signs with on this host: none for a key that isn't RSA,
/// and SHA-512 or SHA-256 for one that is.
async fn rsa_hash(handle: &Handle<Checker>, key: &PublicKey) -> Result<Option<HashAlg>, OnlySha1> {
    if !key.algorithm().is_rsa() {
        return Ok(None);
    }
    match handle.best_supported_rsa_hash().await {
        Ok(Some(Some(hash))) => Ok(Some(hash)),
        Ok(Some(None)) => Err(OnlySha1),
        // A host that lists no signature algorithms is older than
        // OpenSSH 7.2 or doesn't say. Every OpenSSH since takes SHA-512.
        Ok(None) | Err(_) => Ok(Some(HashAlg::Sha512)),
    }
}

/// How the agent stood when sign-in ended.
#[derive(Clone, Copy, PartialEq, Eq)]
enum AgentState {
    /// Your config turns it off.
    Off,
    /// Nothing answered where it should be.
    Down,
    Up,
}

/// Signs in with the agent's keys and then the key files.
pub(super) async fn sign_in(handle: &mut Handle<Checker>, plan: &Plan) -> Result<(), DialError> {
    let files = key_files(&plan.key_files);
    let named: Vec<PublicKey> = files
        .iter()
        .filter_map(|file| file.public.clone())
        .collect();
    let is_named = |key: &PublicKey| named.iter().any(|file| file.key_data() == key.key_data());
    let mut offered: Vec<PublicKey> = Vec::new();
    let mut only_sha1 = false;
    let mut state = AgentState::Off;
    if let Some(path) = &plan.agent {
        state = AgentState::Down;
        match agent(path).await {
            Ok(mut agent) => {
                state = AgentState::Up;
                let identities = agent.request_identities().await.unwrap_or_else(|err| {
                    debug!(%err, "the SSH agent didn't list its keys");
                    Vec::new()
                });
                for identity in identities {
                    let AgentIdentity::PublicKey { key, .. } = identity else {
                        continue;
                    };
                    if plan.identities_only && !is_named(&key) {
                        continue;
                    }
                    let Ok(hash) = rsa_hash(handle, &key).await else {
                        only_sha1 = true;
                        continue;
                    };
                    offered.push(key.clone());
                    match handle
                        .authenticate_publickey_with(&plan.user, key, hash, &mut agent)
                        .await
                    {
                        Ok(result) if result.success() => return Ok(()),
                        Ok(_) => {}
                        Err(err) => debug!(%err, "the SSH agent didn't sign"),
                    }
                }
            }
            Err(err) => debug!(%err, "no SSH agent"),
        }
    }
    let was_offered =
        |key: &PublicKey| offered.iter().any(|seen| seen.key_data() == key.key_data());
    let mut locked = Vec::new();
    for file in files {
        if file.public.as_ref().is_some_and(was_offered) {
            continue;
        }
        match file.secret {
            Secret::Plain(private) => {
                let key = PrivateKeyWithHashAlg::new(Arc::new(private), None);
                match handle.authenticate_publickey(&plan.user, key).await {
                    Ok(result) if result.success() => return Ok(()),
                    Ok(_) => {}
                    Err(err) if handle.is_closed() => return Err(ssh_failure(&err)),
                    Err(err) => debug!(%err, "a key file didn't sign"),
                }
            }
            Secret::Rsa(mut key) => {
                let Ok(hash) = rsa_hash(handle, key.public()).await else {
                    only_sha1 = true;
                    continue;
                };
                let public = key.public().clone();
                match handle
                    .authenticate_publickey_with(&plan.user, public, hash, &mut key)
                    .await
                {
                    Ok(result) if result.success() => return Ok(()),
                    Ok(_) => {}
                    Err(_) if handle.is_closed() => {
                        return Err(DialError::down("the SSH connection closed"));
                    }
                    Err(err) => debug!(%err, "an RSA key file didn't sign"),
                }
            }
            Secret::Locked => locked.push((file.path, file.public)),
            Secret::Unreadable => {}
        }
    }
    if let Some(file) = wanted(handle, plan, &locked, &mut only_sha1).await {
        return Err(DialError::refused(passphrase(&file, state)));
    }
    Err(DialError::refused(if only_sha1 {
        ONLY_SHA1
    } else {
        "SSH sign-in was refused"
    }))
}

/// The first key file behind a passphrase the device would take, asked
/// without signing. A file whose public half isn't to hand can't be asked
/// about, so it's named when no other is.
async fn wanted(
    handle: &mut Handle<Checker>,
    plan: &Plan,
    locked: &[(PathBuf, Option<PublicKey>)],
    only_sha1: &mut bool,
) -> Option<PathBuf> {
    for (path, public) in locked {
        let Some(public) = public else {
            continue;
        };
        let Ok(hash) = rsa_hash(handle, public).await else {
            *only_sha1 = true;
            continue;
        };
        match handle
            .authenticate_publickey_with(&plan.user, public.clone(), hash, &mut Ask)
            .await
        {
            // Asked to sign, so the device would take it.
            Err(SignError::Refused(_)) => return Some(path.clone()),
            Err(SignError::Send(_)) => return None,
            Ok(_) => {}
        }
    }
    locked
        .iter()
        .find(|(_, public)| public.is_none())
        .map(|(path, _)| path.clone())
}

/// Asks whether the device takes a key and never signs: russh asks it to
/// sign only once the device has said it would take the key.
struct Ask;

impl Signer for Ask {
    type Error = SignError;

    async fn auth_sign(
        &mut self,
        _key: &AgentIdentity,
        _hash: Option<HashAlg>,
        _to_sign: Vec<u8>,
    ) -> Result<Vec<u8>, Self::Error> {
        Err(SignError::Refused("only asking"))
    }
}

/// Why a key file behind a passphrase didn't sign in.
fn passphrase(file: &Path, state: AgentState) -> String {
    let shown = typed(file);
    let add = if shown.contains(' ') {
        format!("ssh-add \"{shown}\"")
    } else {
        format!("ssh-add {shown}")
    };
    match state {
        AgentState::Up => {
            format!("{shown} has a passphrase, so add it to your SSH agent with {add}")
        }
        AgentState::Down => format!(
            "{shown} has a passphrase and no SSH agent is running, so start one and run {add}"
        ),
        AgentState::Off => format!(
            "{shown} has a passphrase and your SSH config turns the agent off for this host, so turn it on and run {add}"
        ),
    }
}

/// `file` as you'd type it into a shell. On Windows `ssh -G` gives
/// `~/.ssh/...` with forward slashes, so a filled-in path mixes both kinds
/// of separator, and the backslash alone reads as a Windows path.
fn typed(file: &Path) -> String {
    let shown = file.display().to_string();
    if cfg!(windows) {
        shown.replace('/', "\\")
    } else {
        shown
    }
}
