// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `maxd`, the daemon on every device. `maxd run` watches the agents here
//! and serves what it sees on a local socket, a Unix socket or on Windows
//! a named pipe, `maxd proxy` carries that socket over SSH, and `maxd
//! service` keeps `maxd run` going in your login session. `maxd hold` keeps one agent running for `maxd`, which starts it.
//! `maxd guest` runs inside a container workspace, and `maxd host quiesce`
//! winds agents down before the device restarts.

use std::ffi::OsString;
use std::future::Future;
use std::io::{self, IsTerminal, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use maxhq_core::db::OpenError;
use maxhq_core::paths;
use maxhq_os::fsmode;
use maxhq_os::ipc::LocalStream;
use maxhq_os::stop::Stops;
use maxhq_protocol::agents::ClientRole;
use maxhq_protocol::frame::{self, Frame, FrameDecoder};
use maxhq_protocol::ids::{ClientId, IdempotencyKey};
use maxhq_protocol::message::{ActionOutcome, ClientHello, ClientInfo};
use maxhq_protocol::{ClientMessage, OLDEST_PROTOCOL_VERSION, PROTOCOL_VERSION};
use maxhq_protocol::{ProtocolRange, ServerMessage};
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::runtime::Runtime;
use tokio::task::JoinHandle;
use tracing::{error, info, warn};
use tracing_subscriber::EnvFilter;

use crate::db::Db;
use crate::hub::Hub;
use crate::identity::IdentityError;
use crate::server::BindError;
use crate::service::{Action, Clis, ServiceError, Setup, System, SystemHolders, Uninstall};
use crate::test_instance::Instance;

mod acp_agents;
mod acp_registry;
mod admission;
mod app_keys;
// The lease tools and test hosts call it once they're wired in.
#[allow(dead_code)]
mod agent_device;
mod agents;
mod attachments;
mod changes;
mod checkout;
mod clean_up;
mod cli_notices;
mod clone;
mod codesign;
mod db;
mod diagnostics;
mod disks;
mod doctext;
mod drafts;
// The session manager doesn't call the Claude driver yet.
#[allow(dead_code)]
mod drive;
mod files;
mod find;
mod fleet;
mod folder_trust;
mod folders;
mod forge;
mod github_events;
mod gitlab_events;
mod guarded;
mod guest;
mod guestlink;
mod hooks;
mod host;
mod hosts;
mod hub;
mod identity;
mod ignores;
mod incus;
mod later;
mod leases;
mod limits;
mod local_models;
mod making;
mod memory;
mod model_lists;
mod moves;
mod netaccess;
mod notes;
mod notices;
mod observe;
mod own_projects;
mod peers;
mod phones;
mod picture;
mod ports;
mod posix_path;
mod power;
mod proxy;
// The PR requests and tools refuse until the watcher and handlers read
// through it.
#[allow(dead_code)]
mod pulls;
mod push;
// XC runs the recipe. Sessions in containers don't prepare accounts
// through it yet.
#[allow(dead_code)]
mod recipe;
mod reset_notice;
mod run_gates;
mod saves;
mod search;
// XH's and XI's secret store. Nothing reads ChatGPT sign-ins from it
// before XI's Codex broker.
#[allow(dead_code)]
mod secrets;
mod server;
mod service;
mod session;
mod sidecar;
mod skills;
mod sshkey;
mod tasks;
mod terminals;
mod test_instance;
mod thumbnail;
mod tools;
mod transfer;
mod tunnel;
mod turns;
mod usage;
mod vital;
mod work;
mod workflow;
mod workspace;
mod worktrees;
mod wsl;

/// Set to anything to run `maxd` without its observers and usage checks,
/// so tests of the binary see only what they make.
const NO_OBSERVERS_ENV: &str = "MAXD_NO_OBSERVERS";

/// How long stopping waits for tasks that are writing to the database.
const SHUTDOWN_WAIT: Duration = Duration::from_secs(2);

/// The exit code `maxd service status` gives when `maxd` isn't running, as
/// init scripts do.
const NOT_RUNNING: u8 = 3;

/// What `maxd --help` prints.
const USAGE: &str = "usage:
  maxd run                 watch the agents here and serve them on the socket
  maxd run --test-instance
                           run a throwaway maxd in MAXD_DATA, a new or empty
                           folder, for a test phone to pair with on loopback;
                           it writes the code to pair-code there
  maxd proxy               join stdin and stdout to the socket, for ssh
  maxd proxy --guest-ssh <workspace>
                           join stdin and stdout to a container's SSH, for
                           an editor's Remote-SSH
  maxd proxy --ssh         serve SSH on stdin and stdout as this user, for
                           an editor that reaches a WSL distro through its PC
  maxd proxy --wsl <distro> [--ssh | --guest-ssh <workspace>]
                           the same, through wsl.exe, for the maxd in this
                           PC's WSL distro
  maxd proxy --peer <device>
                           join stdin and stdout to the socket for another
                           device's maxd; that device's key runs this
  maxd proxy --phone <phone>
                           the same for a paired phone; its key runs this
  maxd proxy --pair <pair> the same for a phone that pairs; the one-time
                           key runs this
  maxd authorize-key <public key> [--app <app key> <label>]
                           let MaxHQ's key run maxd proxy here and, while
                           this device trusts no app key, trust the app's;
                           setup runs this
  maxd service install [--desktop]
                           run maxd now and at every login; with
                           --desktop, as the desktop app's maxd, which
                           runs the dispatcher on Linux too
  maxd service uninstall [--delete-data]
                           stop maxd, end the agents it ran and what else
                           it started, and remove the service; with
                           --delete-data, delete its data and logs too
  maxd service status      say whether maxd is installed and running
  maxd service start       start maxd's service once it's installed
  maxd service stop        stop maxd until you next log in
  maxd service restart     stop maxd and start it again
  maxd service start-at <boot | login>
                           on a Mac set up without the app, start maxd when
                           the Mac starts, or after you log in; through sudo
  maxd mcp --key-file <path>
                           serve the agent tools on stdin and stdout, for
                           a tool outside MaxHQ, with the key in that file
  maxd hold <folder>       keep one agent running; maxd starts these
  maxd guest               run inside a container workspace, as root
  maxd guest --test-host   run inside a test container, answering leases
  maxd guest token codex   print a Codex access token, for Codex
  maxd guest codex <program> [args...]
                           fetch Codex's model catalog, then run Codex
  maxd guest git-credential get
                           git's credential helper, for github.com and
                           the workspace's own GitLab
  maxd guest github-token  print a token for the workspace's repo, for gh
  maxd guest gitlab-token  print the token for the workspace's GitLab project
  maxd guest glab <program> [args...]
                           run glab with that token and its GitLab
  maxd guest work <folder> <work folder>
                           pack and land agents' work, as the agent's user
  maxd guest probe <targets.json>
                           try each target and print what answered
  maxd host check          compare this host with its maxhq-host.toml
  maxd host apply          fix what needs no root, as the service user
  maxd host apply --system [--yes]
                           the root part on Debian and Ubuntu, through sudo;
                           --yes goes ahead without asking
  maxd host render <item> --spec <file>
                           print a file the root part makes from a spec:
                           json, prepare, egress or memory-low
  maxd host quiesce --window <20m>
                           wind agents down, then wait for them; only root
                           may, as the shutdown unit runs it
  maxd update watch --build <build>
                           put the old maxd back if <build> never comes up;
                           an update starts this
  maxd launch <program>    run <program> run and start it again; Windows's
                           logon task runs this
  maxd --build             print this binary's build
  maxd --version

MAXD_SOCKET sets the socket path, MAXD_DATA the data folder, and RUST_LOG
how much maxd run logs.";

/// Picks the subcommand.
fn main() -> ExitCode {
    // `hold` takes a folder, which needn't be UTF-8, so it's checked before
    // the arguments become strings.
    let args_os: Vec<OsString> = std::env::args_os().skip(1).collect();
    if args_os.first().is_some_and(|first| first == "hold") {
        return maxhq_hold::run_holder(&args_os[1..]);
    }
    // The child that reads a document's text, which isn't for people to run.
    if args_os
        .first()
        .is_some_and(|first| first == doctext::SUBCOMMAND)
    {
        return doctext::run(&args_os[1..]);
    }
    // The logon task's launcher, given maxd.exe's path, which needn't be
    // UTF-8 either.
    if args_os
        .first()
        .is_some_and(|first| first == maxhq_core::service::LAUNCH_SUBCOMMAND)
    {
        return match &args_os[1..] {
            [program] => match service::task::launch(Path::new(program)) {
                Ok(()) => ExitCode::SUCCESS,
                Err(err) => {
                    eprintln!("maxd launch: {err}");
                    ExitCode::FAILURE
                }
            },
            _ => usage_error(),
        };
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["run"] => run(Instance::Service),
        ["run", test_instance::FLAG] => run(Instance::Test),
        ["proxy"] => proxy(),
        ["proxy", "--peer", device] => match proxy::device(device) {
            Some(device) => proxy_as(&ClientMessage::Peer { device }),
            None => usage_error(),
        },
        ["proxy", "--phone", phone] => match proxy::phone(phone) {
            Some(phone) => proxy_as(&ClientMessage::Phone { phone }),
            None => usage_error(),
        },
        ["proxy", "--pair", pair] => match proxy::pair(pair) {
            Some(pair) => proxy_as(&ClientMessage::Pair { pair }),
            None => usage_error(),
        },
        ["proxy", rest @ ..] => match proxy::parse(rest) {
            Some(mode) => proxy_with(mode),
            None => usage_error(),
        },
        ["authorize-key", kind, key, "--app", app, label] => {
            authorize_key(&format!("{kind} {key}"), Some((app, label)))
        }
        ["authorize-key", key, "--app", app, label] => authorize_key(key, Some((app, label))),
        ["authorize-key", kind, key] => authorize_key(&format!("{kind} {key}"), None),
        ["authorize-key", key] => authorize_key(key, None),
        ["service", "uninstall", "--delete-data"] => {
            service(Action::Uninstall { delete_data: true })
        }
        ["service", "install", "--desktop"] => service(Action::Install { desktop: true }),
        ["service", "start-at", when] => match Action::parse(&format!("start-at {when}")) {
            Some(action) => service(action),
            None => usage_error(),
        },
        ["service", action] => match Action::parse(action) {
            Some(action) => service(action),
            None => usage_error(),
        },
        ["mcp", "--key-file", path] => agents::mcp::run(Path::new(path), true),
        ["mcp", "--key-file", path, agents::NO_GUIDANCE] => {
            agents::mcp::run(Path::new(path), false)
        }
        // The probe runs on the host, so it isn't the guest role's.
        ["guest", "probe", targets] => workspace::probe(Path::new(targets)),
        ["guest", rest @ ..] => guest::main(rest).unwrap_or_else(usage_error),
        ["host", "check"] => host_check(),
        ["host", "apply"] => host_apply(),
        ["host", "apply", "--system"] => host_apply_system(false),
        ["host", "apply", "--system", "--yes"] => host_apply_system(true),
        ["host", "render", item, "--spec", spec] => match host::render(item, Path::new(spec)) {
            Ok(text) => {
                print!("{text}");
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("maxd host render: {err}");
                ExitCode::FAILURE
            }
        },
        ["host", "quiesce", "--window", _] if cfg!(windows) => {
            eprintln!("maxd host quiesce: this is for Linux hosts, whose shutdown unit runs it");
            ExitCode::FAILURE
        }
        ["host", "quiesce", "--window", window] => match parse_window(window) {
            Some(window) => quiesce(window),
            None => usage_error(),
        },
        ["update", "watch", "--build", build] => update_watch(build),
        ["--build"] => match identity::build() {
            Some(build) => {
                println!("{build}");
                ExitCode::SUCCESS
            }
            None => {
                eprintln!("maxd --build: couldn't read this binary");
                ExitCode::FAILURE
            }
        },
        ["--version" | "-V"] => {
            println!(
                "maxd {} (protocol {PROTOCOL_VERSION}, oldest {OLDEST_PROTOCOL_VERSION})",
                env!("CARGO_PKG_VERSION")
            );
            ExitCode::SUCCESS
        }
        ["--help" | "-h" | "help"] => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        _ => usage_error(),
    }
}

/// `maxd update watch`: waits for the new build to say it's healthy, and
/// puts this one back if it never does.
fn update_watch(build: &str) -> ExitCode {
    let Some(layout) = fleet::update::Layout::from_env() else {
        eprintln!("maxd update watch: HOME isn't set");
        return ExitCode::FAILURE;
    };
    let setup = match Setup::from_env() {
        Ok(setup) => setup,
        Err(err) => return service_failed(&err),
    };
    let mut services = fleet::update::SystemServices {
        manager: setup.manager,
        uid: setup.uid,
        runner: System,
    };
    match fleet::update::watch(
        &layout,
        build,
        fleet::update::HEALTHY_WAIT,
        fleet::update::WATCH_POLL,
        &mut services,
    ) {
        Ok(watched) => {
            info!(?watched, "the update watch is over");
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("maxd update watch: {err}");
            ExitCode::FAILURE
        }
    }
}

/// Prints the usage for arguments `maxd` doesn't know.
fn usage_error() -> ExitCode {
    eprintln!("{USAGE}");
    ExitCode::from(2)
}

/// Why `maxd run` couldn't start or had to stop.
#[derive(Debug, Error)]
enum RunError {
    /// Neither `MAXD_SOCKET` nor the usual folder gives a socket path.
    #[error("couldn't work out where the socket goes. Set MAXD_SOCKET to a path")]
    NoSocket,
    /// There's no home folder to keep the database in.
    #[error("couldn't find a folder for maxd's data. Is HOME set?")]
    NoDataDir,
    /// The async runtime couldn't start.
    #[error("couldn't start: {0}")]
    Runtime(io::Error),
    /// Another `maxd` holds the socket, or it couldn't be made.
    #[error(transparent)]
    Bind(#[from] BindError),
    /// The data folder couldn't be made.
    #[error("couldn't make {}: {source}", path.display())]
    DataDir {
        /// The data folder.
        path: PathBuf,
        /// What went wrong.
        source: io::Error,
    },
    /// The database couldn't be opened.
    #[error("couldn't open {}: {source}", path.display())]
    Db {
        /// The database file.
        path: PathBuf,
        /// What went wrong.
        source: OpenError,
    },
    /// The database couldn't be read.
    #[error("couldn't read {}: {source}", path.display())]
    Seen {
        /// The database file.
        path: PathBuf,
        /// What went wrong.
        source: rusqlite::Error,
    },
    /// The device ID couldn't be read or made.
    #[error(transparent)]
    Identity(#[from] IdentityError),
    /// The secrets folder couldn't be made or read.
    #[error("couldn't open {}: {source}", path.display())]
    Secrets {
        /// The secrets folder.
        path: PathBuf,
        /// What went wrong.
        source: io::Error,
    },
    /// The stop signals couldn't be caught, or on Windows the stop
    /// endpoint served.
    #[error("couldn't listen for stop signals: {0}")]
    Signals(io::Error),
    /// A test instance couldn't start as one.
    #[error("{0}")]
    TestInstance(String),
    /// Something `maxd` can't serve without panicked.
    #[error("maxd stopped because {0} crashed")]
    Crashed(&'static str),
}

/// `maxd run`. Serves until SIGINT or SIGTERM, or on Windows a request to
/// its stop endpoint, then removes the socket. On macOS the device's own
/// also stops once the app it came in has been deleted, and then uninstalls
/// itself. `maxd run --test-instance` runs a throwaway one, as
/// [`test_instance`] says.
fn run(instance: Instance) -> ExitCode {
    let log = if instance.test() { Ok(()) } else { own_log() };
    init_logging();
    if let Err(err) = log {
        warn!(%err, "couldn't open the log, so maxd writes none");
    }
    // A test instance logs to whoever started it, never the service's log.
    if !instance.test() {
        rotate_log();
    }
    if let Err(err) = maxhq_os::proc::raise_open_files() {
        warn!(%err, "couldn't raise the limit on open files");
    }
    // The build is read from the program's file, so read it before an app
    // update can put a newer `maxd` there. Read later, a `maxd` still
    // running the old program would report the new build, and the app
    // couldn't tell it needs a restart.
    if identity::build().is_none() {
        warn!("couldn't read this program, so maxd reports no build");
    }
    let runtime = match multi_thread_runtime() {
        Ok(runtime) => runtime,
        Err(err) => return fail(&RunError::Runtime(err)),
    };
    let started = Instant::now();
    let served = catch_unwind(AssertUnwindSafe(|| runtime.block_on(serve(instance))));
    runtime.shutdown_timeout(SHUTDOWN_WAIT);
    // A panic that didn't come from a task of its own came from `serve`.
    match served.unwrap_or(Ok(Stopped::Crashed("its main task"))) {
        Ok(Stopped::Asked) => ExitCode::SUCCESS,
        // 0 on Unix, where the service manager starts it again anyway.
        Ok(Stopped::Restart) => {
            ExitCode::from(u8::try_from(maxhq_core::service::RESTART_EXIT).unwrap_or(1))
        }
        Ok(Stopped::AppDeleted) => {
            remove_self();
            ExitCode::SUCCESS
        }
        Ok(Stopped::Crashed(name)) => {
            let code = fail(&RunError::Crashed(name));
            vital::stay_down(started.elapsed());
            code
        }
        Err(err) => fail(&err),
    }
}

/// Sends what `maxd` writes to its log, for the LaunchDaemon, which has no
/// log of its own ([`service::boot::open_log`]).
fn own_log() -> io::Result<()> {
    if std::env::var_os(service::boot::OWN_LOG_ENV).is_none_or(|value| value != "1") {
        return Ok(());
    }
    let home = maxhq_os::home::home_dir()
        .ok_or_else(|| io::Error::other("the home folder isn't known"))?;
    let log = service::boot::open_log(&service::log_file(&home))?;
    maxhq_os::proc::send_output_to(&log)
}

/// Moves launchd's log of `maxd` aside once it's past
/// [`service::LOG_LIMIT`], and sends what `maxd` writes to a fresh one.
/// systemd's journal trims itself, and its output is no file. On Windows
/// the launcher moves the log aside before it starts `maxd`, so there's no
/// launchd log here to move.
fn rotate_log() {
    let Some(home) = maxhq_os::home::home_dir() else {
        return;
    };
    let Ok(writing) = maxhq_os::proc::stderr_file() else {
        return;
    };
    let log = service::log_file(&home);
    match service::rotate_log(&log, &writing, service::LOG_LIMIT) {
        Ok(Some(fresh)) => {
            let _ = maxhq_os::proc::send_output_to(&fresh);
            info!("started a new log, with the last one beside it");
        }
        Ok(None) => {}
        Err(err) => warn!(%err, "couldn't move the log aside"),
    }
}

/// Logs why `maxd run` stopped, for the service log.
fn fail(err: &RunError) -> ExitCode {
    error!("{err}");
    ExitCode::FAILURE
}

/// The runtime `maxd run` serves on, with a thread per core.
fn multi_thread_runtime() -> io::Result<Runtime> {
    maxhq_os::rt::workers().build()
}

/// Logs to stderr, which launchd writes to the log file and systemd to the
/// journal.
fn init_logging() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(io::stderr)
        .with_ansi(io::stderr().is_terminal())
        .init();
}

/// Makes the data folder, or closes one that's open to others. It holds the
/// database and the sessions' records, so only its owner may read it. One left
/// by an older maxd or made by another program can be wider, and `create` leaves
/// an existing folder as it is. Failing to close it warns and carries on, as
/// maxd can still run in a folder it doesn't own.
fn private_data_dir(data: &Path) -> io::Result<()> {
    fsmode::private_dir_all(data)?;
    let mode = fsmode::mode_of(&std::fs::metadata(data)?) & 0o777;
    if mode & 0o077 != 0 {
        warn!(
            path = %data.display(),
            mode = %format!("{mode:o}"),
            "the data folder was open to others, so maxd closed it"
        );
        if let Err(err) = fsmode::set_mode(data, 0o700) {
            warn!(path = %data.display(), %err, "couldn't close the data folder");
        }
    }
    Ok(())
}

/// Sets up the hub and serves until asked to stop.
async fn serve(instance: Instance) -> Result<Stopped, RunError> {
    // A test instance keeps everything, its socket included, in a folder
    // of its own, so it checks that folder before it takes the socket.
    if instance.test() {
        test_instance::data_dir().map_err(RunError::TestInstance)?;
    }
    // Take the socket before anything else, so a second maxd stops here
    // and leaves the first one's files alone.
    let socket = paths::socket().ok_or(RunError::NoSocket)?;
    let listener = server::bind(&socket)?;

    let data = paths::data_dir().ok_or(RunError::NoDataDir)?;
    private_data_dir(&data).map_err(|source| RunError::DataDir {
        path: data.clone(),
        source,
    })?;
    let db_path = data.join(db::FILE);
    let db = Db::open(&db_path).map_err(|source| RunError::Db {
        path: db_path.clone(),
        source,
    })?;
    db.hold_in(data.join(clean_up::hold::DIR));
    let seen = db.seen().map_err(|source| RunError::Seen {
        path: db_path,
        source,
    })?;
    let mut device = identity::device(&data)?;
    if instance.test() {
        test_instance::NAME.clone_into(&mut device.name);
    }
    info!(
        device = %device.id,
        name = %device.name,
        boot = %device.boot_id.0,
        socket = %listener.path().display(),
        "maxd {} serving",
        env!("CARGO_PKG_VERSION")
    );
    let hub = Hub::new(device, seen);
    hub.remember_models(db.clone());
    hub.remember_deleted(&db);
    hub.remember_ended(db.clone());
    // A test instance runs in temp folders, whose projects are its point.
    if !instance.test() {
        let home = maxhq_os::home::home_dir();
        hub.scratch_folders(own_projects::scratch_folders(home.as_deref()));
    }
    if instance.test() {
        let port = test_instance::free_port()
            .map_err(|err| RunError::TestInstance(format!("couldn't find a free port: {err}")))?;
        let settings = test_instance::settings(hub.device(), port);
        test_instance::keep_settings(&hub, &db, settings).map_err(RunError::TestInstance)?;
    }

    let secrets_path = data.join(secrets::DIR);
    let secrets = secrets::Secrets::open(secrets_path.clone(), hub.clone()).map_err(|source| {
        RunError::Secrets {
            path: secrets_path,
            source,
        }
    })?;
    secrets::install(secrets.clone());
    // A test instance has no accounts to check and pushes to no phone.
    if !instance.test() {
        spawn_task("the GitHub App check", secrets.clone().run());
        spawn_task(
            "the Cursor API key check",
            secrets.clone().check_cursor_key(),
        );
        start_push(&hub, &data);
    }
    spawn_task(
        "the notification log",
        notices::watch(hub.clone(), db.clone()),
    );
    spawn_task(
        "the reset notices",
        reset_notice::watch(hub.clone(), db.clone()),
    );
    spawn_task(
        "the notices of CLI updates",
        cli_notices::watch(hub.clone(), db.clone()),
    );
    // A test instance holds no sign-in, so it never watches.
    if !instance.test() {
        spawn_task(
            "the watch for PRs that merge by themselves",
            pulls::waits::watch(hub.clone(), db.clone()),
        );
        spawn_task(
            "the watch for runs that wait on you",
            run_gates::watch(
                hub.clone(),
                db.clone(),
                vec![
                    Arc::new(secrets::GithubGates(secrets.clone())),
                    Arc::new(secrets::GitlabGates::new(secrets.clone())),
                ],
            ),
        );
    }
    let phones = start_phones(&hub, &db, &data, instance);
    let addresses: netaccess::listener::Addresses = if instance.test() {
        Arc::new(test_instance::loopback)
    } else {
        Arc::new(netaccess::addrs::private)
    };
    start_network_access(&hub, &db, &data, &socket, addresses);
    if let (true, Some(phones)) = (instance.test(), phones) {
        let (hub, data) = (hub.clone(), data.clone());
        tokio::spawn(async move {
            match test_instance::write_code_when_listening(hub, phones, data.clone()).await {
                Ok(()) => info!(
                    file = %data.join(test_instance::CODE_FILE).display(),
                    "wrote the pairing code for a test phone"
                ),
                Err(err) => error!("can't pair a test phone: {err}"),
            }
        });
    }
    let acp_store = acp_agents::AcpAgents::open(hub.clone(), db.clone(), secrets.clone());
    acp_agents::install(acp_store.clone());
    let skill_store = Arc::new(skills::store::SkillStore::under(&data));
    let library = skills::Library::open(
        hub.clone(),
        db.clone(),
        skill_store.clone(),
        &data,
        Arc::new(session::clock::SystemClock),
    );
    skills::install(library.clone());
    skills::globals::wire(skill_store.clone(), Arc::new(library.clone()));
    spawn_task("the skill library", library.watch());

    leases::detect::install(leases::detect::Detector::new(
        leases::detect::HostSystem,
        leases::detect::Paths::under(&data),
    ));
    let clock: Arc<dyn session::clock::Clock> = Arc::new(session::clock::SystemClock);
    // The Linux test host and the macOS test VM reach their guests once
    // the links exist.
    let lease_guests = later::Later::new();
    let runtime = paths::runtime_dir().unwrap_or_else(|| data.clone());
    // A test instance is a test host's guest, and leases nothing itself.
    let test_backends = if instance.test() {
        Vec::new()
    } else {
        test_backends(&data, &runtime, &clock, &lease_guests)
    };
    let test_hosts = leases::TestHosts::open(hub.clone(), db.clone(), clock, test_backends);
    leases::install(test_hosts.clone());
    spawn_task("the test hosts", test_hosts.watch());

    let incus = incus::Incus::new(incus::SOCKET);
    let holds = Arc::new(maxhq_hold::Holds::from_env().ok_or(RunError::NoDataDir)?);
    // A holder's row goes in before its folder, so a folder with no row is
    // one maxd dropped.
    let (sweep, kept) = (holds.clone(), db.clone());
    tokio::task::spawn_blocking(move || {
        match sweep.sweep(|session| kept.has_holder(session).unwrap_or(true)) {
            Ok(0) => {}
            Ok(removed) => info!(removed, "removed the files of holders maxd dropped"),
            Err(err) => warn!(%err, "couldn't sweep the holders' folders"),
        }
    });
    let owners = session::Owners::default();
    let linked = link_guests(
        &hub,
        holds.clone(),
        &owners,
        data.join(attachments::DIR),
        GuestSetup {
            runtime: runtime.clone(),
            codex: Arc::new(guestlink::ChatGptSignIn),
            github: Arc::new(guestlink::GithubApp),
            gitlab: Arc::new(guestlink::GitlabProjects),
            containers: Arc::new(workspace::ThroughIncus::new(incus.clone())),
            guest_binary: guestlink::guest_binary(),
            keepalive: guestlink::Config::KEEPALIVE,
            skills: Some(skill_store.clone()),
        },
    );
    lease_guests.set(Arc::downgrade(&linked.guests));
    spawn_task("the port and tunnel links", linked.links.clone().run());

    let containers = cfg!(target_os = "linux").then(|| incus.clone());
    let pools = containers.clone();
    // A test instance watches nothing on the machine: its agents, CLIs,
    // usage and workspaces aren't the test's.
    let watched = !instance.test() && std::env::var_os(NO_OBSERVERS_ENV).is_none();
    let monitor = watched
        .then(|| diagnostics::Monitor::start(hub.clone(), holds.clone(), containers.clone()));
    let agent_clis = watched.then(|| {
        let registry = Arc::new(tools::Npm::new());
        tools::Tools::start(hub.clone(), db.clone(), containers.clone(), registry)
    });
    let registry = acp_registry::Registry::open(
        hub.clone(),
        db.clone(),
        acp_store,
        agent_clis.as_ref().map_or_else(
            || Arc::new(tools::install::Unbuilt) as Arc<dyn tools::install::Installer>,
            tools::Tools::installer,
        ),
        &data,
    );
    acp_registry::install(registry.clone());
    if watched {
        spawn_task("the ACP registry", registry.watch());
        local_models::start(hub.clone(), db.clone(), &data, true);
    }
    skills::deliver::install(skills::deliver::Delivery::open(
        hub.clone(),
        db.clone(),
        skill_store.clone(),
        containers,
        data.join("skills/workspaces"),
        Arc::new(skills::globals::always_locked),
        Some(linked.guests.clone()),
    ));

    let mut config = workspace::Config::new(incus, hub.clone(), db.clone(), runtime, data.clone());
    config.links = linked.guests.clone();
    config.caps = workspace::Caps::read();
    let workspaces = workspace::Manager::new(config);
    workspace::install(workspaces.clone());
    let running = data.join("clones.json");
    let left = clone::left_in(&running);
    let clones = clone::install(hub.clone(), db.clone(), running);
    let makes = making::Makes::new(making::Parts {
        hub: hub.clone(),
        db: db.clone(),
        dir: data.join("making"),
        containers: Some(workspaces.clone()),
        clones: clones.clone(),
        git: "git".into(),
        home: maxhq_os::home::home_dir(),
    });
    worktrees::show(&db, &hub);
    let kept = data.to_owned();
    tokio::task::spawn_blocking(move || files::mend(&kept));
    spawn_task(
        "the cloned folders' restore",
        clone::restore(hub.clone(), db.clone(), clones, left),
    );

    if instance.test() {
        info!("a test instance watches nothing");
    } else if !watched {
        info!("{NO_OBSERVERS_ENV} is set, so nothing is watched");
    } else {
        spawn_task("the workspace manager", workspace::run(workspaces.clone()));
        // Each observer says when it has first reported everything, so the
        // session manager knows an agent it doesn't see is gone. All are
        // counted before any starts.
        let claude_pass = hub.first_pass();
        let codex_pass = hub.first_pass();
        let incus_pass = hub.first_pass();
        spawn_task(
            "the Claude Code observer",
            observe::claude::run(hub.clone(), claude_pass),
        );
        spawn_task(
            "the Codex observer",
            observe::codex::run(hub.clone(), codex_pass),
        );
        spawn_task(
            "the Incus observer",
            observe::incus::run(hub.clone(), incus_pass),
        );
        spawn_task("the places moves make", makes.clone().run());
        spawn_task("the host check", host::publish(hub.clone()));
        spawn_task("the Claude usage check", usage::claude::run(hub.clone()));
        spawn_task("the Codex usage check", usage::codex::run(hub.clone()));
        spawn_task("the Cursor login check", usage::cursor::run(hub.clone()));
        spawn_task("the WSL distro list", wsl::publish(hub.clone()));
        spawn_task("the Mac service check", service::mac::publish(hub.clone()));
        spawn_task(
            "the watch on the disks",
            disks::watch(hub.clone(), db.clone(), data.clone(), pools),
        );
    }

    let hooks_port = hooks::port(&data).map_err(|source| RunError::DataDir {
        path: data.join(hooks::PORT_FILE),
        source,
    })?;
    let masters = paths::runtime_dir().map(|runtime| peer_masters(&runtime));
    // A test instance links to no other device.
    let files = if instance.test() {
        None
    } else {
        peers::Files::system()
    };
    let peers = files.map(|files| {
        let pins = maxhq_client::pinned::Pins::default();
        let client = maxhq_client::Client::peers(pins.clone(), masters);
        peers::Peers::new(
            hub.device().id,
            files,
            db.clone(),
            Arc::new(session::clock::SystemClock),
            client,
            pins,
        )
    });
    let peer_calls: Arc<dyn agents::PeerCalls> = match &peers {
        Some(peers) => Arc::new(peers.clone()),
        None => Arc::new(agents::NoPeers),
    };
    let reach = tokio::sync::watch::Sender::new(hooks::Reach {
        port: Some(hooks_port),
        ..hooks::Reach::default()
    });
    let workflows = workflow::Shared::default();
    workflows.envs.set_library(data.join("workflows"));
    let notes = notes::Notes::new(db.clone(), hub.clone());
    notes::install(notes.clone());
    tokio::spawn({
        let notes = notes.clone();
        async move { notes.show_all().await }
    });
    let terminals = terminals::Terminals::wire(
        maxhq_hold::Terminals::from_env().ok_or(RunError::NoDataDir)?,
        hub.clone(),
    );
    // Terminal requests wait for the return from here, since the server
    // takes connections before it runs.
    let restore = terminals
        .terminals
        .as_ref()
        .map(terminals::Terminals::restoring);
    let saves = saves::Saves::new(data.join(saves::DIR), db.clone());
    spawn_task("the saved files' upkeep", saves.clone().watch(hub.clone()));
    spawn_task(
        "the old attachments' upkeep",
        attachments::watch(hub.clone(), db.clone(), data.join(attachments::DIR)),
    );
    let sessions = session::start(session::Config {
        hub: hub.clone(),
        db: db.clone(),
        holders: linked.guests.clone(),
        vendors: Arc::new(session::vendors::Wired {
            pictures: Some(data.join(attachments::DIR)),
        }),
        clock: Arc::new(session::clock::SystemClock),
        attachments: data.join(attachments::DIR),
        resume: data.join("resume"),
        timelines: data.join("timelines"),
        search: search::Index::open(data.join(search::FILE)),
        power: power::system(),
        owners,
        ports: linked.holders.clone(),
        unsaved: Arc::new(workspaces.clone()),
        workspaces: Arc::new(workspaces.clone()),
        credentials: Arc::new(secrets.clone()),
        files: Arc::new(linked.transfers.clone()),
        peers: peer_calls,
        leases: leases::installed(),
        keys: data.join(agents::KEYS_DIR),
        hooks: Arc::new(hooks::Installed),
        funnel: reach.subscribe(),
        workflows: workflows.clone(),
        notes: notes.clone(),
        dispatcher: (!instance.test() && session::dispatcher::wanted())
            .then(|| session::dispatcher::home(&hub, &data))
            .flatten(),
        terminals,
        checks: Arc::new(session::SystemChecker),
        task_checks: Arc::new(tasks::check::SystemChecks),
        gauge: Arc::new(session::SystemGauge),
        saves,
        makes: makes.clone(),
    });
    if watched {
        let folders = Arc::new(sessions.clone());
        let clean_up = clean_up::CleanUp::new(hub.clone(), db.clone(), folders);
        clean_up::install(clean_up.clone());
        spawn_task("the clean-up", clean_up.clone().watch());
        spawn_task("worktrees coming back", clean_up.put_back_for_sessions());
    }
    // The terminals a previous maxd left come back once the manager runs,
    // so it hears of the runs that ended meanwhile.
    if let Some(restore) = restore {
        spawn_task("the terminals' return", restore);
    }
    workflow::install(
        hub.clone(),
        workflows,
        Arc::new(session::clock::SystemClock),
    );
    // Moves run where container workspaces do.
    if cfg!(target_os = "linux") {
        moves::install(workspace::mover(workspaces, sessions.clone(), db.clone()));
    }
    sessions.watch_pulls(pulls::source::forges(Arc::new(secrets.clone())));
    skills::deliver::watch(Arc::new(sessions.clone()));
    // Proposals found before a restart come back. A container's wait for
    // its guest, so they come back on its next turn or scan.
    tokio::spawn(skills::deliver::look_at_start());
    let webhooks = hooks::Webhooks::new(hooks::Parts {
        db: db.clone(),
        tasks: Arc::new(sessions.clone()),
        edits: Arc::new(sessions.clone()),
        secrets: Arc::new(secrets.clone()),
        funnels: hooks::funnels(hooks_port),
        reach,
        links: peers.as_ref().map_or_else(
            || tokio::sync::watch::channel(Default::default()).1,
            peers::Peers::links,
        ),
        clock: Arc::new(session::clock::SystemClock),
    });
    hooks::install(webhooks.clone(), hooks_port);
    if let Some(peers) = peers {
        peers.serve_with(Arc::new(sessions.clone()));
        peers.notes_with(notes);
        peers.models_with(Arc::new(local_models::Shares));
        tasks::targets::tell(
            Arc::new(peers.clone()),
            tasks::Tasks::watch(&sessions),
            hub.device().id,
            Arc::new(session::clock::SystemClock),
        );
        peers::install(peers);
    }
    {
        let sessions = sessions.clone();
        secrets.on_signed_in(move |account| sessions.signed_in(account));
    }
    {
        let sessions = sessions.clone();
        local_models::on_run(move |account| sessions.local_run(account));
    }
    let (github_problems, github_hooks) = github_events::install(github_events::Wiring {
        sessions: &sessions,
        webhooks: webhooks.clone(),
        github: Arc::new(secrets.clone()),
        db: db.clone(),
        device: hub.device().id,
    });
    let (gitlab_problems, gitlab_hooks) = gitlab_events::install(gitlab_events::Wiring {
        tasks: &sessions,
        webhooks,
        reads: Arc::new(secrets.clone()),
        hooks: Arc::new(secrets),
        db: db.clone(),
        device: hub.device().id,
    });
    sessions.follow_problems(gitlab_events::merged(github_problems, gitlab_problems));
    sessions.follow_webhooks(gitlab_events::merged(github_hooks, gitlab_hooks));

    {
        let sessions = sessions.clone();
        spawn_task(
            "the watch for refilled Claude limits",
            usage::refill::watch(hub.clone(), move |account| sessions.reset_used(account)),
        );
    }
    if let Some(agent_clis) = &agent_clis {
        agent_clis.follow_with(Arc::new(sessions.clone()));
    }
    if let Some(monitor) = &monitor {
        let sessions = sessions.clone();
        monitor.on_reading(move |reading| sessions.usage(reading));
    }
    fleet::install(fleet::Fleet {
        // A test instance never updates itself.
        layout: if instance.test() {
            None
        } else {
            fleet::update::Layout::from_env()
        },
        attachments: data.join(attachments::DIR),
        guest_binary: guestlink::guest_binary(),
        guests: Some(linked.guests.clone()),
        monitor,
        tools: agent_clis,
    });

    let keys = app_keys::AppKeys::open(data.join(phones::DIR), hub.device().id);
    keys.publish_to(hub.clone());
    let mut stops = Stops::listen(&socket).map_err(RunError::Signals)?;
    let (transfers, tunnels) = (linked.transfers, linked.tunnels);
    let stopped = tokio::select! {
        () = listener.serve(hub, db, sessions.clone(), transfers, tunnels, keys) => Stopped::Asked,
        stopped = stops.next() => match stopped {
            maxhq_os::stop::Stopped::Asked => {
                info!("asked to stop");
                Stopped::Asked
            }
            maxhq_os::stop::Stopped::Interrupted => {
                info!("interrupted");
                Stopped::Asked
            }
            maxhq_os::stop::Stopped::Restart => {
                info!("asked to restart");
                Stopped::Restart
            }
        },
        () = fleet::exit_requested() => {
            info!("restarting into an update");
            Stopped::Restart
        }
        () = app_deleted(instance) => {
            info!("the app maxd came in was deleted, so maxd stops and uninstalls itself");
            Stopped::AppDeleted
        }
        name = vital::crashed() => Stopped::Crashed(name),
    };
    // Held agents keep running in their holders, and the next maxd
    // reconnects to them.
    sessions.shutdown().await;
    // The links' SSH masters would outlive it, each with a folder.
    peers::shutdown().await;
    // Dropping the listener removes the socket file.
    drop(listener);
    Ok(stopped)
}

/// Ends once the app the device's `maxd` came in has been deleted. A test
/// instance runs from wherever it was put, so for it this never ends.
async fn app_deleted(instance: Instance) {
    if instance.test() {
        std::future::pending().await
    } else {
        service::app_watch::app_deleted().await;
    }
}

/// The machines this device leases out for tests.
fn test_backends(
    data: &Path,
    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))] runtime: &Path,
    clock: &Arc<dyn session::clock::Clock>,
    lease_guests: &later::Later<std::sync::Weak<guestlink::Guests>>,
) -> Vec<Arc<dyn leases::backend::TestBackend>> {
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut backends: Vec<Arc<dyn leases::backend::TestBackend>> = vec![
        #[cfg(target_os = "macos")]
        Arc::new(leases::mac_host::MacHost::on_this_mac(data)),
        Arc::new(leases::emulator::Emulator::on_host(
            data.to_owned(),
            clock.clone(),
        )),
    ];
    #[cfg(target_os = "macos")]
    for vm in leases::mac_vm::MacVm::on_this_mac(
        data,
        runtime.to_owned(),
        Arc::new(lease_guests.clone()),
        Arc::new(lease_guests.clone()),
    ) {
        backends.push(Arc::new(vm));
    }
    if cfg!(target_os = "linux") {
        backends.push(Arc::new(leases::incus::IncusTest::wired(Arc::new(
            lease_guests.clone(),
        ))));
    }
    backends
}

