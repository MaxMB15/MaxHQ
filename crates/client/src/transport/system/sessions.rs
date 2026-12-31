// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Logins through russh, for Windows, where openssh can't run: one per SSH
//! host, which later connections to it reuse the way openssh reuses a
//! ControlMaster. A host's options come from `ssh -G`, as they do for
//! openssh. A login reaches the host straight, through its `ProxyJump`
//! hosts or through its `ProxyCommand`, checks the host key or host
//! certificate against your `known_hosts` the way your config asks, signs
//! in with your agent and then your key files, and closes once it's gone
//! unused for [`IDLE`].
//!
//! Each jump host is a login of its own, with its own config, host key
//! check and keys, and the next hop's connection is a `direct-tcpip`
//! channel on it, as `ssh -J` makes.
//!
//! Not here: RSA host keys and RSA authorities, which need the `rsa`
//! crate to check (see [`rsa`]), and a passphrase prompt, so a key behind
//! a passphrase signs in only from your agent.

use std::borrow::Cow;
use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::{Duration, Instant};

use futures::future::BoxFuture;
use russh::client::{self, Handle, Msg};
use russh::{ChannelMsg, ChannelOpenFailure, ChannelWriteHalf, Disconnect, Preferred};
use tokio::task::JoinHandle;
use tracing::debug;

use super::{ssh_reason, RUN_TIMEOUT};
use crate::pinned::PinnedSsh;
use crate::setup::Output;
use crate::ssh_config::{self, is_safe_destination, split_hop, SshConfig};
use crate::transport::channel::{self, ssh_failure, Agreed, REASONS};
use crate::transport::reach::{self, Connect, Io};
use crate::transport::{Conn, DialError, Rest, CONNECT_TIMEOUT, LOGIN_TIMEOUT};
#[cfg(test)]
use host_keys::Verdict;
use host_keys::{no_common_key, Checker, HostKeys};
use sign_in::sign_in;

mod host_keys;
mod proxy;
mod rsa;
mod sign_in;

/// How long a login stays up once nothing uses it, as long as a master.
const IDLE: Duration = Duration::from_secs(600);

/// How often a login is checked for being idle.
const REAP_EVERY: Duration = Duration::from_secs(60);

/// How often a login asks the far side whether it's still there.
const KEEPALIVE: Duration = Duration::from_secs(30);

/// Where Windows' own OpenSSH agent listens.
const WINDOWS_AGENT: &str = r"\\.\pipe\openssh-ssh-agent";

/// The key files ssh tries when its config names none, in its order.
const DEFAULT_KEYS: [&str; 3] = ["id_rsa", "id_ecdsa", "id_ed25519"];

/// The most jump hosts a route may pass through, which also ends a loop of
/// jump hosts that name each other.
const MAX_HOPS: usize = 8;

/// The logins by the host as the route names it, and jump hosts by their
/// chain.
type Book = Arc<Mutex<HashMap<String, Arc<Login>>>>;

/// Reads a host's options, as `ssh -G` prints them. Tests swap in their
/// own.
type Resolve = Arc<dyn Fn(&str) -> BoxFuture<'static, io::Result<SshConfig>> + Send + Sync>;

/// The logins, one per host.
pub(in crate::transport) struct Masters {
    logins: Book,
    /// Reaches a host's port. Tests swap in pipes.
    connect: Connect,
    /// Reads a jump host's options, and a route host's when the caller
    /// has none.
    resolve: Resolve,
    /// Where your files are.
    env: Env,
}

impl Masters {
    /// No logins yet. `_control_dir` is where openssh would keep masters,
    /// which russh has no use for.
    pub fn new(_control_dir: Option<PathBuf>) -> Self {
        let resolve: Resolve = Arc::new(|host| {
            let host = host.to_owned();
            Box::pin(async move { ssh_config::resolve(&host).await })
        });
        Self::with(reach::tcp(), resolve, Env::current())
    }

    /// Reaches hosts through `connect` and reads their options with
    /// `resolve`, with `env` for your files.
    fn with(connect: Connect, resolve: Resolve, env: Env) -> Self {
        Self {
            logins: Arc::default(),
            connect,
            resolve,
            env,
        }
    }

