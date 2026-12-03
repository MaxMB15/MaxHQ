// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The russh logins against in-process russh servers on a pretend network,
//! whose sessions answer a command with `ran <command>` and a line on
//! stderr, and the plans they log in by. The key files, the agent and the
//! routes through other hosts have tests of their own below.

use std::path::Path;

use russh::keys::ssh_key::private::Ed25519Keypair;
use russh::keys::ssh_key::LineEnding;
use russh::keys::{Algorithm, Certificate, PrivateKey, PublicKey};
use russh::server::{self, Auth, ChannelOpenHandle, PublicKeyOffer, VerifiedPublicKey};
use russh::{Channel, ChannelId, MethodKind, MethodSet};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite};

use super::*;

mod host_checks;
mod keys;
mod routes;

/// Where the server is.
const DEVBOX: &str = "devbox.example";
const PORT: u16 = 2222;
/// Its name in `known_hosts`.
const NAME: &str = "[devbox.example]:2222";

fn key(seed: u8) -> PrivateKey {
    PrivateKey::from(Ed25519Keypair::from_seed(&[seed; 32]))
}

/// A `known_hosts` line for `key` under `name`.
fn line(name: &str, key: &PublicKey) -> String {
    format!("{name} {}\n", key.to_openssh().unwrap())
}

/// One SSH server on the pretend network.
#[derive(Clone)]
struct Server {
    host_key: PrivateKey,
    /// The key it lets `dev` in with.
    allowed: PublicKey,
    certificates: Vec<Certificate>,
    /// Its key algorithms, which are also the signature algorithms it says
    /// it takes.
    keys: Vec<Algorithm>,
    /// Whether it opens `direct-tcpip` channels, as a jump host does.
    forwards: bool,
}

impl Server {
    fn new(host_key: PrivateKey, allowed: &PrivateKey) -> Self {
        Self {
            host_key,
            allowed: allowed.public_key().clone(),
            certificates: Vec::new(),
            keys: Preferred::DEFAULT.key.to_vec(),
            forwards: false,
        }
    }
}

/// The servers by host and port, and what reached them.
#[derive(Default)]
struct Net {
    servers: Mutex<HashMap<(String, u16), Server>>,
    /// How many connections reached each host, by any route.
    reached: Mutex<HashMap<String, usize>>,
    /// How many of those came straight from the client.
    direct: Mutex<HashMap<String, usize>>,
    /// The keys clients offered, and the signature algorithm each was
    /// offered with, in order.
    offers: Mutex<Vec<(Algorithm, PublicKey)>>,
}

impl Net {
    fn add(&self, host: &str, port: u16, server: Server) {
        self.servers
            .lock()
            .unwrap()
            .insert((host.to_owned(), port), server);
    }

    /// Changes the server at `host` and `port`.
    fn change(&self, host: &str, port: u16, change: impl FnOnce(&mut Server)) {
        let mut servers = self.servers.lock().unwrap();
        change(servers.get_mut(&(host.to_owned(), port)).expect("a server"));
    }

    /// A connection to the server at `host` and `port`.
    fn open(self: &Arc<Self>, host: &str, port: u16) -> io::Result<tokio::io::DuplexStream> {
        let server = self
            .servers
            .lock()
            .unwrap()
            .get(&(host.to_owned(), port))
            .cloned()
            .ok_or_else(|| io::Error::from(io::ErrorKind::ConnectionRefused))?;
        count(&self.reached, host);
        let (ours, theirs) = tokio::io::duplex(64 * 1024);
        self.serve(server, theirs);
        Ok(ours)
    }

    /// Runs `server` on `stream`.
    fn serve(
        self: &Arc<Self>,
        server: Server,
        stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    ) {
        let config = Arc::new(server::Config {
            methods: MethodSet::from(&[MethodKind::PublicKey][..]),
            auth_rejection_time: Duration::ZERO,
            auth_rejection_time_initial: Some(Duration::ZERO),
            keys: vec![server.host_key.clone()],
            certificates: server.certificates.clone(),
            preferred: Preferred {
                key: Cow::Owned(server.keys.clone()),
                ..Preferred::DEFAULT
            },
            inactivity_timeout: None,
            ..Default::default()
        });
        let session = Session {
            net: Arc::clone(self),
            server,
            channels: HashMap::new(),
        };
        tokio::spawn(async move {
            if let Ok(running) = server::run_stream(config, stream, session).await {
                let _ = running.await;
            }
        });
    }