/// Where the links' SSH masters go under `runtime`, once the folders a
/// `maxd` before this one left there are gone. Nothing else removes them,
/// and this one holds the socket, so none is still in use.
fn peer_masters(runtime: &Path) -> PathBuf {
    let swept = maxhq_client::masters::sweep(runtime);
    if swept > 0 {
        info!(swept, "removed the SSH master folders an earlier maxd left");
    }
    maxhq_client::masters::peer_dir(runtime)
}

/// Why [`serve`] stopped.
enum Stopped {
    /// A signal or the listener ended it.
    Asked,
    /// An update, or a request to restart: what runs `maxd` starts it
    /// again.
    Restart,
    /// The app this `maxd` came in was deleted.
    AppDeleted,
    /// The task named, which `maxd` can't serve without, panicked.
    Crashed(&'static str),
}

/// Uninstalls the service of a `maxd` whose app was deleted, and ends the
/// agents its holders kept. The data stays, in case you install the app
/// again.
fn remove_self() {
    let setup = match Setup::from_env_as_running() {
        Ok(setup) => setup,
        Err(err) => {
            warn!(%err, "couldn't uninstall maxd");
            return;
        }
    };
    let how = Uninstall {
        itself: true,
        ..Uninstall::new(false)
    };
    let result = service::uninstall(
        &setup,
        how,
        &Clis::find(),
        &mut System,
        &mut SystemHolders,
        &mut |line| info!("{line}"),
    );
    if let Err(err) = result {
        warn!(%err, "maxd didn't uninstall itself fully");
    }
}

/// What the guest links need from the rest of the device, besides the
/// session manager and the transfers.
struct GuestSetup {
    /// `maxd`'s runtime folder, which holds each proxy socket.
    runtime: PathBuf,
    /// The Codex token broker.
    codex: Arc<dyn guestlink::CodexTokens>,
    /// The GitHub token broker.
    github: Arc<dyn guestlink::GithubTokens>,
    /// The GitLab token broker.
    gitlab: Arc<dyn guestlink::GitlabTokens>,
    /// What reaches a container without its guest.
    containers: Arc<dyn guestlink::Containers>,
    /// The guest binary it installs.
    guest_binary: Option<PathBuf>,
    /// How often each guest is pinged.
    keepalive: Duration,
    /// The skill store uploads land in.
    skills: Option<Arc<dyn maxhq_core::skills::store::TreeStore>>,
}

/// The guest links and what they join.
struct Linked {
    /// The holders here and in each guest, and the links to the guests.
    guests: Arc<guestlink::Guests>,
    /// Uploads and downloads, here and through the guest links.
    transfers: transfer::Transfers,
    /// Every forward and stream.
    tunnels: tunnel::Tunnels,
    /// The hub between the guest links, the tunnels and the ports.
    links: ports::Links,
    /// Where the session manager says what it holds, for the port watch.
    holders: ports::HolderWatch,
}

/// Builds the guest links over `local`, this device's holders. Each link
/// answers token requests only for sessions `owners` places in its own
/// workspace. The transfers send through the links and the links hand
/// guest messages to the transfers, so the transfers get the links once
/// they exist.
fn link_guests(
    hub: &Hub,
    local: Arc<dyn session::holders::Holders>,
    owners: &session::Owners,
    attachments: PathBuf,
    with: GuestSetup,
) -> Linked {
    let later = later::Later::new();
    let transfers = transfer::Transfers::new(transfer::Config {
        guests: Arc::new(later.clone()),
        skills: with.skills,
        ..transfer::Config::local(hub.clone(), attachments)
    });
    let tunnels = tunnel::Tunnels::new(hub.clone());
    let holders = ports::HolderWatch::new();
    let links = ports::Links::new(hub.clone(), tunnels.clone(), holders.clone());
    let guests = Arc::new(guestlink::Guests::new(
        local,
        guestlink::Config {
            runtime: with.runtime,
            device: hub.device().id,
            owners: Arc::new(owners.clone()),
            codex: with.codex,
            github: with.github,
            gitlab: with.gitlab,
            containers: with.containers,
            guest_binary: with.guest_binary,
            files: Arc::new(transfers.clone()),
            tunnels: Arc::new(links.clone()),
            keepalive: with.keepalive,
        },
    ));
    later.set(Arc::downgrade(&guests));
    Linked {
        guests,
        transfers,
        tunnels,
        links,
        holders,
    }
}

/// Starts pushing to phones. A device that can't keeps running without it.
fn start_push(hub: &Hub, data: &Path) {
    let apns = match push::Apns::new() {
        Ok(apns) => apns,
        Err(err) => {
            error!("can't push to phones: {err}");
            return;
        }
    };
    let folder = match secrets::files::Folder::open(data.join(push::DIR)) {
        Ok(folder) => folder,
        Err(err) => {
            error!("can't push to phones: {err}");
            return;
        }
    };
    let fcm = match push::Fcm::new() {
        Ok(fcm) => fcm,
        Err(err) => {
            error!("can't push to phones: {err}");
            return;
        }
    };
    let clock = Arc::new(session::clock::SystemClock);
    let services = push::Services {
        apns,
        apns_key: Arc::new(secrets::apns_key),
        fcm,
        fcm_key: Arc::new(secrets::fcm_key),
    };
    let push = push::Push::open(hub.clone(), folder, clock, services);
    push::install(push.clone());
    spawn_task("the phone pushes", push.watch());
}

/// Starts letting phones in. A device without a home folder, or that
/// can't keep the phones, runs without them. A test instance lets them in
/// through a file in its own folder, and its first phone may do everything.
fn start_phones(hub: &Hub, db: &Db, data: &Path, instance: Instance) -> Option<phones::Phones> {
    let keys = if instance.test() {
        data.join(test_instance::KEYS_FILE)
    } else {
        let Some(home) = maxhq_os::home::home_dir() else {
            error!("can't pair phones: the home folder isn't known");
            return None;
        };
        maxhq_core::authorized_keys::file_here(&home)
    };
    let folder = match secrets::files::Folder::open(data.join(phones::DIR)) {
        Ok(folder) => folder,
        Err(err) => {
            error!("can't pair phones: {err}");
            return None;
        }
    };
    let phones = phones::Phones::open(
        hub.clone(),
        folder,
        db.clone(),
        keys,
        Arc::new(session::clock::SystemClock),
    );
    let phones = if instance.test() {
        phones.first_gets_everything()
    } else {
        phones
    };
    phones::install(phones.clone());
    Some(phones)
}

/// Network access, which listens while the device's switch is on.
fn start_network_access(
    hub: &Hub,
    db: &Db,
    data: &Path,
    socket: &Path,
    addresses: netaccess::listener::Addresses,
) {
    let folder = match secrets::files::Folder::open(data.join(netaccess::DIR)) {
        Ok(folder) => folder,
        Err(err) => {
            error!("can't offer network access: {err}");
            return;
        }
    };
    let access = netaccess::Access::open(
        hub.clone(),
        db.clone(),
        Arc::new(session::clock::SystemClock),
    );
    netaccess::install(access.clone());
    spawn_task(
        "network access",
        netaccess::listener::run(netaccess::listener::Parts {
            access,
            folder,
            socket: socket.to_owned(),
            caps: netaccess::listener::Caps::STANDARD,
            addresses,
        }),
    );
}

/// Runs `task` and logs how it ends. Observers return at once on a device
/// with nothing for them to watch, and a panic in one leaves the rest
/// running. [`vital::spawn`] runs what the rest can't do without.
fn spawn_task(name: &'static str, task: impl Future<Output = ()> + Send + 'static) {
    tokio::spawn(panicked(name, tokio::spawn(task)));
}

/// Waits for the task called `name` to end and logs how. Answers whether it
/// panicked.
async fn panicked(name: &'static str, task: JoinHandle<()>) -> bool {
    match task.await {
        Ok(()) => info!("{name} has nothing more to do"),
        Err(err) if err.is_panic() => {
            error!("{name} crashed and has stopped");
            return true;
        }
        Err(_) => {}
    }
    false
}

/// `maxd proxy`. As a key's forced command, it runs only the proxy the
/// client asked for in SSH_ORIGINAL_COMMAND.
fn proxy() -> ExitCode {
    match proxy::forced(std::env::var_os("SSH_ORIGINAL_COMMAND").as_deref()) {
        Ok(mode) => proxy_with(mode),
        Err(err) => {
            eprintln!("maxd proxy: {err}");
            ExitCode::FAILURE
        }
    }
}

/// `maxd proxy --peer`, `--phone` or `--pair`, which another device's, a
/// phone's or a one-time pairing key runs.
fn proxy_as(first: &ClientMessage) -> ExitCode {
    if let Err(err) = proxy::forced_peer(std::env::var_os("SSH_ORIGINAL_COMMAND").as_deref()) {
        eprintln!("maxd proxy: {err}");
        return ExitCode::FAILURE;
    }
    let Some(socket) = paths::socket() else {
        eprintln!("maxd proxy: {}", RunError::NoSocket);
        return ExitCode::FAILURE;
    };
    match proxy::run_as(&socket, first) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("maxd proxy: {err}");
            ExitCode::FAILURE
        }
    }
}

