// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Counts how many people use MaxHQ, for those who said yes when it asked.
//!
//! On a day you use the app it sends the server in this repo's `counter/`
//! one [`Use`], which adds one to that day's totals. The message has no ID,
//! so two of them can't be told to come from the same device. Nothing is
//! sent, and nobody hears that the question was asked, until you say yes.
//! The site's Privacy page lists what a message says, so nothing may change
//! here without changing there.
//!
//! The rule for anything added here: it says that someone uses MaxHQ, never
//! how. No agents, models, projects, features or settings, not even as a
//! number.
//!
//! Only the apps count. `maxd` doesn't have this code, since a server or a
//! container isn't a person.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, MutexGuard};
use std::time::{Duration, Instant};

use jiff::civil::Date;
use jiff::tz::TimeZone;
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{Mutex, Notify};
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::rustls::{ClientConfig, RootCertStore};
use tokio_rustls::TlsConnector;
use url::Url;

use crate::registry::{Registry, RegistryError};

/// The setting your answer and the last message are kept under.
const SETTING: &str = "counting";

/// Where messages go: the counter's address, which the release build is
/// given. A build without one, such as yours from source, never counts.
const COUNTER: Option<&str> = if cfg!(debug_assertions) {
    None
} else {
    option_env!("MAXHQ_COUNTER_URL")
};

/// The variables that turn counting off on a computer, whatever anyone
/// answers there: MaxHQ's own, and the one many tools share.
const OFF_VARIABLES: [&str; 2] = ["MAXHQ_NO_COUNTING", "DO_NOT_TRACK"];

/// How long a message may take.
const TIMEOUT: Duration = Duration::from_secs(10);

/// The least time between two tries on a day the counter can't be reached.
/// A try comes only with the app coming to the front, never from a timer.
const BETWEEN_TRIES: Duration = Duration::from_secs(60 * 60);

/// How many days after its first message a device counts as one that stayed.
const STAYED_AFTER: u64 = 30;

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

/// The kind of system this build is for.
const SYSTEM: &str = if cfg!(target_os = "macos") {
    "mac"
} else if cfg!(target_os = "windows") {
    "windows"
} else if cfg!(target_os = "ios") {
    "ios"
} else if cfg!(target_os = "android") {
    "android"
} else {
    "linux"
};

/// The whole message.
#[derive(Serialize)]
struct Use<'a> {
    system: &'a str,
    version: &'a str,
    /// Whether it's the first one this week, which starts on Monday.
    week: bool,
    /// Whether it's the first one this month.
    month: bool,
    /// Whether it's the first one ever.
    first: bool,
    /// Whether it's the first one since 30 days have passed after the very
    /// first. Next to `first`, it tells how many people keep the app. Each is
    /// true once at most, so neither can follow a device.
    stayed: bool,
}

/// A message that left this device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Counted {
    /// When it left.
    pub at: Timestamp,
    /// All it said, word for word.
    pub message: String,
}

/// What the app keeps on the device.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    /// What you answered, or None until you do.
    allowed: Option<bool>,
    last: Option<Counted>,
    /// The day of the first message, as its first moment in UTC, while a
    /// message still has to say you stayed. It goes once one did or you say
    /// no, and only the very first message sets it, so none says it twice.
    first_day: Option<Timestamp>,
}

impl Kept {
    /// The message to send at `now`.
    fn message(&self, now: Timestamp) -> String {
        let today = day(now);
        let last = self.last.as_ref().map(|last| day(last.at));
        let week = |day: Date| {
            let week = day.iso_week_date();
            (week.year(), week.week())
        };
        let what = Use {
            system: SYSTEM,
            version: env!("CARGO_PKG_VERSION"),
            week: last.is_none_or(|last| week(last) != week(today)),
            month: last.is_none_or(|last| last.first_of_month() != today.first_of_month()),
            first: last.is_none(),
            stayed: self.stayed(now),
        };
        serde_json::to_string(&what).expect("words and flags are always JSON")
    }

    /// Whether the message at `now` is the one that says you stayed.
    fn stayed(&self, now: Timestamp) -> bool {
        self.first_day
            .is_some_and(|first| now.0 / DAY_MS >= first.0 / DAY_MS + STAYED_AFTER)
    }

