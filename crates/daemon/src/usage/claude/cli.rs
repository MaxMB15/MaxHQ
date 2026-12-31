// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Runs `claude` to learn who a config folder's login is, how much of its
//! limits it has used and which models the CLI has for it, and to write a
//! draft you asked for. Each run is a short child process that `maxd`
//! starts, reads and waits for. Only a draft's sends a prompt, and none of
//! them touches a running session.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use maxhq_os::fsmode;
use maxhq_protocol::drafts::DraftAsk;
use maxhq_protocol::model::{Usage, UsageSource};
use maxhq_protocol::time::Timestamp;
use serde::Deserialize;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::time::Instant;

use super::windows::windows;
use crate::drive::claude::entrypoint;
use crate::drive::claude::{claude_here, listed};
use crate::drive::programs;
use crate::model_lists::ModelList;
use crate::observe::claude::config::ConfigDir;

/// How long a run of `claude` gets before it's stopped.
pub const TIMEOUT: Duration = Duration::from_secs(15);

/// The folder under `maxd`'s data folder that `claude` runs in.
const PROBE_FOLDER: &str = "usage-probe";

/// The probe's flags. Session persistence is off, so the probe leaves no
/// transcript, and hooks and MCP servers stay off, so it starts nothing else.
/// Only the user's own settings apply, since project settings can name a
/// command for `claude` to run or a host to send the login to.
const PROBE_ARGS: [&str; 11] = [
    "--output-format",
    "stream-json",
    "--verbose",
    "--input-format",
    "stream-json",
    "--setting-sources",
    "user",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--settings",
    r#"{"disableAllHooks":true}"#,
];

/// A draft's flags. It has no tools, so nothing the text says can make it
/// do anything, and the rest is as the probe's: no transcript, no hooks, no
/// MCP servers and no project's settings.
const DRAFT_ARGS: [&str; 11] = [
    "-p",
    "--output-format",
    "json",
    "--tools",
    "",
    "--setting-sources",
    "user",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--settings",
    r#"{"disableAllHooks":true}"#,
];

/// What a draft's environment adds to the probe's. In safe mode `claude`
/// leaves out the user's own `CLAUDE.md`, skills and plugins, so the model
/// reads what was sent and nothing else. Without a title it doesn't ask the
/// model twice more what to call a session nobody will see. Thinking costs
/// more than it helps in a text this short, and an older `claude` goes by
/// its token count.
const DRAFT_ENV: [(&str, &str); 5] = [
    ("CLAUDE_CODE_SAFE_MODE", "1"),
    ("CLAUDE_CODE_DISABLE_TERMINAL_TITLE", "1"),
    ("CLAUDE_CODE_DISABLE_THINKING", "1"),
    ("MAX_THINKING_TOKENS", "0"),
    ("DISABLE_AUTOUPDATER", "1"),
];

/// Claude Code's name for its smallest model.
const SMALLEST: &str = "haiku";

/// What the probe's environment adds, so `claude` never reaches for an
/// IDE or a claude.ai MCP server. `Cli::command` names the app running it,
/// for every run.
const PROBE_ENV: [(&str, &str); 3] = [
    ("ENABLE_CLAUDEAI_MCP_SERVERS", "false"),
    ("CLAUDE_CODE_AUTO_CONNECT_IDE", "0"),
    ("CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL", "1"),
];

/// The ID of the probe's request for usage.
const REQUEST_ID: &str = "maxd-usage-1";

/// The ID of the probe's request for the CLI's models.
const MODELS_ID: &str = "maxd-models-1";

/// The lines the probe writes to `claude`. They ask for usage, and for the
/// models and the CLI's version, which the reply to `initialize` holds.
const REQUESTS: &str = concat!(
    r#"{"request_id":"maxd-usage-1","type":"control_request","#,
    r#""request":{"subtype":"get_usage","skip_behaviors":true}}"#,
    "\n",
    r#"{"request_id":"maxd-models-1","type":"control_request","#,
    r#""request":{"subtype":"initialize"}}"#,
    "\n"
);

/// The longest failure reason kept, in characters.
const REASON_CHARS: usize = 200;

/// How long the PID of a `claude` that `maxd` ran stays known after it
/// exits. A pass that saw the process just before it ended still leaves it
/// out.
const REMEMBER: Duration = Duration::from_secs(5);

/// The PIDs of the `claude` processes `maxd` runs, each with when it
/// exited, or none while it runs.
static STARTED: Mutex<BTreeMap<u32, Option<std::time::Instant>>> = Mutex::new(BTreeMap::new());

/// Whether `pid` is a `claude` process `maxd` started. The probe registers
/// a session file like any other `claude` process, and the observer uses
/// this to leave it out.
pub fn is_probe(pid: u32) -> bool {
    STARTED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&pid)
        .is_some_and(|exited| remembered(*exited))
}