/// `maxd authorize-key`: adds the line that lets `public_key` run only
/// `maxd proxy` to the `authorized_keys` sshd reads for this account, once. With `app`, an app key
/// and its label, the device trusts that key too while it trusts none.
fn authorize_key(public_key: &str, app: Option<(&str, &str)>) -> ExitCode {
    // Checked first, so a bad app key changes nothing.
    let app = match app.map(|(key, label)| (app_keys::canonical(key), label)) {
        Some((None, _)) => {
            eprintln!("maxd authorize-key: the app key isn't base64url of 32 bytes");
            return ExitCode::FAILURE;
        }
        Some((Some(key), label)) => Some((key, label)),
        None => None,
    };
    let Some(home) = maxhq_os::home::home_dir() else {
        eprintln!("maxd authorize-key: the home folder isn't known");
        return ExitCode::FAILURE;
    };
    let file = maxhq_core::authorized_keys::file_here(&home);
    let added =
        maxhq_core::authorized_keys::line_here(&home.display().to_string(), public_key, None)
            .and_then(|line| {
                maxhq_core::authorized_keys::add(&file, &line)
                    .map_err(|err| maxhq_core::authorized_keys::add_failed(&file, &line, &err))
            });
    let trusted = added.and_then(|_| match app {
        Some((key, label)) => trust_app_key(&key, label),
        None => Ok(()),
    });
    match trusted {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("maxd authorize-key: {err}");
            ExitCode::FAILURE
        }
    }
}