    /// Runs `command`, which starts `maxd proxy`, on a host over its
    /// login, logging in first if there's none yet or it died.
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
        let login = self.login(host, config, pin).await?;
        let channel = match open_channel(&login).await {
            Ok(channel) => channel,
            Err(err) => {
                debug!(%err, "couldn't open an SSH channel");
                self.forget(host).await;
                return Err(DialError::down("the SSH connection dropped"));
            }
        };
        channel
            .exec(true, command)
            .await
            .map_err(|err| ssh_failure(&err))?;
        let piped = channel::pipe(channel);
        Ok(Conn {
            reader: piped.reader,
            writer: piped.writer,
            rest: Rest {
                stderr: Some(piped.stderr),
                post_quantum: login.agreed.post_quantum(),
                _keep: Some(Box::new(Open {
                    pump: piped.pump,
                    closer: Some(piped.closer),
                    login,
                })),
            },
        })
    }

    /// Runs `command` on a host over its login and waits up to
    /// [`RUN_TIMEOUT`] for it. The host must be one [`is_safe_destination`]
    /// passes.
    pub async fn run(
        &self,
        host: &str,
        config: Option<&SshConfig>,
        command: &str,
    ) -> io::Result<Output> {
        let login = self
            .login(host, config, None)
            .await
            .map_err(|err| io::Error::other(err.reason))?;
        match tokio::time::timeout(RUN_TIMEOUT, collect(&login, command)).await {
            Ok(Ok(output)) => Ok(output),
            Ok(Err(err)) => {
                debug!(%err, "couldn't run a command over ssh");
                self.forget(host).await;
                Err(io::Error::other("the SSH connection dropped"))
            }
            Err(_) => Err(io::Error::new(io::ErrorKind::TimedOut, "it took too long")),
        }
    }

    /// Drops a host's login. It closes once nothing still uses it.
    pub async fn forget(&self, host: &str) {
        let removed = self
            .logins
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(host);
        drop(removed);
    }

    /// The host's login, if it's still up, or a new one.
    async fn login(
        &self,
        host: &str,
        config: Option<&SshConfig>,
        pin: Option<&PinnedSsh>,
    ) -> Result<Arc<Login>, DialError> {
        if let Some(login) = self.existing(host) {
            return Ok(login);
        }
        let plan = match (pin, config) {
            (Some(pin), _) => Plan::pinned(pin),
            (None, Some(config)) => Plan::from_config(host, config, &self.env)?,
            (None, None) => Plan::from_config(host, &self.config(host).await, &self.env)?,
        };
        self.log_in_as(host.to_owned(), plan, 0, None).await
    }

    /// What `ssh -G` says about `host`, or ssh's defaults when it can't.
    async fn config(&self, host: &str) -> SshConfig {
        match (self.resolve)(host).await {
            Ok(config) => config,
            Err(err) => {
                debug!(%err, "ssh -G didn't answer, so using ssh's defaults");
                fallback(host)
            }
        }
    }

    /// Logs in as `plan` says and keeps the login under `key`. `depth` is
    /// how many jump hosts lie past this one, and `hop` names it when it's
    /// one, so its own failures say which host failed.
    fn log_in_as(
        &self,
        key: String,
        plan: Plan,
        depth: usize,
        hop: Option<String>,
    ) -> BoxFuture<'_, Result<Arc<Login>, DialError>> {
        Box::pin(async move {
            let own = |err: DialError| match &hop {
                Some(hop) => DialError {
                    reason: format!("jump host {hop}: {}", err.reason),
                    ..err
                },
                None => err,
            };
            let (stream, mut carrier) = match &plan.proxy {
                Proxy::Direct => {
                    let stream = reach::open_within(
                        &self.connect,
                        &plan.host,
                        plan.port,
                        &REASONS,
                        plan.connect_timeout,
                    )
                    .await
                    .map_err(own)?;
                    (stream, Carrier::None)
                }
                Proxy::Jump(hops) => {
                    let (jump, name) = self.jump(hops, depth).await?;
                    (forward(&jump, &plan, &name).await?, Carrier::Jump(jump))
                }
                Proxy::Command(line) => {
                    let conn = proxy::run(line).map_err(own)?;
                    let stream: Box<dyn Io> = Box::new(tokio::io::join(conn.reader, conn.writer));
                    (stream, Carrier::Command(conn.rest))
                }
            };
            let logged_in = tokio::time::timeout(LOGIN_TIMEOUT, log_in(stream, &plan)).await;
            let (handle, agreed) = match logged_in {
                Ok(Ok(login)) => login,
                Ok(Err(err)) => return Err(own(carrier.explain(err).await)),
                Err(_) => return Err(own(DialError::refused("SSH login didn't finish"))),
            };
            let login = Arc::new(Login {
                handle: Some(handle),
                agreed,
                used: Mutex::new(Instant::now()),
                _carrier: carrier.keep(),
            });
            self.logins
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(key.clone(), Arc::clone(&login));
            reap(Arc::downgrade(&self.logins), key, Arc::downgrade(&login));
            Ok(login)
        })
    }

    /// The login to the last of `hops`, through the ones before it, as
    /// `ssh -J` makes it: the last hop with the others as its own jump
    /// hosts, each with its own config. Returns the hop's name too.
    async fn jump(&self, hops: &[String], depth: usize) -> Result<(Arc<Login>, String), DialError> {
        if depth >= MAX_HOPS {
            return Err(DialError::refused(
                "the route goes through too many jump hosts",
            ));
        }
        let Some((last, before)) = hops.split_last() else {
            return Err(DialError::refused("the ProxyJump names no host"));
        };
        if !hops.iter().all(|hop| is_safe_destination(hop)) {
            return Err(DialError::refused("a jump host isn't an SSH host name"));
        }
        let key = if before.is_empty() {
            last.clone()
        } else {
            format!("{last} via {}", before.join(","))
        };
        if let Some(login) = self.existing(&key) {
            return Ok((login, last.clone()));
        }
        let mut config = self.config(last).await;
        if !before.is_empty() {
            // The hops before it carry it, whatever its own config says.
            config.proxy_jump = before.to_vec();
            config.proxy_command = None;
        }
        let label = |err: DialError| DialError {
            reason: format!("jump host {last}: {}", err.reason),
            ..err
        };
        let plan = Plan::from_config(last, &config, &self.env).map_err(label)?;
        let login = self
            .log_in_as(key, plan, depth + 1, Some(last.clone()))
            .await?;
        Ok((login, last.clone()))
    }

    /// The host's login, unless it's gone.
    fn existing(&self, host: &str) -> Option<Arc<Login>> {
        let mut logins = self.logins.lock().unwrap_or_else(PoisonError::into_inner);
        let login = logins.get(host)?;
        if login.handle().is_closed() {
            logins.remove(host);
            return None;
        }
        Some(Arc::clone(login))
    }
}

