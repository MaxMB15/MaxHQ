// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Follows the behaviour of MIT-licensed code listed in THIRD_PARTY_NOTICES:
// the CLI's Keychain item, `cursor-access-token` for `cursor-user`, a
// 30-second wait for the macOS prompt, and a read still waiting on it kept
// for the next try instead of starting another; off the Mac, the
// `accessToken` in the CLI's `auth.json`.

//! The Cursor CLI's saved login. On a Mac the CLI keeps it in the
//! Keychain, and macOS asks you before `maxd` may read it. On Linux and
//! Windows it keeps it in `auth.json` in your config folder, which `maxd`
//! reads as you.

use std::time::Duration;

use tokio::task::JoinHandle;
use zeroize::Zeroizing;

#[cfg(not(target_os = "macos"))]
use self::file as store;
#[cfg(target_os = "macos")]
use self::keychain as store;

/// Why a check found no login to ask Cursor with.
pub use self::store::NO_LOGIN;

/// How long the macOS prompt may wait for you.
const WAIT: Duration = Duration::from_secs(30);

/// What one read gives: the token, none when the CLI saved no login, or
/// why it couldn't be read.
pub type Read = Result<Option<Zeroizing<String>>, String>;

/// The CLI's saved login.
pub struct SavedLogin {
    /// How a read is done, which tests stand in for.
    read: fn() -> Read,
    /// How long a read may wait.
    wait: Duration,
    /// A read still waiting on the prompt.
    pending: Option<JoinHandle<Read>>,
}

impl Default for SavedLogin {
    fn default() -> Self {
        Self {
            read: store::read,
            wait: WAIT,
            pending: None,
        }
    }
}

impl SavedLogin {
    /// Reads the token, waiting for the prompt if macOS shows one.
    pub async fn token(&mut self) -> Read {
        let mut reading = match self.pending.take() {
            Some(reading) => reading,
            None => tokio::task::spawn_blocking(self.read),
        };
        match tokio::time::timeout(self.wait, &mut reading).await {
            Ok(done) => done.map_err(|_| store::STOPPED.to_owned())?,
            Err(_) => {
                self.pending = Some(reading);
                Err(store::UNANSWERED.into())
            }
        }
    }
}

/// The login in the Mac's Keychain.
#[cfg(target_os = "macos")]
mod keychain {
    use zeroize::Zeroizing;

    use super::Read;

    /// The Keychain item the CLI keeps its access token in.
    const SERVICE: &str = "cursor-access-token";
    const ACCOUNT: &str = "cursor-user";

    pub const NO_LOGIN: &str = "the Cursor CLI has no login in the Keychain";
    pub const STOPPED: &str = "the Keychain read stopped";
    pub const UNANSWERED: &str = "the Keychain prompt wasn't answered";

    pub fn read() -> Read {
        use security_framework::passwords::get_generic_password;

        /// The item isn't there.
        const NOT_FOUND: i32 = -25300;
        /// You pressed Deny.
        const DENIED: [i32; 2] = [-128, -25293];

        match get_generic_password(SERVICE, ACCOUNT) {
            Ok(bytes) => {
                let token = Zeroizing::new(bytes);
                let text = std::str::from_utf8(&token).map_err(|_| "the saved login isn't text")?;
                let text = text.trim();
                Ok((!text.is_empty()).then(|| Zeroizing::new(text.to_owned())))
            }
            Err(err) if err.code() == NOT_FOUND => Ok(None),
            Err(err) if DENIED.contains(&err.code()) => {
                Err("macOS didn't allow reading the Keychain".into())
            }
            Err(_) => Err("couldn't read the Keychain".into()),
        }
    }
}

/// The login in the CLI's `auth.json`, off the Mac. The Mac's tests read
/// a fixture with it too.
#[cfg_attr(target_os = "macos", allow(dead_code))]
mod file {
    use std::io;
    use std::path::{Path, PathBuf};

    use serde::Deserialize;
    use zeroize::Zeroizing;

    use super::Read;

    pub const NO_LOGIN: &str = "the Cursor CLI has no saved login";
    pub const STOPPED: &str = "reading the Cursor CLI's login stopped";
    pub const UNANSWERED: &str = "reading the Cursor CLI's login took too long";