/// Trusts the app key `key` as setup's, unless the device trusts one
/// already. Then the app asks for it when it connects, so setup still
/// succeeds.
fn trust_app_key(key: &str, label: &str) -> Result<(), String> {
    let data = paths::data_dir().ok_or_else(|| RunError::NoDataDir.to_string())?;
    private_data_dir(&data).map_err(|source| {
        RunError::DataDir {
            path: data.clone(),
            source,
        }
        .to_string()
    })?;
    let device = identity::device_id(&data).map_err(|err| err.to_string())?;
    let keys = app_keys::AppKeys::open(data.join(phones::DIR), device);
    match keys.enroll(key, label, app_keys::Asker::Setup) {
        Ok(app_keys::Decision::Ask) => {
            eprintln!(
                "maxd authorize-key: this device already trusts an app key, so it didn't add \
                 this one. MaxHQ asks for it when it connects."
            );
            Ok(())
        }
        Ok(_) => Ok(()),
        Err(err) => Err(format!("couldn't add the app key: {err}")),
    }
}

/// `maxd proxy`, carrying what `mode` says.
fn proxy_with(mode: proxy::Mode) -> ExitCode {
    let carried = match mode {
        proxy::Mode::Wsl { distro, inner } => {
            proxy::run_wsl(&distro, &inner).map_err(|err| err.to_string())
        }
        proxy::Mode::Ssh => paths::data_dir()
            .ok_or_else(|| RunError::NoDataDir.to_string())
            .and_then(|data| guest::serve_stdio(&data)),
        proxy::Mode::Plain | proxy::Mode::GuestSsh(_) => {
            let Some(socket) = paths::socket() else {
                eprintln!("maxd proxy: {}", RunError::NoSocket);
                return ExitCode::FAILURE;
            };
            match mode {
                proxy::Mode::GuestSsh(workspace) => proxy::run_guest_ssh(&socket, workspace),
                _ => proxy::run(&socket),
            }
            .map_err(|err| err.to_string())
        }
    };
    match carried {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("maxd proxy: {err}");
            ExitCode::FAILURE
        }
    }
}

