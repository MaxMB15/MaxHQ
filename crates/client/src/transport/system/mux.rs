// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Logins through openssh on Unix: one ControlMaster per SSH host, which
//! later connections to it reuse.

use std::collections::HashMap;
use std::io;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use openssh::{Session, SessionBuilder, Stdio};
use tokio::process::Command;
use tracing::debug;

use super::{ssh_reason, RUN_TIMEOUT};
use crate::masters;
use crate::pinned::PinnedSsh;
use crate::setup::Output;
use crate::ssh_config::{is_post_quantum, is_safe_destination, SshConfig};
use crate::transport::{Conn, DialError, Rest, StderrTail, CONNECT_TIMEOUT, LOGIN_TIMEOUT};

/// How long a ControlMaster stays up once nothing uses it.
const MASTER_IDLE_SECS: usize = 600;

/// The master's log, beside its socket.
const LOG: &str = "log";

/// Has ssh log the key exchange it agrees on, one line each time, whatever
/// your `LogLevel` is, and nothing else it wouldn't.
const KEX_LOG: &str = "LogVerbose=kex.c:choose_kex():*";

/// The SSH masters, one per host.
pub(super) struct Masters {
    /// Where their control sockets go.
    control_dir: Option<PathBuf>,
    /// Masters by the host as the route names it.
    sessions: Mutex<HashMap<String, Arc<Master>>>,
}