    /// How the client reaches a host's port.
    fn connect(self: &Arc<Self>) -> Connect {
        let net = Arc::clone(self);
        Arc::new(move |host, port| {
            count(&net.direct, host);
            let opened = net.open(host, port);
            Box::pin(async move { Ok(Box::new(opened?) as Box<dyn Io>) })
        })
    }

    fn reached(&self, host: &str) -> usize {
        self.reached.lock().unwrap().get(host).copied().unwrap_or(0)
    }

    fn direct(&self, host: &str) -> usize {
        self.direct.lock().unwrap().get(host).copied().unwrap_or(0)
    }

    fn offers(&self) -> Vec<(Algorithm, PublicKey)> {
        self.offers.lock().unwrap().clone()
    }
}

fn count(counts: &Mutex<HashMap<String, usize>>, host: &str) {
    *counts.lock().unwrap().entry(host.to_owned()).or_default() += 1;
}

/// One session on a server, which lets `dev` in with its allowed key.
struct Session {
    net: Arc<Net>,
    server: Server,
    channels: HashMap<ChannelId, Channel<server::Msg>>,
}

impl Session {
    fn check(&self, user: &str, key: &PublicKey) -> Auth {
        if user == "dev" && key.key_data() == self.server.allowed.key_data() {
            Auth::Accept
        } else {
            Auth::reject()
        }
    }
}

impl server::Handler for Session {
    type Error = russh::Error;

    async fn auth_publickey_offered(
        &mut self,
        user: &str,
        offer: PublicKeyOffer<'_>,
    ) -> Result<Auth, Self::Error> {
        self.net
            .offers
            .lock()
            .unwrap()
            .push((offer.algorithm.clone(), offer.public_key.clone()));
        Ok(self.check(user, offer.public_key))
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: VerifiedPublicKey<'_>,
    ) -> Result<Auth, Self::Error> {
        Ok(self.check(user, key.public_key))
    }

    async fn channel_open_session(
        &mut self,
        channel: Channel<server::Msg>,
        reply: ChannelOpenHandle,
        _session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        self.channels.insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    /// Says what it ran, and fails `false`.
    async fn exec_request(
        &mut self,
        id: ChannelId,
        data: &[u8],
        session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        let command = String::from_utf8_lossy(data).into_owned();
        session.channel_success(id)?;
        session.data(id, format!("ran {command}\n").into_bytes())?;
        session.extended_data(id, 1, b"from stderr\n".to_vec())?;
        session.exit_status_request(id, u32::from(command == "false"))?;
        session.eof(id)?;
        session.close(id)?;
        self.channels.remove(&id);
        Ok(())
    }

    /// Joins the channel to the server it names, as a jump host does.
    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<server::Msg>,
        host_to_connect: &str,
        port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut server::Session,
    ) -> Result<(), Self::Error> {
        if !self.server.forwards {
            reply
                .reject(ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        let far = u16::try_from(port_to_connect)
            .map_err(io::Error::other)
            .and_then(|port| self.net.open(host_to_connect, port));
        match far {
            Ok(mut far) => {
                reply.accept().await;
                tokio::spawn(async move {
                    let mut near = channel.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut near, &mut far).await;
                });
            }
            Err(_) => reply.reject(ChannelOpenFailure::ConnectFailed).await,
        }
        Ok(())
    }
}

/// Logins on the pretend network, with your files in a folder of their own
/// and your SSH config what [`Rig::resolves`] says. The agent it names
/// isn't there until a test starts one.
struct Rig {
    masters: Masters,
    dir: PathBuf,
    net: Arc<Net>,
    configs: Arc<Mutex<HashMap<String, SshConfig>>>,
    host_key: PrivateKey,
}

impl Rig {
    /// A server at devbox with host key 1 that lets in key 2, which is in
    /// `~/id_ed25519`.
    fn new() -> Self {
        Self::signing_in_with(&key(2))
    }

    /// The same server, with `key` in `~/id_ed25519`.
    fn signing_in_with(key_in_file: &PrivateKey) -> Self {
        // Short, so a socket in it fits macOS' limit on socket paths.
        let dir = std::env::temp_dir().join(format!("mxs-{:x}", fastrand::u64(..)));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("id_ed25519"),
            key_in_file.to_openssh(LineEnding::LF).unwrap().as_bytes(),
        )
        .unwrap();
        let host_key = key(1);
        let net = Arc::new(Net::default());
        net.add(DEVBOX, PORT, Server::new(host_key.clone(), &key(2)));
        let configs = Arc::default();
        let env = Env {
            home: Some(dir.clone()),
            user: Some("someone".into()),
            auth_sock: Some(no_agent(&dir)),
            program_data: None,
        };
        Self {
            masters: masters(&net, &configs, env),
            dir,
            net,
            configs,
            host_key,
        }
    }