    /// The part of `auth.json` that's read. The refresh token stays unread.
    #[derive(Deserialize)]
    struct Auth {
        #[serde(rename = "accessToken")]
        access_token: Option<String>,
    }

    pub fn read() -> Read {
        match path() {
            Some(path) => read_at(&path),
            None => Ok(None),
        }
    }

    /// The token in the `auth.json` at `path`, or none when there's no
    /// file or no token in it.
    pub fn read_at(path: &Path) -> Read {
        let bytes = match std::fs::read(path) {
            Ok(bytes) => Zeroizing::new(bytes),
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("couldn't read the Cursor CLI's auth.json".into()),
        };
        let auth: Auth = serde_json::from_slice(&bytes)
            .map_err(|_| "the Cursor CLI's auth.json isn't what it should be")?;
        let Some(token) = auth.access_token.map(Zeroizing::new) else {
            return Ok(None);
        };
        let token = token.trim();
        Ok((!token.is_empty()).then(|| Zeroizing::new(token.to_owned())))
    }

    /// Where the CLI keeps its login on Windows: `Cursor\auth.json` in the
    /// roaming app data folder.
    #[cfg(windows)]
    fn path() -> Option<PathBuf> {
        let roaming = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .or_else(|| maxhq_os::home::home_dir().map(|home| home.join(r"AppData\Roaming")))?;
        Some(roaming.join(r"Cursor\auth.json"))
    }

    /// Where the CLI keeps its login elsewhere: `cursor/auth.json` in
    /// `$XDG_CONFIG_HOME`, or in `~/.config` without one.
    #[cfg(not(windows))]
    fn path() -> Option<PathBuf> {
        let config = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|dir| dir.is_absolute())
            .or_else(|| maxhq_os::home::home_dir().map(|home| home.join(".config")))?;
        Some(config.join("cursor").join("auth.json"))
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Condvar, Mutex};

    use super::*;
    use crate::testing::TempDir;

    static READS: AtomicUsize = AtomicUsize::new(0);
    /// Whether you answered the stand-in prompt.
    static ANSWERED: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());

    /// A read that waits on the prompt, then gives a token.
    fn slow() -> Read {
        READS.fetch_add(1, Ordering::SeqCst);
        let (answered, wake) = &ANSWERED;
        let _answered = wake
            .wait_while(answered.lock().unwrap(), |answered| !*answered)
            .unwrap();
        Ok(Some(Zeroizing::new("test-token".into())))
    }

    #[tokio::test]
    async fn a_read_waiting_on_the_prompt_is_kept_for_the_next_try() {
        let mut login = SavedLogin {
            read: slow,
            wait: Duration::from_millis(50),
            pending: None,
        };
        assert_eq!(login.token().await.unwrap_err(), store::UNANSWERED);
        *ANSWERED.0.lock().unwrap() = true;
        ANSWERED.1.notify_all();
        let token = login.token().await.unwrap().unwrap();
        assert_eq!(token.as_str(), "test-token");
        assert_eq!(READS.load(Ordering::SeqCst), 1, "one prompt, not two");
    }

    #[test]
    fn the_auth_file_gives_its_access_token() {
        let dir = TempDir::new();
        let auth = dir.path().join("auth.json");
        std::fs::write(
            &auth,
            r#"{"accessToken":" file-token\n","refreshToken":"refresh-token"}"#,
        )
        .unwrap();
        let token = file::read_at(&auth).unwrap().unwrap();
        assert_eq!(token.as_str(), "file-token");
    }

    #[test]
    fn no_file_or_no_token_is_no_login_and_a_broken_file_says_so() {
        let dir = TempDir::new();
        let auth = dir.path().join("auth.json");
        assert!(file::read_at(&auth).unwrap().is_none(), "no file");

        for empty in [
            r#"{}"#,
            r#"{"accessToken":null}"#,
            r#"{"accessToken":"  "}"#,
        ] {
            std::fs::write(&auth, empty).unwrap();
            assert!(file::read_at(&auth).unwrap().is_none(), "{empty}");
        }

        std::fs::write(&auth, "not json").unwrap();
        assert_eq!(
            file::read_at(&auth).unwrap_err(),
            "the Cursor CLI's auth.json isn't what it should be"
        );
    }
}