/// `maxd service install`, `uninstall`, `status`, `start`, `stop`,
/// `restart` or `start-at`.
fn service(action: Action) -> ExitCode {
    if let Some(done) = service_as_root(action) {
        return done;
    }
    let mut setup = match Setup::from_env() {
        Ok(setup) => setup,
        Err(err) => return service_failed(&err),
    };
    let mut runner = System;
    let report = match action {
        Action::Install { desktop } => {
            setup.desktop |= desktop;
            service::install(&setup, &mut runner)
        }
        Action::Start => service::start(&setup, &mut runner),
        Action::Stop => service::stop(&setup, &mut runner),
        Action::Restart => service::restart(&setup, &mut runner),
        Action::StartAt(_) if setup.manager != service::Manager::Launchd => {
            Err(ServiceError::NotAMac)
        }
        Action::StartAt(starts) => Err(ServiceError::StartAtNeedsAdmin(
            maxhq_core::service::start_at_command(starts),
        )),
        Action::Uninstall { delete_data } => {
            // Each line goes out as it's done, since ending agents and
            // stopping processes can take a while.
            let result = service::uninstall(
                &setup,
                Uninstall::new(delete_data),
                &Clis::find(),
                &mut runner,
                &mut SystemHolders,
                &mut |line| println!("{line}"),
            );
            result.map(|()| Vec::new())
        }
        Action::Status => {
            return match service::status(&setup, &mut runner) {
                Ok(status) => {
                    print!("{status}");
                    if status.running() {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::from(NOT_RUNNING)
                    }
                }
                Err(err) => service_failed(&err),
            };
        }
    };
    service_report(report)
}