/// Closes a login once only the book holds it and it's been idle for
/// [`IDLE`], or once it's closed, unless the book has a newer one by then.
fn reap(logins: Weak<Mutex<HashMap<String, Arc<Login>>>>, host: String, login: Weak<Login>) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(REAP_EVERY).await;
            let Some(logins) = logins.upgrade() else {
                return;
            };
            let mut logins = logins.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(held) = logins.get(&host) else {
                return;
            };
            if !std::ptr::eq(Arc::as_ptr(held), login.as_ptr()) {
                return;
            }
            // Every other holder clones it under this lock, so the count
            // can't grow while it's read.
            let unused = Arc::strong_count(held) == 1 && held.idle() >= IDLE;
            if unused || held.handle().is_closed() {
                logins.remove(&host);
                return;
            }
        }
    });
}

/// One login, which channels share.
struct Login {
    /// Only `None` while it drops.
    handle: Option<Handle<Checker>>,
    /// How its keys were agreed.
    agreed: Agreed,
    /// When a channel on it last closed.
    used: Mutex<Instant>,
    /// What carries its connection, such as the jump host's login or the
    /// `ProxyCommand`, which lasts as long as it does.
    _carrier: Option<Box<dyn Send + Sync>>,
}

impl Login {
    fn handle(&self) -> &Handle<Checker> {
        self.handle.as_ref().expect("a login keeps its handle")
    }

    /// Marks it used just now.
    fn touch(&self) {
        *self.used.lock().unwrap_or_else(PoisonError::into_inner) = Instant::now();
    }

    /// How long since a channel on it last closed.
    fn idle(&self) -> Duration {
        self.used
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .elapsed()
    }
}

impl Drop for Login {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take()
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            runtime.spawn(async move {
                let _ = handle.disconnect(Disconnect::ByApplication, "", "en").await;
            });
        }
    }
}

/// What carries a login's connection besides a TCP stream.
enum Carrier {
    None,
    Jump(Arc<Login>),
    Command(Rest),
}

