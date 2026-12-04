// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `maxd run --test-instance`: a throwaway `maxd` for the phone app in a
//! leased Simulator to pair with, so an agent can test the app's real
//! screens without reaching anyone's data.
//!
//! It keeps everything in the folder [`paths::DATA_ENV`] names, which must
//! be new or empty, sockets included. It listens for phones on loopback
//! alone, which a Simulator on the same machine reaches with no Local
//! Network prompt and nothing else does. It lets phones in through its own
//! `authorized_keys` in that folder, never `~/.ssh`. It runs none of the
//! device's watchers, pushes, links to other devices, updates or test
//! hosts, and the first phone that pairs may do everything.
//!
//! Once it listens it begins a pairing and writes its code to
//! [`CODE_FILE`] in the folder, which the lease reads and hands the agent.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Write};
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use maxhq_core::pair_code::PairCode;
use maxhq_core::paths;
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Device, DeviceSettings, KeepAwake};
use maxhq_protocol::netaccess::{NetworkAccess, NetworkAccessSettings, PhoneNetwork};
use maxhq_protocol::phones::{PhoneBookEntry, PhoneMac};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use tokio::sync::broadcast;
use zeroize::Zeroizing;

use crate::db::Db;
use crate::hub::Hub;
use crate::phones::Phones;

/// The flag after `maxd run`.
pub const FLAG: &str = "--test-instance";

/// The file in the data folder that holds the pairing code.
pub const CODE_FILE: &str = "pair-code";

/// The file in the data folder that lets paired phones in.
pub const KEYS_FILE: &str = "authorized_keys";

/// The name the instance gives its device, so its screens say what it is.
pub const NAME: &str = "Test MaxHQ";

/// Which `maxd` this is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Instance {
    /// The device's own, which its service runs.
    Service,
    /// A throwaway one for a test phone.
    Test,
}

impl Instance {
    /// Whether this is a throwaway test instance.
    pub fn test(self) -> bool {
        self == Self::Test
    }
}

/// The data folder a test instance runs in: [`paths::DATA_ENV`], which has
/// to be set and name a folder that's new or empty. Its socket goes there
/// too, so [`paths::SOCKET_ENV`] mustn't move it.
pub fn data_dir() -> Result<PathBuf, String> {
    data_dir_from(
        std::env::var_os(paths::DATA_ENV).map(PathBuf::from),
        std::env::var_os(paths::SOCKET_ENV),
    )
}

fn data_dir_from(set: Option<PathBuf>, socket: Option<OsString>) -> Result<PathBuf, String> {
    if socket.is_some_and(|socket| !socket.is_empty()) {
        return Err(format!(
            "maxd run {FLAG} keeps its socket in its data folder, so leave {} unset",
            paths::SOCKET_ENV
        ));
    }
    let Some(dir) = set.filter(|dir| !dir.as_os_str().is_empty()) else {
        return Err(format!(
            "maxd run {FLAG} needs {} set to a new or empty folder",
            paths::DATA_ENV
        ));
    };
    match fs::read_dir(&dir).map(|mut entries| entries.next().is_none()) {
        Ok(true) => Ok(dir),
        Ok(false) => Err(format!(
            "{} isn't empty. A test instance starts in a new or empty folder.",
            dir.display()
        )),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(dir),
        Err(err) => Err(format!("couldn't read {}: {err}", dir.display())),
    }
}

/// Where a test instance listens for phones.
pub fn loopback() -> Vec<IpAddr> {
    vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]
}

/// A loopback port nothing holds now.
pub fn free_port() -> io::Result<u16> {
    Ok(std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
        .local_addr()?
        .port())
}

/// A test instance's settings: network access on at `port`, and the
/// machine left to sleep as it likes.
pub fn settings(device: &Device, port: u16) -> DeviceSettings {
    DeviceSettings {
        network: NetworkAccessSettings { on: true, port },
        keep_awake: KeepAwake::Off,
        ..crate::hub::default_settings(device)
    }
}

/// Stores `settings` and publishes them, before the session manager reads
/// them back at its start.
pub fn keep_settings(hub: &Hub, db: &Db, settings: DeviceSettings) -> Result<(), String> {
    db.set_device_settings(&settings)
        .map_err(|err| format!("couldn't store the test instance's settings: {err}"))?;
    hub.apply([Change::Upsert {
        value: Entity::DeviceSettings(settings),
    }]);
    Ok(())
}

/// Waits until network access listens, begins a pairing for it, and writes
/// the code to [`CODE_FILE`] in `data`.
pub async fn write_code_when_listening(
    hub: Hub,
    phones: Phones,
    data: PathBuf,
) -> Result<(), String> {
    let state = listening(&hub).await?;
    let code = code(&hub, &phones, &state)?;
    write_private(&data.join(CODE_FILE), &code)
        .map_err(|err| format!("couldn't write the pairing code: {err}"))
}

/// Network access once it listens with a certificate, or the problem that
/// keeps it from listening.
async fn listening(hub: &Hub) -> Result<NetworkAccess, String> {
    let key = EntityKey::NetworkAccess(hub.device().id);
    let mut deltas = hub.subscribe(None).deltas;
    loop {
        if let Some(Entity::NetworkAccess(state)) = hub.get(&key) {
            if !state.hosts.is_empty() && state.pin.is_some() {
                return Ok(state);
            }
            if let Some(problem) = state.problem {
                return Err(problem);
            }
        }
        match deltas.recv().await {
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
            Err(broadcast::error::RecvError::Closed) => {
                return Err("maxd stopped before network access listened".to_owned());
            }
        }
    }
}

/// Begins a pairing through network access as it stands, and gives its
/// code.
fn code(hub: &Hub, phones: &Phones, state: &NetworkAccess) -> Result<Zeroizing<String>, String> {
    let me = hub.device();
    let network = PhoneNetwork {
        hosts: state.hosts.clone(),
        port: state.port,
        pin: state
            .pin
            .clone()
            .ok_or("network access has no certificate yet")?,
        code: None,
    };
    let book = vec![PhoneBookEntry {
        device: me.id,
        name: me.name.clone(),
        routes: Vec::new(),
        host_key: String::new(),
        network: Some(network.clone()),
    }];
    let mac = PhoneMac {
        device: me.id,
        name: me.name.clone(),
    };
    let (pair, seed) = match phones.begin(book, Some(mac)) {
        ActionOutcome::PhonePair { pair, seed, .. } => (pair, seed),
        ActionOutcome::Refused { reason } => return Err(reason),
        other => return Err(format!("the pairing didn't begin: {other:?}")),
    };
    let seed = Zeroizing::new(
        STANDARD
            .decode(seed.expose())
            .map_err(|_| "the pairing key isn't base64")?,
    );
    let seed: [u8; 32] = seed
        .as_slice()
        .try_into()
        .map_err(|_| "the pairing key isn't 32 bytes")?;
    PairCode {
        pair,
        seed: Zeroizing::new(seed),
        device: me.id,
        host_key: String::new(),
        routes: Vec::new(),
        network: Some(network),
    }
    .encode()
}

/// Writes `text` to `path` through a file only its owner can read, then
/// moves it into place, so a reader never sees half of it.
fn write_private(path: &Path, text: &str) -> io::Result<()> {
    let temporary = path.with_extension(format!("{}.new", uuid::Uuid::now_v7().simple()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    let written = maxhq_os::fsmode::set_open_mode(&mut options, 0o600)
        .open(&temporary)
        .and_then(|mut file| file.write_all(text.as_bytes()))
        .and_then(|()| fs::rename(&temporary, path));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}

#[cfg(test)]
mod tests;