/// The parts of `maxd service` that root does on a Mac, for you through
/// `sudo`: a change of when `maxd` starts, and an uninstall of one that
/// starts with the Mac. `None` for the rest, which runs as you.
fn service_as_root(action: Action) -> Option<ExitCode> {
    if !cfg!(target_os = "macos") || !maxhq_os::proc::is_root() {
        return None;
    }
    let mut runner = service::boot::RootSystem;
    let mut setup = || {
        let sudo = std::env::var("SUDO_UID").ok();
        let owner = service::boot::Owner::of(sudo.as_deref(), &mut runner)?;
        let exe = std::env::current_exe()
            .and_then(std::fs::canonicalize)
            .map_err(|source| ServiceError::Lookup {
                what: "the maxd program",
                source,
            })?;
        let setup = Setup::for_owner(&owner, exe, std::env::var_os("PATH").as_deref());
        Ok::<_, ServiceError>((setup, owner))
    };
    let setup = match action {
        Action::StartAt(_) | Action::Uninstall { .. } => setup(),
        _ => return None,
    };
    let report = setup.and_then(|(setup, owner)| match action {
        Action::StartAt(starts) => service::boot::start_at(&setup, &owner, starts, &mut runner),
        Action::Uninstall { delete_data } => {
            service::boot::uninstall(&setup, delete_data, &mut runner)
        }
        _ => Ok(Vec::new()),
    });
    Some(service_report(report))
}