impl Carrier {
    /// Why a login over it failed: what a `ProxyCommand` said on its way
    /// out, when the connection just closed.
    async fn explain(&mut self, err: DialError) -> DialError {
        let Self::Command(rest) = self else {
            return err;
        };
        let said = match rest.stderr.as_mut() {
            Some(tail) if err.host_down => tail.text().await,
            _ => return err,
        };
        if said.trim().is_empty() {
            return err;
        }
        let read = ssh_reason(&said);
        DialError {
            reason: format!("the ProxyCommand failed: {}", read.reason),
            ..read
        }
    }

    /// What the login keeps.
    fn keep(self) -> Option<Box<dyn Send + Sync>> {
        match self {
            Self::None => None,
            Self::Jump(login) => Some(Box::new(login)),
            Self::Command(rest) => Some(Box::new(Mutex::new(rest))),
        }
    }
}

/// A `direct-tcpip` channel from the jump host `hop` to `plan`'s host,
/// within its connect timeout.
async fn forward(jump: &Login, plan: &Plan, hop: &str) -> Result<Box<dyn Io>, DialError> {
    let open = jump.handle().channel_open_direct_tcpip(
        plan.host.clone(),
        u32::from(plan.port),
        "127.0.0.1",
        0,
    );
    match tokio::time::timeout(plan.connect_timeout, open).await {
        Ok(Ok(channel)) => Ok(Box::new(channel.into_stream())),
        Ok(Err(russh::Error::ChannelOpenFailure(
            ChannelOpenFailure::AdministrativelyProhibited,
        ))) => Err(DialError::refused(format!(
            "jump host {hop} doesn't allow forwarding"
        ))),
        Ok(Err(err)) => {
            debug!(%err, "the jump host didn't forward");
            Err(DialError::down(format!(
                "jump host {hop} couldn't reach {}:{}",
                plan.host, plan.port
            )))
        }
        Err(_) => Err(DialError::down(format!(
            "jump host {hop} couldn't reach {}:{}",
            plan.host, plan.port
        ))),
    }
}

/// One `maxd proxy` channel. Dropping it closes the channel and leaves the
/// login to the next one.
struct Open {
    pump: JoinHandle<()>,
    closer: Option<ChannelWriteHalf<Msg>>,
    login: Arc<Login>,
}

impl Drop for Open {
    fn drop(&mut self) {
        self.pump.abort();
        self.login.touch();
        if let Some(closer) = self.closer.take()
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            runtime.spawn(async move {
                let _ = closer.close().await;
            });
        }
    }
}

/// A session channel on `login`, within [`CONNECT_TIMEOUT`], since a login
/// whose network went away only notices at its next keepalive.
async fn open_channel(login: &Login) -> Result<russh::Channel<Msg>, russh::Error> {
    match tokio::time::timeout(CONNECT_TIMEOUT, login.handle().channel_open_session()).await {
        Ok(channel) => channel,
        Err(_) => Err(russh::Error::ConnectionTimeout),
    }
}

/// Runs `command` on `login` with no input, and gathers what it printed and
/// how it ended.
async fn collect(login: &Login, command: &str) -> Result<Output, russh::Error> {
    let mut channel = open_channel(login).await?;
    channel.exec(true, command).await?;
    channel.eof().await?;
    let (mut stdout, mut stderr, mut status) = (Vec::new(), Vec::new(), None);
    while let Some(message) = channel.wait().await {
        match message {
            ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
            ChannelMsg::ExtendedData { data, ext: 1 } => stderr.extend_from_slice(&data),
            ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
            ChannelMsg::Close => break,
            _ => {}
        }
    }
    login.touch();
    Ok(Output {
        ok: status == Some(0),
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
    })
}

/// Where a login looks for your files.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Env {
    /// Your home folder, for `~` and `%d`.
    home: Option<PathBuf>,
    /// Your login on this machine, for `%u`.
    user: Option<String>,
    /// `SSH_AUTH_SOCK`.
    auth_sock: Option<String>,
    /// `%ProgramData%`, where Windows keeps ssh's own files.
    program_data: Option<PathBuf>,
}

impl Env {
    fn current() -> Self {
        let var = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());
        Self {
            home: maxhq_os::home::home_dir(),
            user: maxhq_os::home::user_name(),
            auth_sock: var("SSH_AUTH_SOCK"),
            program_data: var("ProgramData").map(PathBuf::from),
        }
    }
}

/// What ssh does with a host key it doesn't know.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Policy {
    /// Refuses it, as `yes` and `ask` do, since nobody can be asked.
    Strict,
    /// Keeps it and goes on, as `accept-new` does.
    AcceptNew,
    /// Goes on, as `no` does.
    Accept,
}