    /// Asks the agent at `path` from now on.
    fn use_agent(&mut self, path: String) {
        let env = Env {
            auth_sock: Some(path),
            ..self.masters.env.clone()
        };
        self.masters = masters(&self.net, &self.configs, env);
    }

    /// What `ssh -G` says about `host` from now on.
    fn resolves(&self, host: &str, config: SshConfig) {
        self.configs.lock().unwrap().insert(host.to_owned(), config);
    }

    /// What `ssh -G devbox` would say, with `strict` for
    /// `StrictHostKeyChecking`.
    fn config(strict: &str) -> SshConfig {
        SshConfig {
            user: Some("dev".into()),
            host_name: DEVBOX.into(),
            port: Some(PORT),
            strict_host_key_checking: Some(strict.into()),
            identity_files: vec!["~/id_ed25519".into()],
            known_hosts_files: vec!["~/known_hosts".into()],
            ..SshConfig::default()
        }
    }

    fn known_hosts(&self) -> PathBuf {
        self.dir.join("known_hosts")
    }

    /// Keeps these keys in `known_hosts`, and nothing else.
    fn know(&self, keys: &[(&str, &PrivateKey)]) {
        let text: String = keys
            .iter()
            .map(|(name, key)| line(name, key.public_key()))
            .collect();
        std::fs::write(self.known_hosts(), text).unwrap();
    }

    /// Keeps the devbox's real key in `known_hosts`.
    fn trust(&self) {
        self.know(&[(NAME, &self.host_key)]);
    }

    /// Puts `text` in a file in your folder.
    fn write(&self, name: &str, text: &str) {
        std::fs::write(self.dir.join(name), text).unwrap();
    }

    async fn dial(&self, strict: &str) -> Result<Conn, DialError> {
        self.dial_with(&Self::config(strict)).await
    }

    async fn dial_with(&self, config: &SshConfig) -> Result<Conn, DialError> {
        self.masters
            .dial("devbox", Some(config), None, "maxd proxy")
            .await
    }

    fn connections(&self) -> usize {
        self.net.reached(DEVBOX)
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Logins over `net` that read their config from `configs`. A host with
/// none falls back to ssh's defaults, which look only in the rig's folder.
fn masters(net: &Arc<Net>, configs: &Arc<Mutex<HashMap<String, SshConfig>>>, env: Env) -> Masters {
    let configs = Arc::clone(configs);
    let resolve: Resolve = Arc::new(move |host| {
        let found = configs.lock().unwrap().get(host).cloned();
        Box::pin(async move { found.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound)) })
    });
    Masters::with(net.connect(), resolve, env)
}

/// Where an agent would be, if one ran: never the real one.
#[cfg(unix)]
fn no_agent(dir: &Path) -> String {
    dir.join("no-agent").to_string_lossy().into_owned()
}

/// Where an agent would be, if one ran: never the real one.
#[cfg(windows)]
fn no_agent(_dir: &Path) -> String {
    format!(r"\\.\pipe\maxhq-test-no-agent-{:x}", fastrand::u64(..))
}

/// Everything the far side sends before it closes.
async fn read_all(mut conn: Conn) -> String {
    let mut text = String::new();
    tokio::time::timeout(
        Duration::from_secs(10),
        conn.reader.read_to_string(&mut text),
    )
    .await
    .expect("the channel ends")
    .unwrap();
    text
}

fn reason(result: Result<Conn, DialError>) -> String {
    match result {
        Ok(_) => panic!("the login went through"),
        Err(err) => err.reason,
    }
}

#[tokio::test]
async fn a_login_runs_the_proxy_command_and_streams_it() {
    let rig = Rig::new();
    rig.trust();
    let conn = rig.dial("true").await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
}

#[tokio::test]
async fn run_gathers_what_a_command_printed_and_how_it_ended() {
    let rig = Rig::new();
    rig.trust();
    let config = Rig::config("true");
    let output = rig
        .masters
        .run("devbox", Some(&config), "uname")
        .await
        .unwrap();
    assert!(output.ok);
    assert_eq!(output.stdout, "ran uname\n");
    assert_eq!(output.stderr, "from stderr\n");

    let failed = rig
        .masters
        .run("devbox", Some(&config), "false")
        .await
        .unwrap();
    assert!(!failed.ok);
}