/// Prints what a service action did, or why it failed.
fn service_report(report: Result<Vec<String>, ServiceError>) -> ExitCode {
    match report {
        Ok(lines) => {
            for line in lines {
                println!("{line}");
            }
            ExitCode::SUCCESS
        }
        Err(err) => service_failed(&err),
    }
}

/// Prints why a service action failed.
fn service_failed(err: &ServiceError) -> ExitCode {
    eprintln!("maxd service: {err}");
    ExitCode::FAILURE
}

/// `maxd host check`: prints each item and exits nonzero unless all are
/// fine.
fn host_check() -> ExitCode {
    let checked = maxhq_os::rt::block_on(async {
        let env = host::Env::this_device()?;
        let loaded = host::load(&env)?;
        let device = maxhq_protocol::ids::DeviceId::generate();
        let report = host::report(&env, device).await?;
        Ok::<_, String>((loaded.source, report))
    })
    .unwrap_or_else(|err| Err(format!("couldn't start: {err}")));
    match checked {
        Ok((source, report)) => {
            println!("{}", host::source_line(&source));
            for item in &report.items {
                println!("{}", host::line(item));
            }
            if host::all_ok(&report) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Err(err) => {
            eprintln!("maxd host check: {err}");
            ExitCode::FAILURE
        }
    }
}

/// `maxd host apply`: the part that needs no root.
fn host_apply() -> ExitCode {
    let applied = maxhq_os::rt::block_on(async {
        let env = host::Env::this_device()?;
        let loaded = host::load(&env)?;
        let device = maxhq_protocol::ids::DeviceId::generate();
        let report = host::report(&env, device).await?;
        let done =
            host::apply_user(&env, &loaded.spec, &report.items, None, host::Restart::Now).await?;
        let after = host::report(&env, device).await?;
        Ok::<_, String>((done, after))
    })
    .unwrap_or_else(|err| Err(format!("couldn't start: {err}")));
    match applied {
        Ok((done, after)) => {
            if done.is_empty() {
                println!("Nothing maxd can fix by itself.");
            }
            for line in done {
                println!("{line}");
            }
            for item in after.items.iter().filter(|item| item.fix.is_some()) {
                println!("{}", host::line(item));
            }
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("maxd host apply: {err}");
            ExitCode::FAILURE
        }
    }
}

/// `maxd host apply --system`: the root part, after you say yes.
fn host_apply_system(yes: bool) -> ExitCode {
    let env = match host::system::service_env(Path::new("/")) {
        Ok(env) => env,
        Err(err) => {
            eprintln!("maxd host apply --system: {err}");
            return ExitCode::FAILURE;
        }
    };
    let mut confirm = || {
        print!("Go ahead? [y/N] ");
        let _ = io::stdout().flush();
        let mut answer = String::new();
        io::stdin().read_line(&mut answer).is_ok() && matches!(answer.trim(), "y" | "Y" | "yes")
    };
    let ask = if yes {
        host::system::Ask::Yes
    } else if io::stdin().is_terminal() {
        host::system::Ask::Terminal(&mut confirm)
    } else {
        host::system::Ask::NoTerminal
    };
    match host::system::apply(&env, &mut System, ask, &mut io::stdout()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("maxd host apply --system: {err}");
            ExitCode::FAILURE
        }
    }
}

/// `maxd host quiesce`: sends `WindDown` to this device's `maxd`, then
/// waits until every held agent has wound down or the window closes. With
/// no `maxd` running, nothing needs to wind down. `maxd` takes it only from
/// root, which the shutdown unit runs it as.
fn quiesce(window: Duration) -> ExitCode {
    let Some(socket) = paths::socket() else {
        eprintln!("maxd host quiesce: can't tell where maxd's socket is");
        return ExitCode::FAILURE;
    };
    let asked = maxhq_os::rt::block_on(quiesce_at(&socket, window))
        .unwrap_or_else(|err| Err(format!("couldn't start: {err}")));
    match asked {
        Ok(None) => {
            println!("maxd isn't running, so no agents need to wind down");
            ExitCode::SUCCESS
        }
        Ok(Some(ActionOutcome::Done)) => {
            println!("the agents have wound down");
            ExitCode::SUCCESS
        }
        Ok(Some(ActionOutcome::Refused { reason })) => {
            eprintln!("maxd host quiesce: {reason}");
            if !maxhq_os::proc::is_root() {
                eprintln!(
                    "maxd host quiesce: maxd takes this only from root, as the shutdown unit runs \
                     it, or from the app"
                );
            }
            ExitCode::FAILURE
        }
        Ok(Some(other)) => {
            eprintln!("maxd host quiesce: maxd answered {other:?}");
            ExitCode::FAILURE
        }
        Err(err) => {
            eprintln!("maxd host quiesce: {err}");
            ExitCode::FAILURE
        }
    }
}

/// Asks the `maxd` at `socket` to wind its agents down, and gives its
/// answer, or none when no `maxd` runs there.
async fn quiesce_at(socket: &Path, window: Duration) -> Result<Option<ActionOutcome>, String> {
    let mut stream = match LocalStream::connect(socket).await {
        Ok(stream) => stream,
        Err(err)
            if matches!(
                err.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) =>
        {
            return Ok(None);
        }
        Err(err) => return Err(format!("couldn't reach maxd: {err}")),
    };
    wind_down(&mut stream, window)
        .await
        .map(Some)
        .map_err(|err| err.to_string())
}

/// Asks `maxd` to wind its agents down and waits for the answer, which
/// comes when the window closes at the latest.
async fn wind_down(stream: &mut LocalStream, window: Duration) -> io::Result<ActionOutcome> {
    // A minute past the window covers a busy loop.
    let patience = window + Duration::from_secs(60);
    let key = IdempotencyKey::generate();
    let hello = ClientMessage::Hello(ClientHello {
        protocol: ProtocolRange::OURS,
        client: ClientInfo {
            name: "maxd host quiesce".into(),
            version: env!("CARGO_PKG_VERSION").into(),
        },
        client_id: ClientId::generate(),
        role: ClientRole::App,
        device_name: None,
    });
    let ask = ClientMessage::WindDown {
        key,
        window_secs: u32::try_from(window.as_secs()).unwrap_or(u32::MAX),
    };
    let mut out = Vec::new();
    for message in [hello, ask] {
        frame::encode_message(&mut out, &message).map_err(io::Error::other)?;
    }
    stream.write_all(&out).await?;
    let mut decoder = FrameDecoder::new();
    let mut buf = [0; 8192];
    loop {
        while let Some(frame) = decoder.next_frame().map_err(io::Error::other)? {
            let Frame::Message(json) = frame else {
                continue;
            };
            if let Ok(ServerMessage::ActionResult {
                key: answered,
                outcome,
            }) = serde_json::from_slice(json)
                && answered == key
            {
                return Ok(outcome);
            }
        }
        let read = tokio::time::timeout(patience, stream.read(&mut buf))
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "maxd didn't answer in time"))??;
        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "maxd closed the connection before the agents wound down",
            ));
        }
        decoder.push(&buf[..read]);
    }
}