    /// What's kept once `message` left at `now`.
    fn after(self, now: Timestamp, message: String) -> Self {
        let first_day = match self.last {
            None => Some(Timestamp(now.0 - now.0 % DAY_MS)),
            Some(_) if self.stayed(now) => None,
            Some(_) => self.first_day,
        };
        Self {
            last: Some(Counted { at: now, message }),
            first_day,
            ..self
        }
    }
}

/// Why this copy of the app never counts, whatever you answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NoCounting {
    /// It was built without a counter to send to.
    Build,
    /// An environment variable turned it off.
    Variable {
        /// Which one.
        name: String,
    },
}

/// Where counting stands, as the question and Settings show it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct Counting {
    /// What you answered, or None until you do.
    pub allowed: Option<bool>,
    /// Why this copy never counts, if it doesn't.
    pub off: Option<NoCounting>,
    /// The last message that left this device.
    pub last: Option<Counted>,
    /// The message a yes would send now, word for word.
    pub message: String,
}

/// The counter's address.
#[derive(Debug, PartialEq, Eq)]
struct Address {
    host: String,
    port: u16,
    path: String,
}

impl Address {
    /// Reads an `https` address. None for any other.
    fn read(text: &str) -> Option<Self> {
        let url = Url::parse(text).ok()?;
        if url.scheme() != "https" {
            return None;
        }
        Some(Self {
            host: url.host_str()?.to_owned(),
            port: url.port_or_known_default()?,
            path: url.path().to_owned(),
        })
    }

    /// `message` as the request that carries it. It has no header that says
    /// more than the message does, such as a user agent or a language,
    /// which an HTTP library would add.
    fn request(&self, message: &str) -> String {
        format!(
            "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{message}",
            self.path,
            self.host,
            message.len()
        )
    }
}

/// Sends the messages.
pub struct Counter {
    /// Where to, or why this copy never counts.
    to: Result<Address, NoCounting>,
    /// The authorities that vouch for the counter's certificate.
    roots: fn() -> RootCertStore,
    /// Whether you said no since the app started, which holds even when the
    /// answer couldn't be saved.
    refused: AtomicBool,
    /// Tells a message on its way that you said no.
    stop: Notify,
    /// When it last tried, held while it does, so a day counts once.
    tried: Mutex<Option<Instant>>,
}

impl Default for Counter {
    /// The counter this build was given.
    fn default() -> Self {
        Self::new(COUNTER, |name| std::env::var(name).ok(), mozilla_roots)
    }
}

impl Counter {
    fn new(
        address: Option<&str>,
        variable: impl Fn(&str) -> Option<String>,
        roots: fn() -> RootCertStore,
    ) -> Self {
        let off = OFF_VARIABLES
            .into_iter()
            .find(|name| variable(name).is_some_and(|value| turns_off(&value)));
        let to = match off {
            Some(name) => Err(NoCounting::Variable { name: name.into() }),
            None => address.and_then(Address::read).ok_or(NoCounting::Build),
        };
        Self {
            to,
            roots,
            refused: AtomicBool::new(false),
            stop: Notify::new(),
            tried: Mutex::new(None),
        }
    }

    /// Where counting stands at `now`.
    pub fn state(&self, registry: &Registry, now: Timestamp) -> Result<Counting, RegistryError> {
        let kept = kept(registry)?;
        Ok(Counting {
            allowed: kept.allowed,
            off: self.to.as_ref().err().cloned(),
            message: kept.message(now),
            last: kept.last,
        })
    }

    /// Saves your answer. A no also stops a message on its way and forgets
    /// the first day.
    pub fn allow(&self, registry: &Registry, allowed: bool) -> Result<(), RegistryError> {
        self.refused.store(!allowed, Ordering::SeqCst);
        if !allowed {
            self.stop.notify_waiters();
        }
        let mut kept = kept(registry)?;
        kept.allowed = Some(allowed);
        if !allowed {
            kept.first_day = None;
        }
        registry.set_setting(SETTING, &kept)
    }