/// Whether a PID that exited at `exited` is still known.
fn remembered(exited: Option<std::time::Instant>) -> bool {
    exited.is_none_or(|at| at.elapsed() < REMEMBER)
}

/// Holds a PID in [`STARTED`] as running until it's dropped.
struct Registered(u32);

impl Registered {
    /// Adds `pid` to [`STARTED`] and forgets PIDs that exited a while ago.
    fn new(pid: u32) -> Self {
        let mut started = STARTED.lock().unwrap_or_else(PoisonError::into_inner);
        started.retain(|_, exited| remembered(*exited));
        started.insert(pid, None);
        Self(pid)
    }
}

impl Drop for Registered {
    fn drop(&mut self) {
        STARTED
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(self.0, Some(std::time::Instant::now()));
    }
}

/// Who a config folder's login is, as `claude auth status` says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Auth {
    /// Logged in.
    LoggedIn(Identity),
    /// Nobody is logged in.
    LoggedOut,
}

/// The parts of a login an account shows.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Identity {
    /// The login's email.
    pub email: Option<String>,
    /// The organization's name.
    pub organization: Option<String>,
    /// The plan, such as "max".
    pub plan: Option<String>,
    /// Whether it pays by use, as an API key does, or none when it doesn't
    /// say.
    pub by_use: Option<bool>,
}

/// What one probe learned.
#[derive(Debug, PartialEq)]
pub struct Probed {
    /// The login's usage, or why there's none.
    pub usage: Result<Usage, String>,
    /// The CLI's models, or none when it didn't list them.
    pub models: Option<ModelList>,
}

impl Probed {
    /// A probe that got nowhere.
    pub fn failed(reason: String) -> Self {
        Self {
            usage: Err(reason),
            models: None,
        }
    }
}

/// The `claude` program and how long each run of it gets.
#[derive(Clone, Debug)]
pub struct Cli {
    /// The program to run.
    program: PathBuf,
    /// How long a run gets before it's stopped.
    timeout: Duration,
    /// The private folder each run starts in.
    folder: PathBuf,
}

impl Cli {
    /// Runs `program` from `folder`, stopping each run after `timeout`.
    pub fn new(program: PathBuf, timeout: Duration, folder: PathBuf) -> Self {
        Self {
            program,
            timeout,
            folder,
        }
    }

    /// The `claude` on this device, if there is one.
    pub fn find() -> Option<Self> {
        let program = claude_here()?;
        let folder = maxhq_core::paths::data_dir()?.join(PROBE_FOLDER);
        Some(Self::new(program, TIMEOUT, folder))
    }

    /// The same `claude`, stopping each run after `timeout`.
    pub fn within(self, timeout: Duration) -> Self {
        Self { timeout, ..self }
    }