/// A window such as `90s`, `20m`, `1h` or `1d`, written as the host
/// spec's `shutdown.quiesce_window` is, so the NixOS module passes it on.
fn parse_window(text: &str) -> Option<Duration> {
    maxhq_core::host_spec::Span::try_from(text.to_owned())
        .ok()
        .map(|span| Duration::from_secs(span.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn mode(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;

        std::fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[test]
    fn the_data_folder_is_private_however_it_got_there() {
        use std::fs::Permissions;
        use std::os::unix::fs::PermissionsExt;

        let dir = testing::TempDir::new();

        // A new folder, under folders that don't exist yet.
        let new = dir.path().join("a").join("data");
        private_data_dir(&new).unwrap();
        assert_eq!(mode(&new), 0o700);

        // One a parent process or an older maxd left open.
        let open = dir.path().join("open");
        std::fs::create_dir(&open).unwrap();
        std::fs::set_permissions(&open, Permissions::from_mode(0o755)).unwrap();
        std::fs::write(open.join("kept"), "kept").unwrap();
        private_data_dir(&open).unwrap();
        assert_eq!(mode(&open), 0o700);
        assert!(open.join("kept").exists());

        // And again at the next start.
        private_data_dir(&open).unwrap();
        assert_eq!(mode(&open), 0o700);
    }

    #[test]
    fn windows_take_a_unit() {
        assert_eq!(parse_window("20m"), Some(Duration::from_secs(1200)));
        assert_eq!(parse_window("90s"), Some(Duration::from_secs(90)));
        assert_eq!(parse_window("1h"), Some(Duration::from_secs(3600)));
        assert_eq!(parse_window("1d"), Some(Duration::from_secs(86_400)));
        for bad in ["20", "m", "0m", "-5m", "20 m", "20min", ""] {
            assert_eq!(parse_window(bad), None, "{bad}");
        }
    }
}

/// Helpers for this crate's tests.
#[cfg(test)]
mod testing {
    use std::fs;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::time::{Duration, Instant};

    /// How long a test gives a program it wrote itself to start and answer,
    /// unless that limit is what it tests. macOS checks each new executable
    /// before its first run, one after another, and that took over a second
    /// each while builds kept it busy.
    pub const PROGRAM_WITHIN: Duration = Duration::from_secs(60);

    /// Waits until `check` holds, for at most [`PROGRAM_WITHIN`], and says
    /// whether it did.
    pub async fn settles(mut check: impl FnMut() -> bool) -> bool {
        let until = Instant::now() + PROGRAM_WITHIN;
        while !check() {
            if Instant::now() > until {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        true
    }

    /// A valid PNG of 69 bytes whose header claims 16,777,216 pixels a side.
    /// Its pixels would take a petabyte, and failing to allocate them aborts
    /// the whole process.
    pub const HUGE_PNG: [u8; 69] = *b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\x01\0\0\0\x01\0\0\0\x08\x06\0\0\0\xf1f\xb1\xd4\0\0\0\x0cIDATx\x9cc`\xa0\x0c\0\0\0@\0\x01\xb74|\xef\0\0\0\0IEND\xaeB`\x82";

    /// Runs the test `name` over in a process of its own, for a test whose
    /// failure would abort the process, and panics unless it passes there.
    /// Answers true here, where the test is done, and false in that process,
    /// where it goes on.
    pub fn apart(name: &str) -> bool {
        const MARK: &str = "MAXD_TEST_APART";
        if std::env::var_os(MARK).is_some() {
            return false;
        }
        let out = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name])
            .env(MARK, "1")
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&out.stdout);
        let errors = String::from_utf8_lossy(&out.stderr);
        assert!(
            out.status.success() && said.contains("1 passed"),
            "{name} ended with {} on its own:\n{said}\n{errors}",
            out.status
        );
        true
    }

    /// The Unix path `path` as an absolute one on this system too: itself
    /// on Unix, and on drive C: on Windows, where an absolute path starts
    /// with a drive.
    pub fn absolute(path: &str) -> String {
        if cfg!(windows) {
            format!("C:{path}")
        } else {
            path.to_owned()
        }
    }

    /// `parts` joined as this system joins `PATH`.
    pub fn path_of(parts: &[&str]) -> String {
        std::env::join_paths(parts).unwrap().into_string().unwrap()
    }

    /// Writes the sh script `text` as the program `name` in `dir` and gives
    /// the path that starts it, which on Unix is the script itself. Windows
    /// starts no script by itself, so there it's `name.cmd` beside the
    /// script, which hands it to Git Bash. A test with a fake program needs
    /// Git for Windows there, as the CI runner has.
    pub fn fake_program(dir: &Path, name: &str, text: &str) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let script = dir.join(name);
        fs::write(&script, text).unwrap();
        maxhq_os::fsmode::set_mode(&script, 0o755).unwrap();
        if cfg!(unix) {
            return script;
        }
        let bash = maxhq_os::git_bash::find().expect("a fake program needs Git Bash");
        // Git Bash reads a Windows path best with forward slashes. The
        // launcher names no `%~dp0` path, so it isn't taken for an npm shim.
        let script = script.to_string_lossy().replace('\\', "/");
        let launcher = dir.join(format!("{name}.cmd"));
        let line = format!("@\"{}\" \"{script}\" %*\r\n", bash.display());
        fs::write(&launcher, line).unwrap();
        launcher
    }

    /// The Unix tool `name`, for a test whose child must be one process:
    /// on Windows the copy Git for Windows keeps beside its Git Bash, since
    /// a fake program there is cmd.exe and Git Bash, and ending cmd.exe
    /// leaves Git Bash running.
    pub fn tool(name: &str) -> PathBuf {
        let beside_bash = || {
            let bash = maxhq_os::git_bash::find()?;
            let bin = bash.parent()?;
            let file = format!("{name}.exe");
            let usr = bin.parent()?.join("usr").join("bin").join(&file);
            [bin.join(&file), usr]
                .into_iter()
                .find(|path| path.is_file())
        };
        let found = if cfg!(windows) { beside_bash() } else { None };
        found.unwrap_or_else(|| PathBuf::from(name))
    }

    /// Links the folder `target` at `link`: with a symlink, or on Windows
    /// with a junction, which anyone may make.
    pub fn folder_link(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            let made = Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .args([link, target])
                .output()
                .unwrap();
            assert!(made.status.success(), "{made:?}");
        }
    }

    /// `dir` as a relative path from where this test runs, the way a
    /// relative entry on `PATH` reads. The tests that use it make Unix
    /// programs.
    #[cfg(unix)]
    pub fn from_here(dir: &Path) -> PathBuf {
        let here = fs::canonicalize(std::env::current_dir().unwrap()).unwrap();
        let dir = fs::canonicalize(dir).unwrap();
        let mut relative = PathBuf::new();
        for _ in 1..here.components().count() {
            relative.push("..");
        }
        relative.push(dir.strip_prefix("/").unwrap());
        relative
    }

    /// A folder of its own under the system temp folder, removed when
    /// dropped. Its name is short, since macOS allows socket paths of about
    /// 104 bytes.
    pub struct TempDir(PathBuf);

    impl TempDir {
        /// Makes a new, empty folder.
        pub fn new() -> Self {
            loop {
                let id = uuid::Uuid::now_v7().simple().to_string();
                // The end of a v7 UUID is random, and the start is the time.
                let path = std::env::temp_dir().join(format!("maxd-{}", &id[20..]));
                match fs::create_dir(&path) {
                    Ok(()) => return Self(path),
                    Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                    Err(err) => panic!("couldn't make {}: {err}", path.display()),
                }
            }
        }

        /// The folder.
        pub fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Writes the lock that says the skills in the checkout at `root` are as
    /// MaxHQ put them there.
    pub fn lock_skills(root: &Path) {
        use maxhq_core::skills::{disk::DiskFs, lock, tree, LOCK_MIRROR, SKILLS_DIR};
        use maxhq_protocol::ids::SkillSourceId;
        use maxhq_protocol::skills::{LockedSkill, SkillLock};

        let copies = fs::read_dir(root.join(SKILLS_DIR)).unwrap();
        let skills = copies.map(|copy| {
            let copy = copy.unwrap();
            let name = copy.file_name().into_string().unwrap();
            LockedSkill {
                path: name.clone(),
                name,
                source: SkillSourceId::derive("library"),
                commit: None,
                tree: tree::of(&DiskFs, &copy.path()).unwrap(),
                pinned: false,
            }
        });
        let lock = SkillLock {
            skills: skills.collect(),
            ..SkillLock::default()
        };
        fs::write(root.join(LOCK_MIRROR), lock::mirror(&lock)).unwrap();
    }

    /// An output pill for a command that failed, whose text holds a fence
    /// of its own, for the tests that send one to each kind of agent and
    /// read it back.
    pub fn output_pill() -> maxhq_protocol::context::InlineRef {
        maxhq_protocol::context::InlineRef::Output {
            command: "pnpm test --filter cache".to_owned(),
            device_name: "devbox".to_owned(),
            cwd: "~/code/example-app".to_owned(),
            exit_code: Some(1),
            signal: None,
            stopped: false,
            running: false,
            ran_at: maxhq_protocol::time::Timestamp(1_793_368_920_000),
            duration_ms: Some(4_200),
            lines_total: 214,
            text: "FAIL src/cache.test.ts\n```\nexpected 1, got 2\n```\n1 failed".to_owned(),
            terminal: None,
            lines: None,
            follow: None,
        }
    }
}