impl Masters {
    /// Keeps control sockets in `control_dir`, or in openssh's default
    /// folder when it's none or too long for a socket path.
    pub fn new(control_dir: Option<PathBuf>) -> Self {
        Self {
            control_dir: control_dir.filter(|dir| masters::fits(dir)),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    /// Runs `command`, which starts `maxd proxy`, on a host over its
    /// master, logging in first if there's no master yet or it died.
    pub async fn dial(
        &self,
        host: &str,
        config: Option<&SshConfig>,
        pin: Option<&PinnedSsh>,
        command: &str,
    ) -> Result<Conn, DialError> {
        if !is_safe_destination(host) {
            return Err(DialError::refused("that isn't an SSH host name"));
        }
        if pin.is_some_and(|pin| !pin.is_plain()) {
            return Err(DialError::refused("that route can't go in an ssh command"));
        }
        let master = self.session(host, config, pin).await?;
        let post_quantum = post_quantum(master.session.control_socket());
        let spawned = Arc::clone(&master.session)
            .arc_raw_command(command)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .await;
        let mut child = match spawned {
            Ok(child) => child,
            Err(err) => {
                debug!(%err, "couldn't start maxd proxy");
                self.forget(host).await;
                return Err(DialError::down("the SSH connection dropped"));
            }
        };
        let (Some(stdin), Some(stdout), Some(stderr)) = (
            child.stdin().take(),
            child.stdout().take(),
            child.stderr().take(),
        ) else {
            return Err(DialError::refused("ssh gave no pipes"));
        };
        Ok(Conn {
            reader: Box::new(stdout),
            writer: Box::new(stdin),
            rest: Rest {
                stderr: Some(StderrTail::read(stderr)),
                post_quantum,
                _keep: Some(Box::new((child, master))),
            },
        })
    }

    /// Runs `command` on a host over its master and waits up to
    /// [`RUN_TIMEOUT`] for it. The host must be one [`is_safe_destination`]
    /// passes.
    pub async fn run(
        &self,
        host: &str,
        config: Option<&SshConfig>,
        command: &str,
    ) -> io::Result<Output> {
        let master = self
            .session(host, config, None)
            .await
            .map_err(|err| io::Error::other(err.reason))?;
        let mut ran = master.session.raw_command(command);
        ran.stdin(Stdio::null());
        let output = match tokio::time::timeout(RUN_TIMEOUT, ran.output()).await {
            Ok(Ok(output)) => output,
            Ok(Err(err)) => {
                debug!(%err, "couldn't run a command over ssh");
                self.forget(host).await;
                return Err(io::Error::other("the SSH connection dropped"));
            }
            Err(_) => return Err(io::Error::new(io::ErrorKind::TimedOut, "it took too long")),
        };
        Ok(Output {
            ok: output.status.success(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }

    /// The host's master, if it still answers, or a new one.
    async fn session(
        &self,
        host: &str,
        config: Option<&SshConfig>,
        pin: Option<&PinnedSsh>,
    ) -> Result<Arc<Master>, DialError> {
        let existing = self
            .sessions
            .lock()
            .expect("masters lock")
            .get(host)
            .cloned();
        if let Some(master) = existing {
            if master.session.check().await.is_ok() {
                return Ok(master);
            }
            self.forget(host).await;
        }

        let master = Arc::new(self.launch(host, config, pin).await?);
        self.sessions
            .lock()
            .expect("masters lock")
            .insert(host.to_owned(), Arc::clone(&master));
        Ok(master)
    }

    /// Logs in to `host` and leaves the master running. It takes the
    /// arguments openssh's own builder gives ssh, plus the key exchange and
    /// [`KEX_LOG`], which the builder has no way to pass. As options on the
    /// command they leave the rest of your config and the machine's as it
    /// is.
    async fn launch(
        &self,
        host: &str,
        config: Option<&SshConfig>,
        pin: Option<&PinnedSsh>,
    ) -> Result<Master, DialError> {
        let folder = self.folder().map_err(|err| {
            DialError::refused(format!("can't make a folder for the ssh connection: {err}"))
        })?;
        // Removes the folder again unless ssh logs in.
        let master = Master::new(&folder);
        let log = folder.join(LOG);
        let mut ssh = Command::new("ssh");
        ssh.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .arg("-E")
            .arg(&log)
            .arg("-S")
            .arg(master.session.control_socket())
            .args(["-M", "-f", "-N"]);
        let timeout = config
            .and_then(|config| config.connect_timeout)
            .unwrap_or(CONNECT_TIMEOUT.as_secs());
        let checking = match pin {
            Some(_) => "yes",
            None => known_hosts(config),
        };
        for option in [
            format!("ControlPersist={MASTER_IDLE_SECS}s"),
            "BatchMode=yes".to_owned(),
            format!("StrictHostKeyChecking={checking}"),
            format!("ConnectTimeout={timeout}"),
        ] {
            ssh.arg("-o").arg(option);
        }
        if let Some(config) = config {
            if let Some(kex) = &config.kex_first {
                ssh.arg("-o").arg(format!("KexAlgorithms={kex}"));
            }
            if config.free_log_verbose {
                ssh.arg("-o").arg(KEX_LOG);
            }
        }
        if let Some(pin) = pin {
            // A config file in place of yours. It holds no secret.
            let file = pin
                .known_hosts
                .with_file_name(format!("config-{}", pin.alias));
            if let Err(err) = std::fs::write(&file, pin.config()) {
                return Err(DialError::refused(format!(
                    "can't write the pinned ssh config: {err}"
                )));
            }
            ssh.arg("-F").arg(file);
        }
        // The `ssh://user@host:port` form goes as options, since not every
        // ssh takes it.
        let plain = SessionBuilder::default();
        let (named, destination) = plain.resolve(pin.map_or(host, |pin| &pin.host));
        if let Some(port) = named.get_port() {
            ssh.args(["-p", port]);
        }
        if let Some(user) = named.get_user() {
            ssh.args(["-l", user]);
        }
        ssh.arg("--").arg(destination);

        // ssh goes to the background once it's logged in, so it's done here.
        match tokio::time::timeout(LOGIN_TIMEOUT, ssh.status()).await {
            Ok(Ok(status)) if status.success() => Ok(master),
            Ok(Ok(_)) => Err(ssh_failure(
                &std::fs::read_to_string(log).unwrap_or_default(),
            )),
            Ok(Err(err)) => Err(DialError::refused(format!("can't run ssh: {err}"))),
            Err(_) => Err(DialError::refused("SSH login didn't finish")),
        }
    }

    /// A new folder for one master, which only this user can open.
    fn folder(&self) -> io::Result<PathBuf> {
        let made = self
            .control_dir
            .as_deref()
            .filter(|dir| match create_private_dir(dir) {
                Ok(()) => true,
                Err(err) => {
                    debug!(%err, "couldn't make the ssh control folder");
                    false
                }
            });
        let dir = match made {
            Some(dir) => dir.to_owned(),
            None => default_dir()?,
        };
        let folder = dir.join(format!(
            "{}{:06x}",
            masters::PREFIX,
            fastrand::u32(..1 << 24)
        ));
        std::fs::DirBuilder::new().mode(0o700).create(&folder)?;
        Ok(folder)
    }

    /// Drops a host's master, and closes it if nothing else holds it.
    pub async fn forget(&self, host: &str) {
        let removed = self.sessions.lock().expect("masters lock").remove(host);
        if let Some(master) = removed.and_then(Arc::into_inner) {
            master.close().await;
        }
    }

    /// Closes every master, for a `maxd` that's stopping. Nothing drops
    /// them otherwise, and each leaves its folder behind.
    pub async fn close_all(&self) {
        let all: Vec<Arc<Master>> = self
            .sessions
            .lock()
            .expect("masters lock")
            .drain()
            .map(|(_, master)| master)
            .collect();
        futures::future::join_all(all.iter().map(|master| master.close())).await;
    }
}

/// One login, whose ssh runs in the background. Dropping it ends that ssh
/// and removes its folder.
struct Master {
    session: Arc<Session>,
    closed: AtomicBool,
}

impl Master {
    /// The master whose socket and log are in `folder`.
    fn new(folder: &Path) -> Self {
        let control = folder.join("master").into_boxed_path();
        Self {
            session: Arc::new(Session::resume(control, None)),
            closed: AtomicBool::new(false),
        }
    }

    /// Ends its ssh, even with connections on it, and removes its folder.
    async fn close(&self) {
        if !self.closed.swap(true, Ordering::AcqRel) {
            let control: Box<Path> = self.session.control_socket().into();
            let _ = Session::resume(control.clone(), None).close().await;
            masters::remove_folder_of(&control);
        }
    }
}

impl Drop for Master {
    fn drop(&mut self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        let control = self.session.control_socket();
        // Without a socket it never logged in, or it's gone already.
        if control.exists() {
            let _ = std::process::Command::new("ssh")
                .arg("-S")
                .arg(control)
                .args(["-o", "BatchMode=yes", "-O", "exit", "none"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
        masters::remove_folder_of(control);
    }
}

/// Where a master's folder goes without a control folder: your state
/// folder, as openssh has it.
fn default_dir() -> io::Result<PathBuf> {
    let state = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|home| home.join(".local").join("state")))
        .filter(|dir| dir.is_absolute())
        .ok_or_else(|| io::Error::other("there's no home folder"))?;
    std::fs::create_dir_all(&state)?;
    Ok(state)
}

/// Makes a folder only this user can open.
fn create_private_dir(dir: &Path) -> io::Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
}

/// The host key policy the host's own config asks for. ssh's default,
/// `ask`, can't ask in the background, so it refuses unknown keys.
fn known_hosts(config: Option<&SshConfig>) -> &'static str {
    match config.and_then(|config| config.strict_host_key_checking.as_deref()) {
        Some("accept-new") => "accept-new",
        Some("no" | "off") => "no",
        _ => "yes",
    }
}

/// The key exchange the master at `control` agreed on, from its log, once
/// [`KEX_LOG`] had it say so. The first one counts: it's there before the
/// server can put words of its own in the log, and what a long connection
/// agrees on later travels inside it.
fn post_quantum(control: &Path) -> Option<bool> {
    let log = std::fs::read_to_string(control.with_file_name(LOG)).ok()?;
    let (_, name) = log
        .lines()
        .filter(|line| line.starts_with("debug1: "))
        .find_map(|line| line.split_once("kex: algorithm: "))?;
    Some(is_post_quantum(name.trim()))
}

/// What an SSH login failure means for the app, from the master's log.
fn ssh_failure(log: &str) -> DialError {
    let said: Vec<&str> = log
        .lines()
        .filter(|line| !line.starts_with("debug"))
        .collect();
    let said = said.join("\n");
    ssh_reason(said.strip_prefix("ssh: ").unwrap_or(&said))
}

#[cfg(test)]
mod tests {
    use std::process::{Child, Command as StdCommand};

    use super::*;

    /// What a stock Mac offers, from `/etc/ssh/crypto.conf`'s
    /// `^ecdh-sha2-nistp256`: a classical exchange before those it has.
    const APPLE: &str = "ecdh-sha2-nistp256,mlkem768x25519-sha256,sntrup761x25519-sha512,\
                         curve25519-sha256";
    /// The same, as MaxHQ asks for it.
    const FIRST: &str = "mlkem768x25519-sha256,sntrup761x25519-sha512,ecdh-sha2-nistp256,\
                         curve25519-sha256";

    /// An sshd of the test's own on 127.0.0.1, with a login that uses none
    /// of your files or the machine's.
    struct Sshd {
        /// Short, so its socket paths fit.
        dir: PathBuf,
        server: Child,
        pin: PinnedSsh,
    }

    impl Drop for Sshd {
        fn drop(&mut self) {
            let _ = self.server.kill();
            let _ = self.server.wait();
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// Starts one that takes the key exchanges in `kex`, or all of its own.
    /// None where there's no sshd that runs without root, or it's too old
    /// for ML-KEM.
    async fn sshd(kex: Option<&str>) -> Option<Sshd> {
        let program = ["/usr/sbin/sshd", "/usr/bin/sshd"]
            .into_iter()
            .find(|path| Path::new(path).exists())?;
        let has = StdCommand::new("ssh").args(["-Q", "kex"]).output().ok()?;
        if !String::from_utf8_lossy(&has.stdout).contains("mlkem768x25519-sha256") {
            return None;
        }
        let dir = PathBuf::from(format!("/tmp/mhq-{:08x}", fastrand::u32(..)));
        create_private_dir(&dir).unwrap();
        for key in ["host", "me"] {
            let made = StdCommand::new("ssh-keygen")
                .args(["-q", "-t", "ed25519", "-N", "", "-f"])
                .arg(dir.join(key))
                .status();
            assert!(made.unwrap().success());
        }
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .and_then(|listener| listener.local_addr())
            .unwrap()
            .port();
        let at = dir.display();
        let mut config = format!(
            "Port {port}\nListenAddress 127.0.0.1\nHostKey {at}/host\nPidFile {at}/pid\n\
             AuthorizedKeysFile {at}/me.pub\nStrictModes no\nUsePAM no\n"
        );
        if let Some(kex) = kex {
            config.push_str(&format!("KexAlgorithms {kex}\n"));
        }
        std::fs::write(dir.join("config"), config).unwrap();
        let host_key = std::fs::read_to_string(dir.join("host.pub")).unwrap();
        std::fs::write(dir.join("known_hosts"), format!("test {host_key}")).unwrap();
        let mut server = StdCommand::new(program)
            .arg("-D")
            .arg("-f")
            .arg(dir.join("config"))
            .arg("-E")
            .arg(dir.join("sshd.log"))
            .stdin(std::process::Stdio::null())
            .spawn()
            .ok()?;
        for _ in 0..100 {
            if tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .is_ok()
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let user = StdCommand::new("id").arg("-un").output().unwrap().stdout;
        let pin = PinnedSsh {
            host: "127.0.0.1".into(),
            port,
            user: String::from_utf8(user).unwrap().trim().to_owned(),
            key_file: dir.join("me"),
            known_hosts: dir.join("known_hosts"),
            alias: "test".into(),
        };
        if server.try_wait().unwrap().is_some() {
            let _ = std::fs::remove_dir_all(&dir);
            return None;
        }
        Some(Sshd { dir, server, pin })
    }

    /// What `ssh -G` would have given, with this `KexAlgorithms` to ask for.
    fn asking(kex: Option<&str>) -> SshConfig {
        SshConfig {
            kex_first: kex.map(str::to_owned),
            free_log_verbose: true,
            ..SshConfig::default()
        }
    }

    /// Dials `sshd` with `config` and says how the keys were agreed.
    async fn agreed(sshd: &Sshd, config: Option<&SshConfig>) -> Option<bool> {
        let masters = Masters::new(Some(sshd.dir.join("c")));
        let conn = masters.dial("test", config, Some(&sshd.pin), "cat").await;
        let agreed = conn
            .unwrap_or_else(|err| panic!("{err:?}"))
            .rest
            .post_quantum;
        masters.close_all().await;
        let left = std::fs::read_dir(sshd.dir.join("c")).unwrap().count();
        assert_eq!(left, 0, "the master's folder went");
        agreed
    }

    /// With a real ssh and sshd: the link says what they agreed on, and
    /// Apple's order gives a classical one until MaxHQ asks for its own.
    #[tokio::test]
    async fn a_link_says_what_ssh_agreed_on() {
        let Some(new) = sshd(None).await else {
            eprintln!("skipped: no sshd with ML-KEM here");
            return;
        };
        assert_eq!(agreed(&new, Some(&asking(Some(APPLE)))).await, Some(false));
        assert_eq!(agreed(&new, Some(&asking(Some(FIRST)))).await, Some(true));
        assert_eq!(agreed(&new, None).await, None, "nothing says");

        // A server from before still connects, with what it has.
        let old = sshd(Some("curve25519-sha256")).await.unwrap();
        assert_eq!(agreed(&old, Some(&asking(Some(FIRST)))).await, Some(false));
    }

    #[test]
    fn only_a_log_that_names_the_exchange_says_how_it_was_agreed() {
        let dir = std::env::temp_dir().join(format!("mhq-log-{:08x}", fastrand::u32(..)));
        create_private_dir(&dir).unwrap();
        let said = |text: &str| {
            std::fs::write(dir.join(LOG), text).unwrap();
            post_quantum(&dir.join("master"))
        };
        assert_eq!(post_quantum(&dir.join("master")), None, "no log");
        // ssh leaves its warning out once anything sets KexAlgorithms, so
        // silence means nothing.
        assert_eq!(said(""), None);
        assert_eq!(
            said("Warning: Permanently added 'devbox' (ED25519).\r\n"),
            None
        );
        let line = |name: &str| {
            format!("debug1: kex.c:choose_kex():862 (bin=ssh, pid=1): kex: algorithm: {name}\r\n")
        };
        assert_eq!(said(&line("ecdh-sha2-nistp256")), Some(false));
        assert_eq!(said(&line("mlkem768x25519-sha256")), Some(true));
        assert_eq!(
            said(&line("sntrup761x25519-sha512@openssh.com")),
            Some(true)
        );
        // A signed-in server can have ssh log a line of its choice.
        let both = line("curve25519-sha256") + &line("mlkem768x25519-sha256");
        assert_eq!(said(&both), Some(false), "the first keys count");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_failed_login_says_why_past_the_key_exchange() {
        let log = "debug1: kex.c:choose_kex():862 (bin=ssh, pid=1): kex: algorithm: x\r\n\
                   dev@devbox: Permission denied (publickey).\r\n";
        assert_eq!(ssh_failure(log).reason, "SSH sign-in was refused");
        let log = "ssh: connect to host devbox port 22: Something new\r\n";
        assert_eq!(
            ssh_failure(log).reason,
            "connect to host devbox port 22: Something new"
        );
    }

    #[test]
    fn host_key_policy_follows_the_config() {
        let config = |value: &str| SshConfig {
            strict_host_key_checking: Some(value.into()),
            ..SshConfig::default()
        };
        assert_eq!(known_hosts(Some(&config("accept-new"))), "accept-new");
        assert_eq!(known_hosts(Some(&config("no"))), "no");
        assert_eq!(known_hosts(Some(&config("ask"))), "yes");
        assert_eq!(known_hosts(Some(&config("yes"))), "yes");
        assert_eq!(known_hosts(None), "yes");
    }

    #[test]
    fn long_control_folders_fall_back_to_the_default() {
        let short = Masters::new(Some(PathBuf::from("/Users/max/Library/MaxHQ/ssh")));
        assert!(short.control_dir.is_some());
        let long = Masters::new(Some(PathBuf::from(format!(
            "/Users/{}/ssh",
            "m".repeat(60)
        ))));
        assert!(long.control_dir.is_none());
    }
}