impl Policy {
    /// The policy for a `StrictHostKeyChecking` value.
    fn from_config(value: Option<&str>) -> Self {
        match value {
            Some("accept-new") => Self::AcceptNew,
            Some("no" | "off" | "false") => Self::Accept,
            _ => Self::Strict,
        }
    }
}

/// Everything one login needs, from the host's config or its pin.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Plan {
    host: String,
    port: u16,
    user: String,
    /// The key files to offer, in order.
    key_files: Vec<PathBuf>,
    /// The agent to ask before the files.
    agent: Option<String>,
    /// Offer only the keys the key files name, even from the agent.
    identities_only: bool,
    policy: Policy,
    /// The name host keys are kept under.
    name: String,
    /// Your `known_hosts` files. A new key goes in the first.
    known_hosts: Vec<PathBuf>,
    /// The machine's.
    global_known_hosts: Vec<PathBuf>,
    /// The name the host's certificate must hold.
    principal: String,
    connect_timeout: Duration,
    /// How the login reaches the host.
    proxy: Proxy,
}

/// How a login reaches its host.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Proxy {
    /// Straight to its port.
    Direct,
    /// Through these jump hosts, nearest first.
    Jump(Vec<String>),
    /// Through this command, its tokens filled in.
    Command(String),
}

impl Plan {
    /// A pin's login: its key, its `known_hosts` and alias, and nothing
    /// else.
    fn pinned(pin: &PinnedSsh) -> Self {
        Self {
            host: pin.host.clone(),
            port: pin.port,
            user: pin.user.clone(),
            key_files: vec![pin.key_file.clone()],
            agent: None,
            identities_only: true,
            policy: Policy::Strict,
            name: pin.alias.clone(),
            known_hosts: vec![pin.known_hosts.clone()],
            global_known_hosts: Vec::new(),
            principal: pin.alias.clone(),
            connect_timeout: CONNECT_TIMEOUT,
            proxy: Proxy::Direct,
        }
    }

    /// The login `ssh -G` describes for the route host `route`.
    fn from_config(route: &str, config: &SshConfig, env: &Env) -> Result<Self, DialError> {
        let (destination, _) = split_hop(route);
        let (route_user, original) = match destination.rsplit_once('@') {
            Some((user, host)) => (Some(user.to_owned()), host.to_owned()),
            None => (None, destination.clone()),
        };
        let Some(user) = config
            .user
            .clone()
            .or(route_user)
            .or_else(|| env.user.clone())
        else {
            return Err(DialError::refused("there's no SSH login for that host"));
        };
        let host = if config.host_name.is_empty() {
            original.clone()
        } else {
            config.host_name.clone()
        };
        let port = config.port.unwrap_or(22);
        // `ssh -J` wins over a `ProxyCommand`, as in ssh.
        let proxy = if !config.proxy_jump.is_empty() {
            Proxy::Jump(config.proxy_jump.clone())
        } else if let Some(command) = &config.proxy_command {
            let line = fill(command, |token| match token {
                'h' => Some(host.clone()),
                'n' => Some(original.clone()),
                'p' => Some(port.to_string()),
                'r' => Some(user.clone()),
                _ => None,
            })
            .ok_or_else(|| DialError::refused("the ProxyCommand has a % token MaxHQ can't fill"))?;
            Proxy::Command(line)
        } else {
            Proxy::Direct
        };
        let tokens = Tokens {
            env,
            host: &host,
            user: &user,
        };
        let paths = |files: &[String]| -> Vec<PathBuf> {
            files
                .iter()
                .filter_map(|file| tokens.expand(file))
                .collect()
        };
        let agent = match config.identity_agent.as_deref() {
            Some(none) if none.eq_ignore_ascii_case("none") => None,
            Some("SSH_AUTH_SOCK") | None => env.auth_sock.clone().or_else(default_agent),
            Some(path) => tokens
                .expand(path)
                .map(|path| path.to_string_lossy().into_owned()),
        };
        Ok(Self {
            name: SshConfig {
                host_name: host.clone(),
                ..config.clone()
            }
            .known_hosts_name(),
            principal: config
                .host_key_alias
                .clone()
                .unwrap_or_else(|| host.clone()),
            port,
            key_files: paths(&config.identity_files),
            agent,
            identities_only: config.identities_only,
            policy: Policy::from_config(config.strict_host_key_checking.as_deref()),
            known_hosts: paths(&config.known_hosts_files),
            global_known_hosts: paths(&config.global_known_hosts_files),
            connect_timeout: config
                .connect_timeout
                .map_or(CONNECT_TIMEOUT, Duration::from_secs),
            proxy,
            host,
            user,
        })
    }
}