#[tokio::test]
async fn later_connections_reuse_the_login_until_its_forgotten() {
    let rig = Rig::new();
    rig.trust();
    let first = rig.dial("true").await.unwrap();
    let second = rig.dial("true").await.unwrap();
    assert_eq!(read_all(first).await, "ran maxd proxy\n");
    assert_eq!(read_all(second).await, "ran maxd proxy\n");
    let config = Rig::config("true");
    rig.masters
        .run("devbox", Some(&config), "uname")
        .await
        .unwrap();
    assert_eq!(rig.connections(), 1);

    rig.masters.forget("devbox").await;
    let third = rig.dial("true").await.unwrap();
    assert_eq!(read_all(third).await, "ran maxd proxy\n");
    assert_eq!(rig.connections(), 2);
}

#[tokio::test]
async fn an_unknown_host_key_is_refused_when_checking_is_strict() {
    let rig = Rig::new();
    let refused = reason(rig.dial("true").await);
    assert!(refused.contains("isn't trusted"), "{refused}");
    assert!(!rig.known_hosts().exists());
}

#[tokio::test]
async fn accept_new_keeps_a_new_host_key() {
    let rig = Rig::new();
    let conn = rig.dial("accept-new").await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
    let kept = std::fs::read_to_string(rig.known_hosts()).unwrap();
    assert_eq!(kept.trim(), line(NAME, rig.host_key.public_key()).trim());

    // And a strict login reads it back.
    rig.masters.forget("devbox").await;
    rig.dial("true").await.unwrap();
}

#[tokio::test]
async fn a_changed_host_key_is_refused_even_with_accept_new() {
    let rig = Rig::new();
    rig.know(&[(NAME, &key(9))]);
    let refused = reason(rig.dial("accept-new").await);
    assert!(refused.contains("isn't trusted"), "{refused}");
}

#[tokio::test]
async fn a_revoked_host_key_is_refused_even_when_its_known() {
    let rig = Rig::new();
    let known = line(NAME, rig.host_key.public_key());
    let revoked = format!("@revoked * {}", known.split_once(' ').unwrap().1);
    std::fs::write(rig.known_hosts(), format!("{known}{revoked}")).unwrap();
    let refused = reason(rig.dial("no").await);
    assert!(refused.contains("revoked"), "{refused}");
}

#[tokio::test]
async fn checking_off_takes_any_host_key() {
    let rig = Rig::new();
    let conn = rig.dial("false").await.unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy\n");
    assert!(!rig.known_hosts().exists());
}

#[tokio::test]
async fn a_key_the_server_doesnt_take_is_refused() {
    let rig = Rig::signing_in_with(&key(3));
    rig.trust();
    let refused = reason(rig.dial("true").await);
    assert_eq!(refused, "SSH sign-in was refused");
}

#[tokio::test]
async fn a_pinned_login_uses_only_the_pin() {
    let rig = Rig::new();
    let known_hosts = rig.dir.join("pinned_known_hosts");
    std::fs::write(
        &known_hosts,
        line("maxhq-devbox", rig.host_key.public_key()),
    )
    .unwrap();
    let pin = PinnedSsh {
        host: DEVBOX.into(),
        port: PORT,
        user: "dev".into(),
        key_file: rig.dir.join("id_ed25519"),
        known_hosts,
        alias: "maxhq-devbox".into(),
    };
    // The config's files would refuse it: nothing is in `~/known_hosts`.
    let conn = rig
        .masters
        .dial("devbox", None, Some(&pin), "maxd proxy --peer x")
        .await
        .unwrap();
    assert_eq!(read_all(conn).await, "ran maxd proxy --peer x\n");
}

#[tokio::test]
async fn hosts_that_arent_ssh_hosts_are_refused() {
    let rig = Rig::new();
    let config = Rig::config("true");
    let refused = rig
        .masters
        .dial("-oProxyCommand=x", Some(&config), None, "maxd proxy")
        .await;
    assert_eq!(reason(refused), "that isn't an SSH host name");
    assert_eq!(rig.connections(), 0);
}

/// Your files on a Windows machine.
fn windows_env() -> Env {
    Env {
        home: Some(PathBuf::from(r"C:\Users\dev")),
        user: Some("dev".into()),
        auth_sock: None,
        program_data: Some(PathBuf::from(r"C:\ProgramData")),
    }
}