    /// Counts today, when you allowed it and it hasn't been counted yet. An
    /// app calls it as it comes to the front. What goes wrong is kept to the
    /// log, since there's nothing for you to do about it.
    pub async fn count<'a>(&self, registry: impl Fn() -> MutexGuard<'a, Registry>, now: Timestamp) {
        let Ok(address) = &self.to else { return };
        // One at a time. The one that runs already counts the day.
        let Ok(mut tried) = self.tried.try_lock() else {
            return;
        };
        let stopped = self.stop.notified();
        tokio::pin!(stopped);
        // Hears a no from here on, before it reads the answer.
        stopped.as_mut().enable();
        if !self.due(&registry(), now) || tried.is_some_and(|at| at.elapsed() < BETWEEN_TRIES) {
            return;
        }
        *tried = Some(Instant::now());
        let sending = tokio::time::timeout(
            TIMEOUT,
            self.send(address, || self.leaving(&registry(), now)),
        );
        let sent = tokio::select! {
            biased;
            () = stopped => return,
            sent = sending => sent,
        };
        if let Err(why) = sent.unwrap_or_else(|_| Err("it took too long".into())) {
            tracing::debug!(why, "today wasn't counted");
        }
    }

    /// Whether today still has a message to send.
    fn due(&self, registry: &Registry, now: Timestamp) -> bool {
        !self.refused.load(Ordering::SeqCst)
            && kept(registry).is_ok_and(|kept| {
                kept.allowed == Some(true) && kept.last.is_none_or(|last| day(last.at) != day(now))
            })
    }

    /// The message about to leave, written down first, so Settings shows it
    /// and the day never counts twice, however the sending ends. None when
    /// it isn't due any more.
    fn leaving(&self, registry: &Registry, now: Timestamp) -> Option<String> {
        if !self.due(registry, now) {
            return None;
        }
        let kept = kept(registry).ok()?;
        let message = kept.message(now);
        registry
            .set_setting(SETTING, &kept.after(now, message.clone()))
            .ok()?;
        Some(message)
    }

    /// Connects to the counter, then sends what `leaving` gives.
    async fn send(
        &self,
        to: &Address,
        leaving: impl FnOnce() -> Option<String>,
    ) -> Result<(), String> {
        // Set up anew for each message: a TLS session it could resume would
        // tell the counter that two messages came from one device.
        let provider = Arc::new(tokio_rustls::rustls::crypto::ring::default_provider());
        let config = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|err| err.to_string())?
            .with_root_certificates((self.roots)())
            .with_no_client_auth();
        let name = ServerName::try_from(to.host.clone()).map_err(|err| err.to_string())?;
        let tcp = TcpStream::connect((to.host.as_str(), to.port))
            .await
            .map_err(|err| err.to_string())?;
        let mut tls = TlsConnector::from(Arc::new(config))
            .connect(name, tcp)
            .await
            .map_err(|err| err.to_string())?;
        let Some(message) = leaving() else {
            return Ok(());
        };
        tls.write_all(to.request(&message).as_bytes())
            .await
            .map_err(|err| err.to_string())?;
        tls.flush().await.map_err(|err| err.to_string())?;
        // Hanging up before the answer could drop the message. What it says
        // changes nothing.
        let _ = tls.read(&mut [0; 64]).await;
        Ok(())
    }
}

/// Whether a variable's value says to turn counting off: anything but
/// empty, `0` or `false`.
fn turns_off(value: &str) -> bool {
    !matches!(value.trim(), "" | "0" | "false")
}

fn kept(registry: &Registry) -> Result<Kept, RegistryError> {
    Ok(registry.setting(SETTING)?.unwrap_or_default())
}

/// The day `at` falls on in UTC, as the counter's days are.
fn day(at: Timestamp) -> Date {
    let millis = i64::try_from(at.0).unwrap_or(i64::MAX);
    jiff::Timestamp::from_millisecond(millis)
        .unwrap_or(jiff::Timestamp::MAX)
        .to_zoned(TimeZone::UTC)
        .date()
}

/// The authorities browsers trust, built in, since the phone has no way to
/// ask its system for them from Rust.
fn mozilla_roots() -> RootCertStore {
    webpki_roots::TLS_SERVER_ROOTS.iter().cloned().collect()
}

#[cfg(test)]
mod tests;