/// What ssh's defaults would say about `route` when `ssh -G` can't, as
/// when no ssh is installed.
fn fallback(route: &str) -> SshConfig {
    let (destination, port) = split_hop(route);
    let (user, host) = match destination.rsplit_once('@') {
        Some((user, host)) => (Some(user.to_owned()), host.to_owned()),
        None => (None, destination),
    };
    let global = if cfg!(windows) {
        "__PROGRAMDATA__/ssh/ssh_known_hosts"
    } else {
        "/etc/ssh/ssh_known_hosts"
    };
    SshConfig {
        user,
        host_name: host,
        port,
        identity_files: DEFAULT_KEYS
            .iter()
            .map(|name| format!("~/.ssh/{name}"))
            .collect(),
        known_hosts_files: vec!["~/.ssh/known_hosts".into(), "~/.ssh/known_hosts2".into()],
        global_known_hosts_files: vec![global.into()],
        ..SshConfig::default()
    }
}

/// The agent ssh asks when nothing names one.
fn default_agent() -> Option<String> {
    cfg!(windows).then(|| WINDOWS_AGENT.to_owned())
}

/// What the `~` and `%` tokens in a path stand for.
struct Tokens<'a> {
    env: &'a Env,
    host: &'a str,
    user: &'a str,
}

impl Tokens<'_> {
    /// `path` with its tokens filled in, or none when it has one this
    /// can't fill.
    fn expand(&self, path: &str) -> Option<PathBuf> {
        let home = || {
            self.env
                .home
                .as_ref()
                .map(|home| home.to_string_lossy().into_owned())
        };
        let (mut text, rest) = if path == "~" || path.starts_with("~/") || path.starts_with("~\\") {
            (home()?, &path[1..])
        } else if let Some(after) = path.strip_prefix("__PROGRAMDATA__") {
            (
                self.env
                    .program_data
                    .as_ref()?
                    .to_string_lossy()
                    .into_owned(),
                after,
            )
        } else {
            (String::new(), path)
        };
        text.push_str(&fill(rest, |token| match token {
            'd' => home(),
            'u' => self.env.user.clone(),
            'h' => Some(self.host.to_owned()),
            'r' => Some(self.user.to_owned()),
            _ => None,
        })?);
        Some(PathBuf::from(text))
    }
}

/// `text` with each `%` token what `token` says it stands for and `%%` a
/// `%`, or none when it has a token `token` can't fill.
fn fill(text: &str, token: impl Fn(char) -> Option<String>) -> Option<String> {
    let mut filled = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '%' {
            filled.push(c);
            continue;
        }
        match chars.next()? {
            '%' => filled.push('%'),
            other => filled.push_str(&token(other)?),
        }
    }
    Some(filled)
}

/// Logs in over `stream` as `plan` says.
async fn log_in(stream: Box<dyn Io>, plan: &Plan) -> Result<(Handle<Checker>, Agreed), DialError> {
    let keys = HostKeys::read(plan)?;
    let config = Arc::new(client::Config {
        preferred: Preferred {
            key: Cow::Owned(keys.preferred()),
            host_key_certificates: Cow::Owned(keys.certificates()),
            ..Preferred::DEFAULT
        },
        keepalive_interval: Some(KEEPALIVE),
        keepalive_max: 3,
        inactivity_timeout: None,
        ..client::Config::default()
    });
    let verdict = Arc::new(Mutex::new(None));
    let agreed = Agreed::default();
    let checker = Checker {
        keys,
        policy: plan.policy,
        principal: plan.principal.clone(),
        learn: plan
            .known_hosts
            .first()
            .map(|file| (file.clone(), plan.name.clone())),
        verdict: Arc::clone(&verdict),
        agreed: agreed.clone(),
    };
    let mut handle = match client::connect_stream(config, stream, checker).await {
        Ok(handle) => handle,
        Err(err) => {
            let verdict = *verdict.lock().unwrap_or_else(PoisonError::into_inner);
            return Err(match verdict {
                Some(verdict) if !verdict.trusts() => verdict.refusal(),
                _ => no_common_key(&err).unwrap_or_else(|| ssh_failure(&err)),
            });
        }
    };
    sign_in(&mut handle, plan).await?;
    Ok((handle, agreed))
}

#[cfg(test)]
mod tests;