#[test]
fn a_plan_follows_what_the_windows_ssh_prints() {
    let config = SshConfig::parse(
        "user dev\n\
         hostname devbox.example\n\
         port 2222\n\
         connecttimeout 5\n\
         stricthostkeychecking accept-new\n\
         identitiesonly yes\n\
         identityagent none\n\
         identityfile ~/.ssh/id_ecdsa\n\
         identityfile ~/.ssh/id_%r_%h\n\
         identityfile ~/.ssh/id_%C\n\
         userknownhostsfile ~/.ssh/known_hosts ~/.ssh/known_hosts2\n\
         globalknownhostsfile __PROGRAMDATA__/ssh/ssh_known_hosts\n",
    );
    let plan = Plan::from_config("devbox", &config, &windows_env()).unwrap();
    let path = |text: &str| PathBuf::from(text);
    assert_eq!(
        plan,
        Plan {
            host: "devbox.example".into(),
            port: 2222,
            user: "dev".into(),
            // `%C` is a hash this doesn't make, so that file is left out.
            key_files: vec![
                path(r"C:\Users\dev/.ssh/id_ecdsa"),
                path(r"C:\Users\dev/.ssh/id_dev_devbox.example"),
            ],
            agent: None,
            identities_only: true,
            policy: Policy::AcceptNew,
            name: "[devbox.example]:2222".into(),
            known_hosts: vec![
                path(r"C:\Users\dev/.ssh/known_hosts"),
                path(r"C:\Users\dev/.ssh/known_hosts2"),
            ],
            global_known_hosts: vec![path(r"C:\ProgramData/ssh/ssh_known_hosts")],
            principal: "devbox.example".into(),
            connect_timeout: Duration::from_secs(5),
            proxy: Proxy::Direct,
        }
    );
}

#[test]
fn a_plan_finds_the_agent_and_the_login() {
    let env = Env {
        auth_sock: Some("/tmp/agent.sock".into()),
        ..windows_env()
    };
    let config = SshConfig {
        host_name: "devbox.example".into(),
        ..SshConfig::default()
    };
    let plan = Plan::from_config("ops@devbox", &config, &env).unwrap();
    assert_eq!(plan.user, "ops");
    assert_eq!(plan.port, 22);
    assert_eq!(plan.name, "devbox.example");
    assert_eq!(plan.principal, "devbox.example");
    assert_eq!(plan.agent.as_deref(), Some("/tmp/agent.sock"));
    assert_eq!(plan.policy, Policy::Strict);
    assert_eq!(plan.connect_timeout, CONNECT_TIMEOUT);

    let named = SshConfig {
        identity_agent: Some("~/agent".into()),
        host_key_alias: Some("box".into()),
        ..config.clone()
    };
    let plan = Plan::from_config("devbox", &named, &env).unwrap();
    assert_eq!(plan.user, "dev");
    assert_eq!(plan.name, "box");
    assert_eq!(plan.principal, "box");
    assert_eq!(plan.agent.as_deref(), Some(r"C:\Users\dev/agent"));
}

#[test]
fn without_ssh_the_defaults_stand_in() {
    let config = fallback("ops@devbox.example:2200");
    assert_eq!(config.user.as_deref(), Some("ops"));
    assert_eq!(config.host_name, "devbox.example");
    assert_eq!(config.port, Some(2200));
    assert!(config
        .identity_files
        .contains(&"~/.ssh/id_ed25519".to_owned()));
    assert_eq!(config.known_hosts_files[0], "~/.ssh/known_hosts");
    let plan = Plan::from_config("ops@devbox.example:2200", &config, &windows_env()).unwrap();
    assert_eq!(plan.name, "[devbox.example]:2200");
    assert_eq!(plan.key_files.len(), DEFAULT_KEYS.len());
    assert_eq!(plan.proxy, Proxy::Direct);
}

#[test]
fn tokens_ssh_cant_fill_drop_the_path() {
    let env = Env {
        home: None,
        ..windows_env()
    };
    let tokens = Tokens {
        env: &env,
        host: "devbox",
        user: "dev",
    };
    assert_eq!(tokens.expand("~/.ssh/id"), None);
    assert_eq!(
        tokens.expand("C:/keys/%r-100%%"),
        Some(PathBuf::from("C:/keys/dev-100%"))
    );
    assert_eq!(tokens.expand("C:/keys/%"), None);
}