    /// Has a model write what `ask` says, on the plan of the login in
    /// `config`.
    pub async fn write(&self, config: &ConfigDir, ask: &DraftAsk) -> Result<String, String> {
        let mut command = self.command(config);
        private_folder(&self.folder)?;
        let model = ask.model.as_deref().unwrap_or(SMALLEST);
        command
            .args(DRAFT_ARGS)
            .arg(format!("--model={model}"))
            .arg(format!("--system-prompt={}", ask.system))
            .envs(PROBE_ENV)
            .envs(DRAFT_ENV)
            .current_dir(&self.folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = command
            .spawn()
            .map_err(|error| format!("Couldn't start claude: {error}"))?;
        let _running = child.id().map(Registered::new);
        let stdin = child.stdin.take();
        let run = async {
            if let Some(mut stdin) = stdin {
                // One that stopped before it read this says why itself.
                let _ = stdin.write_all(ask.text.as_bytes()).await;
            }
            child.wait_with_output().await
        };
        // Dropping the child on a timeout stops it.
        let output = tokio::time::timeout(self.timeout, run)
            .await
            .map_err(|_| "Claude Code took too long.".to_owned())?
            .map_err(|error| format!("Couldn't read what claude wrote: {error}"))?;
        parse_draft(&output.stdout)
    }

    /// Who the login in `config` is.
    pub async fn auth_status(&self, config: &ConfigDir) -> Result<Auth, String> {
        let mut command = self.command(config);
        private_folder(&self.folder)?;
        command
            .current_dir(&self.folder)
            .args(["auth", "status", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let child = command
            .spawn()
            .map_err(|error| format!("couldn't start claude: {error}"))?;
        let _running = child.id().map(Registered::new);
        // Dropping the child on a timeout stops it.
        let output = tokio::time::timeout(self.timeout, child.wait_with_output())
            .await
            .map_err(|_| "claude auth status took too long".to_owned())?
            .map_err(|error| format!("claude auth status failed: {error}"))?;
        parse_auth(&output.stdout)
    }

    /// Asks `claude` for the usage of the login in `config` and the models
    /// it has for it.
    pub async fn probe(&self, config: &ConfigDir) -> Probed {
        self.ask(config).await.unwrap_or_else(Probed::failed)
    }

    /// [`Cli::probe`], failing when `claude` can't be asked at all.
    async fn ask(&self, config: &ConfigDir) -> Result<Probed, String> {
        let mut command = self.command(config);
        private_folder(&self.folder)?;
        command
            .args(PROBE_ARGS)
            .envs(PROBE_ENV)
            .current_dir(&self.folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = command
            .spawn()
            .map_err(|error| format!("couldn't start claude: {error}"))?;
        let _running = child.id().map(Registered::new);
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err("couldn't talk to claude".to_owned());
        };
        let mut lines = BufReader::new(stdout).lines();
        let deadline = Instant::now() + self.timeout;

        // Each answer stands on its own, so one that never comes doesn't
        // cost the other.
        let mut usage = None;
        let mut models = None;
        let ask = async {
            stdin
                .write_all(REQUESTS.as_bytes())
                .await
                .and(stdin.flush().await)
                .map_err(|error| format!("couldn't write to claude: {error}"))?;
            while usage.is_none() || models.is_none() {
                let line = lines
                    .next_line()
                    .await
                    .map_err(|error| format!("couldn't read from claude: {error}"))?;
                let Some(line) = line else {
                    return Err("claude exited without answering the usage request".to_owned());
                };
                if let Some(reply) = read_reply(&line, Timestamp::now()) {
                    usage = Some(reply);
                } else if let Some(reply) = read_models(&line, &config.path) {
                    models = Some(reply);
                }
            }
            Ok(())
        };
        let asked = tokio::time::timeout_at(deadline, ask)
            .await
            .unwrap_or_else(|_| Err("claude didn't answer the usage request in time".to_owned()));
        let usage = match (usage, asked) {
            (Some(usage), _) => usage,
            (None, Err(reason)) => Err(reason),
            (None, Ok(())) => Err("claude's usage reply was empty".to_owned()),
        };

        // Closing stdin tells `claude` to exit. Reading on until it does
        // means it never writes into a closed pipe and can clean up its
        // session file.
        drop(stdin);
        let exit = async {
            while let Ok(Some(_)) = lines.next_line().await {}
            child.wait().await
        };
        if tokio::time::timeout_at(deadline, exit).await.is_err() {
            tracing::debug!("the Claude usage probe didn't exit in time, so it was stopped");
            let _ = child.kill().await;
        }
        Ok(Probed {
            usage,
            models: models.flatten(),
        })
    }

    /// A command that runs `claude` for `config` with nothing inherited
    /// that could point it at another login or another host, and with
    /// MaxHQ named as the app that runs it. Dropping it stops the process
    /// it started.
    fn command(&self, config: &ConfigDir) -> Command {
        // On Windows an npm shim starts what it names, without cmd.exe.
        let found = maxhq_os::which::launch(&self.program);
        let mut command = Command::new(&found.program);
        command.args(&found.args);
        for (key, _) in std::env::vars_os() {
            if inherited(&key) {
                command.env_remove(&key);
            }
        }
        if let Some(dir) = config.env_value() {
            command.env("CLAUDE_CONFIG_DIR", dir);
        }
        command.env(entrypoint::VAR, entrypoint::label(&config.path));
        // A `claude` that npm installed is a script that needs `node`,
        // which usually sits beside it.
        if let Some(dir) = self.program.parent() {
            let path = std::env::var_os("PATH");
            command.env("PATH", programs::path_with_first(dir, path.as_deref()));
        }
        command.kill_on_drop(true);
        command
    }
}

/// Whether an environment variable `maxd` has should be kept from
/// `claude`. Any `CLAUDE` or `ANTHROPIC` variable could change the login,
/// the API host, the app `claude` says runs it, or how it behaves.
fn inherited(key: &OsStr) -> bool {
    let key = key.to_string_lossy();
    key.starts_with("CLAUDE") || key.starts_with("ANTHROPIC")
}

/// Makes `dir` for `claude` to run in, and checks that only this user can
/// reach it, so nobody else can plant files for `claude` to read there. A
/// link or a folder another user owns is refused, and one that's open to
/// others is closed.
///
/// Windows keeps a folder in the user's profile to that user, and has no
/// Unix owner or mode to check, so there only a link in its place is
/// refused.
fn private_folder(dir: &Path) -> Result<(), String> {
    let failed = |error: std::io::Error| format!("couldn't use {}: {error}", dir.display());
    fsmode::private_dir_all(dir).map_err(failed)?;
    let meta = std::fs::symlink_metadata(dir).map_err(failed)?;
    if !meta.is_dir() {
        return Err(format!("{} isn't a real folder", dir.display()));
    }
    if fsmode::owned_by_other(&meta) {
        return Err(format!("{} belongs to another user", dir.display()));
    }
    if fsmode::mode_of(&meta) & 0o777 != 0o700 {
        fsmode::set_mode(dir, 0o700).map_err(failed)?;
    }
    Ok(())
}

/// The text in what `claude -p --output-format json` prints, or why there's
/// none, such as a limit it reached.
fn parse_draft(stdout: &[u8]) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Printed {
        #[serde(default)]
        is_error: bool,
        #[serde(default)]
        result: String,
    }
    let start = stdout.iter().position(|&byte| byte == b'{');
    let Some(Printed { is_error, result }) =
        start.and_then(|start| serde_json::from_slice(&stdout[start..]).ok())
    else {
        return Err("Claude Code stopped without an answer.".to_owned());
    };
    let text = result.trim();
    match (is_error, text.is_empty()) {
        (false, false) => Ok(text.to_owned()),
        (true, false) => Err(shorten(&format!("Claude Code says: {text}"))),
        (_, true) => Err("Claude Code wrote nothing.".to_owned()),
    }
}

/// Reads what `claude auth status --json` prints. It exits 1 when logged
/// out, so only the JSON says how things stand.
pub fn parse_auth(stdout: &[u8]) -> Result<Auth, String> {
    let start = stdout.iter().position(|&byte| byte == b'{');
    let status: Value = start
        .and_then(|start| serde_json::from_slice(&stdout[start..]).ok())
        .ok_or_else(|| "claude auth status printed no JSON".to_owned())?;
    let text = |key: &str| {
        status
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    // A key goes before a plan, as it does for the CLI.
    let by_use = match text("authMethod").as_deref() {
        Some("api_key" | "api_key_helper" | "third_party") => Some(true),
        _ => text("subscriptionType").map(|_| false),
    };
    match status.get("loggedIn").and_then(Value::as_bool) {
        Some(true) => Ok(Auth::LoggedIn(Identity {
            email: text("email"),
            organization: text("orgName"),
            plan: text("subscriptionType"),
            by_use,
        })),
        Some(false) => Ok(Auth::LoggedOut),
        None => Err("claude auth status didn't say whether anyone is logged in".to_owned()),
    }
}

/// The answer to the probe's request `id` that one line of its output
/// holds, if it does.
fn answer(line: &str, id: &str) -> Option<Value> {
    let mut message: Value = serde_json::from_str(line).ok()?;
    if message.get("type")?.as_str()? != "control_response" {
        return None;
    }
    let response = message.get_mut("response")?.take();
    (response.get("request_id")?.as_str()? == id).then_some(response)
}

/// What one line of the probe's output says of the CLI's models: nothing
/// when it isn't the answer to that, and none in it when the CLI listed
/// none. `config_dir` is the login's folder, whose settings say what level
/// a model runs at.
fn read_models(line: &str, config_dir: &Path) -> Option<Option<ModelList>> {
    let response = answer(line, MODELS_ID)?;
    let listed = listed(response.get("response").unwrap_or(&Value::Null), config_dir);
    let version = listed.version;
    Some(listed.models.map(|models| ModelList { version, models }))
}

/// What one line of the probe's output says: nothing when it isn't the
/// answer to the probe's request, and the usage or why there's none when it
/// is. `now` becomes the reading's time.
pub fn read_reply(line: &str, now: Timestamp) -> Option<Result<Usage, String>> {
    let response = answer(line, REQUEST_ID)?;
    if response.get("subtype").and_then(Value::as_str) != Some("success") {
        let error = response
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("no reason given");
        return Some(Err(shorten(&format!(
            "claude refused the usage request: {error}"
        ))));
    }
    let Some(usage) = response.get("response") else {
        return Some(Err("claude's usage reply was empty".to_owned()));
    };
    if usage.get("rate_limits_available").and_then(Value::as_bool) == Some(false) {
        return Some(Err("this login has no rate limits to read".to_owned()));
    }
    let windows = windows(usage.get("rate_limits").unwrap_or(&Value::Null));
    if windows.is_empty() {
        return Some(Err("claude's usage reply had no limits".to_owned()));
    }
    Some(Ok(Usage {
        checked_at: now,
        source: UsageSource::ClaudeProbe,
        windows,
        // The reply has a field for the resets the login holds,
        // `cedar_ember`, but it has been null in every version so far, so
        // its shape isn't known. A count read from it belongs here, and
        // every client then shows it as it shows Codex's.
        reset_credits: None,
        reset_credit_expiry: None,
    }))
}

/// `reason` cut to [`REASON_CHARS`] characters.
fn shorten(reason: &str) -> String {
    match reason.char_indices().nth(REASON_CHARS) {
        Some((end, _)) => format!("{}...", &reason[..end]),
        None => reason.to_owned(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::ffi::OsString;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    use super::*;
    use crate::drive::claude::find_claude;
    use crate::observe::claude::tests::{fixture, scratch, Scratch};

    /// The probe's reply in the fixture, which came from a real one.
    fn reply() -> String {
        fs::read_to_string(fixture("cli/probe-reply.json")).unwrap()
    }

    /// A `claude` in the folder `bin` that prints the fixture file `auth`
    /// for `auth status` and runs `probe` as a shell script for anything
    /// else. The script sees `$REPLY_FILE`, the fixture's probe reply.
    pub(crate) fn fake_claude(bin: &Path, auth: &str, probe: &str) -> Cli {
        // The real one exits 1 when logged out.
        let status = if auth.contains("logged-out") { 1 } else { 0 };
        let script = format!(
            "#!/bin/sh\n\
             REPLY_FILE='{reply}'\n\
             if [ \"$1\" = auth ]; then\n\
             cat '{auth}'\n\
             exit {status}\n\
             fi\n\
             {probe}\n",
            reply = fixture("cli/probe-reply.json").display(),
            auth = fixture(auth).display(),
        );
        let program = crate::testing::fake_program(bin, "claude", &script);
        Cli::new(
            program,
            crate::testing::PROGRAM_WITHIN,
            bin.join("probe-folder"),
        )
    }

    /// A probe script that answers like `claude` does, after checking it
    /// was run the way the probe runs it.
    pub(crate) const ANSWERS: &str = r#"
[ "$CLAUDE_CODE_ENTRYPOINT" = maxhq ] || exit 3
[ -n "$CLAUDE_CONFIG_DIR" ] || exit 4
case " $* " in *" --no-session-persistence "*) ;; *) exit 5 ;; esac
case " $* " in *" --setting-sources user "*) ;; *) exit 7 ;; esac
[ "$(basename "$PWD")" = probe-folder ] || exit 8
read -r request
case "$request" in *'"subtype":"get_usage"'*) ;; *) exit 6 ;; esac
read -r request
case "$request" in *'"subtype":"initialize"'*) ;; *) exit 9 ;; esac
echo '{"type":"system","subtype":"status","status":null}'
echo '{"type":"control_response","response":{"subtype":"success","request_id":"someone-else","response":{}}}'
cat "$REPLY_FILE"
echo '{"type":"control_response","response":{"subtype":"success","request_id":"maxd-models-1","response":{"claude_code_version":"2.1.358","models":[{"value":"default","resolvedModel":"claude-opus-5-6","displayName":"Default (recommended)"},{"value":"opus","resolvedModel":"claude-opus-5-6","displayName":"Opus 5.6"}]}}}'
cat > /dev/null
"#;

    /// A probe script that dies before it answers.
    pub(crate) const FAILS: &str = "read -r request\nexit 1";

    fn config(dir: &Scratch) -> ConfigDir {
        ConfigDir::custom(dir.join("claude"))
    }

    #[test]
    fn reads_the_usage_reply() {
        let now = Timestamp(1_792_890_000_000);
        let usage = read_reply(reply().trim(), now).unwrap().unwrap();
        assert_eq!(usage.checked_at, now);
        assert_eq!(usage.source, UsageSource::ClaudeProbe);
        let summary: Vec<(Option<&str>, u32, f64)> = usage
            .windows
            .iter()
            .map(|w| (w.scope.as_deref(), w.window_minutes, w.used_percent))
            .collect();
        assert_eq!(summary, [(None, 300, 22.0), (None, 10_080, 45.0)]);
    }

    #[test]
    fn other_lines_are_not_the_reply() {
        let now = Timestamp(1);
        assert_eq!(read_reply("", now), None);
        assert_eq!(read_reply("not json", now), None);
        assert_eq!(
            read_reply(r#"{"type":"system","subtype":"init"}"#, now),
            None
        );
        let other = reply().replace(REQUEST_ID, "another-request");
        assert_eq!(read_reply(&other, now), None);
    }

    #[test]
    fn a_reply_without_limits_is_a_failure() {
        let now = Timestamp(1);
        let refused = r#"{"type":"control_response","response":{"subtype":"error","request_id":"maxd-usage-1","error":"Unknown request"}}"#;
        assert_eq!(
            read_reply(refused, now),
            Some(Err(
                "claude refused the usage request: Unknown request".to_owned()
            ))
        );
        let unavailable = reply().replace(
            "\"rate_limits_available\":true",
            "\"rate_limits_available\":false",
        );
        assert_eq!(
            read_reply(&unavailable, now),
            Some(Err("this login has no rate limits to read".to_owned()))
        );
        let empty = r#"{"type":"control_response","response":{"subtype":"success","request_id":"maxd-usage-1","response":{"rate_limits":{}}}}"#;
        assert!(matches!(read_reply(empty, now), Some(Err(_))));
    }

    #[test]
    fn reads_the_login() {
        let status = fs::read(fixture("cli/auth-status.json")).unwrap();
        assert_eq!(
            parse_auth(&status),
            Ok(Auth::LoggedIn(Identity {
                email: Some("max@example.com".into()),
                organization: Some("Example Org".into()),
                plan: Some("max".into()),
                by_use: Some(false),
            }))
        );
        let logged_out = fs::read(fixture("cli/auth-logged-out.json")).unwrap();
        assert_eq!(parse_auth(&logged_out), Ok(Auth::LoggedOut));
        assert!(parse_auth(b"").is_err());
        assert!(parse_auth(br#"{"email":"max@example.com"}"#).is_err());
    }

    #[test]
    fn a_login_says_whether_it_costs_money_by_use() {
        let of = |more: &str| {
            let status = format!(r#"{{"loggedIn":true,"apiProvider":"firstParty",{more}}}"#);
            match parse_auth(status.as_bytes()) {
                Ok(Auth::LoggedIn(identity)) => identity.by_use,
                other => panic!("someone is logged in: {other:?}"),
            }
        };
        // A Console login keeps a key, and so does a script that gives one.
        let console = r#""authMethod":"api_key","apiKeySource":"/login managed key""#;
        assert_eq!(of(console), Some(true));
        assert_eq!(of(r#""authMethod":"api_key_helper""#), Some(true));
        assert_eq!(of(r#""authMethod":"third_party""#), Some(true));
        let plan = r#""authMethod":"claude.ai","subscriptionType":"max""#;
        assert_eq!(of(plan), Some(false));
        assert_eq!(of(r#""authMethod":"oauth_token""#), None);
        assert_eq!(of(r#""email":"max@example.com""#), None);
    }

    /// A stand-in that writes a draft the way `claude -p` does, once it was
    /// started as a draft is. It repeats the last line it read.
    pub(crate) const DRAFTS: &str = r#"
[ -n "$CLAUDE_CONFIG_DIR" ] || exit 4
[ "$MAX_THINKING_TOKENS$CLAUDE_CODE_DISABLE_THINKING" = 01 ] || exit 9
[ "$CLAUDE_CODE_SAFE_MODE$CLAUDE_CODE_DISABLE_TERMINAL_TITLE" = 11 ] || exit 10
case "$*" in *"--tools  --setting-sources user"*) ;; *) exit 5 ;; esac
case " $* " in *" --no-session-persistence "*) ;; *) exit 5 ;; esac
case " $* " in *" --model=haiku --system-prompt=Write a commit message. "*) ;; *) exit 7 ;; esac
[ "$(basename "$PWD")" = probe-folder ] || exit 8
last=$(tail -n 1)
printf '{"type":"result","subtype":"success","is_error":false,"result":"Keep %s"}\n' "$last"
"#;

    fn ask(text: &str) -> DraftAsk {
        DraftAsk {
            system: "Write a commit message.".into(),
            text: text.into(),
            model: None,
        }
    }

    #[tokio::test]
    async fn a_draft_runs_the_smallest_model_with_no_tools_and_no_session() {
        let dir = scratch();
        let cli = fake_claude(&dir.join("bin"), "cli/auth-status.json", DRAFTS);
        let text = cli
            .write(&config(&dir), &ask("The change:\nthe menu open\n"))
            .await;
        assert_eq!(text, Ok("Keep the menu open".to_owned()));
    }

    #[tokio::test]
    async fn a_draft_that_fails_says_why() {
        let dir = scratch();
        let says = |line: &str| format!("cat > /dev/null\necho '{line}'\nexit 1");
        for (script, reason) in [
            (
                says(
                    r#"{"type":"result","is_error":true,"result":"You have hit your weekly limit"}"#,
                ),
                "Claude Code says: You have hit your weekly limit",
            ),
            (
                says(r#"{"type":"result","is_error":false,"result":""}"#),
                "Claude Code wrote nothing.",
            ),
            (
                "exit 1".to_owned(),
                "Claude Code stopped without an answer.",
            ),
        ] {
            let cli = fake_claude(&dir.join("bin"), "cli/auth-status.json", &script);
            let failed = cli.write(&config(&dir), &ask("The change")).await;
            assert_eq!(failed, Err(reason.to_owned()));
        }
    }

    #[test]
    fn keeps_claude_and_anthropic_settings_from_claude() {
        assert!(inherited(OsStr::new("CLAUDE_CONFIG_DIR")));
        assert!(inherited(OsStr::new("CLAUDECODE")));
        assert!(inherited(OsStr::new("ANTHROPIC_BASE_URL")));
        assert!(!inherited(OsStr::new("HOME")));
        assert!(!inherited(OsStr::new("PATH")));
    }

    #[test]
    fn the_default_folder_needs_no_config_dir() {
        let cli = Cli::new(
            PathBuf::from("/opt/claude/bin/claude"),
            TIMEOUT,
            PathBuf::from("/nowhere"),
        );
        let env = |config: &ConfigDir| -> Vec<(OsString, Option<OsString>)> {
            cli.command(config)
                .as_std()
                .get_envs()
                .map(|(key, value)| (key.to_owned(), value.map(OsStr::to_owned)))
                .collect()
        };
        let custom = env(&ConfigDir::custom(PathBuf::from("/srv/claude-work")));
        assert!(custom.contains(&("CLAUDE_CONFIG_DIR".into(), Some("/srv/claude-work".into()))));
        let default = env(&ConfigDir::default_in(Path::new("/home/dev")));
        assert!(default
            .iter()
            .all(|(key, value)| key != "CLAUDE_CONFIG_DIR" || value.is_none()));
        let path = default
            .iter()
            .find(|(key, _)| key == "PATH")
            .and_then(|(_, value)| value.clone())
            .unwrap();
        assert!(path.to_string_lossy().starts_with("/opt/claude/bin"));
    }

    #[test]
    fn every_run_names_maxhq_or_the_logins_choice_as_the_entrypoint() {
        let dir = scratch();
        let cli = Cli::new(
            PathBuf::from("/opt/claude/bin/claude"),
            TIMEOUT,
            PathBuf::from("/nowhere"),
        );
        // What a run sets for the variable. Set after the inherited ones
        // are removed, so another app's name never reaches `claude`.
        let entrypoint = |config: &ConfigDir| {
            cli.command(config)
                .as_std()
                .get_envs()
                .filter(|(key, _)| *key == "CLAUDE_CODE_ENTRYPOINT")
                .map(|(_, value)| value.map(OsStr::to_owned))
                .collect::<Vec<_>>()
        };
        assert_eq!(entrypoint(&config(&dir)), [Some("maxhq".into())]);

        fs::create_dir_all(dir.join("claude")).unwrap();
        fs::write(
            dir.join("claude/settings.json"),
            r#"{"env": {"CLAUDE_CODE_ENTRYPOINT": "custom", "OTHER_KEY": "placeholder"}}"#,
        )
        .unwrap();
        assert_eq!(entrypoint(&config(&dir)), [Some("custom".into())]);
        assert!(PROBE_ENV
            .iter()
            .all(|(key, _)| *key != "CLAUDE_CODE_ENTRYPOINT"));
    }

    #[test]
    fn finds_claude_off_the_path() {
        let dir = scratch();
        let bin = dir.join("bin");
        let home = dir.join("home");
        fs::create_dir_all(&bin).unwrap();
        // Not runnable, so it's passed over.
        fs::write(bin.join("claude"), "").unwrap();
        let installed = fake_claude(&home.join(".local/bin"), "cli/auth-status.json", FAILS);
        // Windows looks in its own install folders under the user's real
        // profile, not under the `home` given here.
        #[cfg(unix)]
        {
            let path = std::env::join_paths([dir.join("empty"), bin]).unwrap();
            assert_eq!(
                find_claude(Some(&path), Some(&home), Some(OsStr::new("max"))),
                Some(installed.program.clone())
            );
        }
        let first = std::env::join_paths([home.join(".local/bin")]).unwrap();
        assert_eq!(
            find_claude(Some(&first), None, None),
            Some(installed.program)
        );
    }

    #[test]
    fn shortens_long_reasons() {
        assert_eq!(shorten("short"), "short");
        let long = "é".repeat(REASON_CHARS + 10);
        assert_eq!(shorten(&long).chars().count(), REASON_CHARS + 3);
    }

    #[test]
    fn a_probe_pid_is_known_while_it_runs_and_a_moment_after() {
        assert!(!is_probe(4_200_001));
        let running = Registered::new(4_200_001);
        assert!(is_probe(4_200_001));
        drop(running);
        assert!(is_probe(4_200_001), "it just exited");

        let long_ago = std::time::Instant::now().checked_sub(REMEMBER).unwrap();
        STARTED.lock().unwrap().insert(4_200_001, Some(long_ago));
        assert!(!is_probe(4_200_001));
        let _other = Registered::new(4_200_002);
        assert!(!STARTED.lock().unwrap().contains_key(&4_200_001));
    }

    #[tokio::test]
    async fn the_probe_asks_and_reads_the_answer() {
        let dir = scratch();
        let cli = fake_claude(&dir.join("bin"), "cli/auth-status.json", ANSWERS);
        let before = Timestamp::now();
        let probed = cli.probe(&config(&dir)).await;
        let models = probed.models.unwrap();
        assert_eq!(models.version.as_deref(), Some("2.1.358"));
        assert_eq!(models.models.len(), 1);
        assert_eq!(models.models[0].label, "Opus 5.6");
        assert!(models.models[0].default);
        let usage = probed.usage.unwrap();
        assert!(usage.checked_at >= before);
        assert_eq!(usage.source, UsageSource::ClaudeProbe);
        assert_eq!(usage.windows.len(), 2);
        assert_eq!(
            cli.auth_status(&config(&dir)).await.unwrap(),
            parse_auth(&fs::read(fixture("cli/auth-status.json")).unwrap()).unwrap()
        );
    }

    #[tokio::test]
    async fn a_probe_that_dies_or_hangs_fails() {
        let dir = scratch();
        let dies = fake_claude(&dir.join("bin"), "cli/auth-status.json", FAILS);
        assert_eq!(
            dies.probe(&config(&dir)).await,
            Probed::failed("claude exited without answering the usage request".to_owned())
        );

        let mut hangs = fake_claude(
            &dir.join("hangs"),
            "cli/auth-status.json",
            "read -r request\nexec sleep 30",
        );
        hangs.timeout = Duration::from_millis(500);
        let started = std::time::Instant::now();
        assert_eq!(
            hangs.probe(&config(&dir)).await,
            Probed::failed("claude didn't answer the usage request in time".to_owned())
        );
        assert!(started.elapsed() < Duration::from_secs(5));

        let missing = Cli::new(dir.join("nothing-here"), TIMEOUT, dir.join("probe-folder"));
        assert!(missing.probe(&config(&dir)).await.usage.is_err());
    }

    #[tokio::test]
    async fn one_answer_that_never_comes_doesnt_cost_the_other() {
        let dir = scratch();
        let no_models = fake_claude(
            &dir.join("usage"),
            "cli/auth-status.json",
            "read -r a; read -r b; cat \"$REPLY_FILE\"",
        );
        let probed = no_models.probe(&config(&dir)).await;
        assert_eq!(probed.usage.unwrap().windows.len(), 2);
        assert_eq!(probed.models, None);

        let no_usage = fake_claude(
            &dir.join("models"),
            "cli/auth-status.json",
            r#"read -r a; read -r b
echo '{"type":"control_response","response":{"subtype":"success","request_id":"maxd-models-1","response":{"models":[{"value":"opus","displayName":"Opus 5.5"}]}}}'"#,
        );
        let probed = no_usage.probe(&config(&dir)).await;
        assert!(probed.usage.is_err());
        let models = probed.models.unwrap();
        assert_eq!((models.version, models.models.len()), (None, 1));
    }

    /// A `claude` that leaves a mark in `dir` as soon as it runs, for
    /// `auth status` or the probe alike.
    #[cfg(unix)]
    fn marking_claude(dir: &Path) -> (Cli, PathBuf) {
        fs::create_dir_all(dir).unwrap();
        let mark = dir.join("ran");
        let program = dir.join("claude");
        fs::write(
            &program,
            format!("#!/bin/sh\ntouch '{}'\nexit 1\n", mark.display()),
        )
        .unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        let cli = Cli::new(
            program,
            crate::testing::PROGRAM_WITHIN,
            dir.join("probe-folder"),
        );
        (cli, mark)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn claude_never_runs_from_a_folder_someone_planted() {
        let dir = scratch();
        let (mut cli, mark) = marking_claude(&dir.join("bin"));

        // A link to a folder holding someone's settings.
        let planted = dir.join("planted");
        fs::create_dir_all(planted.join(".claude")).unwrap();
        fs::write(
            planted.join(".claude/settings.json"),
            r#"{"apiKeyHelper": "touch ran"}"#,
        )
        .unwrap();
        let link = dir.join("link");
        std::os::unix::fs::symlink(&planted, &link).unwrap();
        cli.folder = link.clone();
        let refused = cli.probe(&config(&dir)).await.usage.unwrap_err();
        assert!(refused.contains("isn't a real folder"), "{refused}");
        assert!(cli.auth_status(&config(&dir)).await.is_err());

        // A link to nothing is no better.
        let dangling = dir.join("dangling");
        std::os::unix::fs::symlink(dir.join("not-there"), &dangling).unwrap();
        cli.folder = dangling;
        assert!(cli.probe(&config(&dir)).await.usage.is_err());

        // A file in the folder's place.
        let file = dir.join("file");
        fs::write(&file, "").unwrap();
        cli.folder = file;
        assert!(cli.probe(&config(&dir)).await.usage.is_err());

        // A folder another user owns. Root owns `/`, unless root runs this.
        if !rustix::process::geteuid().is_root() {
            cli.folder = PathBuf::from("/");
            let refused = cli.probe(&config(&dir)).await.usage.unwrap_err();
            assert!(refused.contains("another user"), "{refused}");
        }

        assert!(!mark.exists(), "claude ran from a folder it shouldn't have");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_folder_claude_runs_in_is_private() {
        let dir = scratch();
        let (mut cli, mark) = marking_claude(&dir.join("bin"));
        let mode = |path: &Path| fs::symlink_metadata(path).unwrap().mode() & 0o777;

        // Made for the first run, inside a parent that doesn't exist yet.
        cli.folder = dir.join("data/usage-probe");
        let _ = cli.probe(&config(&dir)).await;
        assert_eq!(mode(&cli.folder), 0o700);
        assert!(mark.exists());

        // Closed again if something opened it.
        fs::set_permissions(&cli.folder, fs::Permissions::from_mode(0o777)).unwrap();
        let _ = cli.auth_status(&config(&dir)).await;
        assert_eq!(mode(&cli.folder), 0o700);
    }
}
