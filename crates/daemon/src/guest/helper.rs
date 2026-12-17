// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The helpers a CLI runs: Codex's auth command, git's credential helper,
//! the token for the `gh` wrapper and `glab` with a token for the
//! workspace's GitLab project. Each asks the guest over the agent socket
//! and gives the token only to stdout or to the program it runs.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, ExitCode};
use std::time::Duration;

use maxhq_protocol::secret::Secret;
use maxhq_protocol::time::Timestamp;

use super::agent::{AgentReply, AgentWant};
use crate::guestlink::github_repo;

/// How long the guest has to answer, which covers the host's broker.
const ANSWER_WAIT: Duration = Duration::from_secs(70);

/// The longest answer line.
const ANSWER_MAX: u64 = 64 * 1024;

/// The longest credential request git sends.
const INPUT_MAX: u64 = 64 * 1024;

/// Asks the guest at `socket` for a token.
pub(crate) fn ask_at(socket: &Path, want: &AgentWant) -> Result<(Secret, Timestamp), String> {
    match ask_reply(socket, want)? {
        AgentReply::Token {
            value, expires_at, ..
        } => Ok((value, expires_at)),
        AgentReply::Elsewhere => Err("this workspace serves nothing there".to_owned()),
        AgentReply::Refused { reason } => Err(reason),
    }
}

/// Asks the guest at `socket` for a token, and gives its whole answer.
pub(crate) fn ask_reply(socket: &Path, want: &AgentWant) -> Result<AgentReply, String> {
    let mut stream = UnixStream::connect(socket)
        .map_err(|err| format!("couldn't reach the guest at {}: {err}", socket.display()))?;
    let failed = |err: io::Error| format!("couldn't ask the guest: {err}");
    stream.set_read_timeout(Some(ANSWER_WAIT)).map_err(failed)?;
    stream
        .set_write_timeout(Some(ANSWER_WAIT))
        .map_err(failed)?;
    let mut line = serde_json::to_vec(want).map_err(|err| err.to_string())?;
    line.push(b'\n');
    stream.write_all(&line).map_err(failed)?;
    let mut answer = String::new();
    BufReader::new(stream)
        .take(ANSWER_MAX)
        .read_line(&mut answer)
        .map_err(failed)?;
    serde_json::from_str(&answer).map_err(|err| format!("the guest's answer didn't parse: {err}"))
}

/// Prints a token for `want` on a line of its own.
fn print_token(socket: &Path, want: &AgentWant) -> ExitCode {
    match write_token(socket, want, &mut io::stdout().lock()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("no token: {reason}");
            ExitCode::FAILURE
        }
    }
}

/// Writes a token for `want` to `out` on a line of its own, and nothing
/// when there's none.
fn write_token(socket: &Path, want: &AgentWant, out: &mut impl Write) -> Result<(), String> {
    let (token, _) = ask_at(socket, want)?;
    writeln!(out, "{}", token.expose()).map_err(|err| err.to_string())
}

/// `maxd guest token codex`.
pub(crate) fn token_codex(socket: &Path) -> ExitCode {
    print_token(socket, &AgentWant::Codex)
}

/// `maxd guest github-token`.
pub(crate) fn github_token(socket: &Path) -> ExitCode {
    print_token(socket, &AgentWant::Github { repo: None })
}

/// `maxd guest gitlab-token`.
pub(crate) fn gitlab_token(socket: &Path) -> ExitCode {
    print_token(socket, &AgentWant::Gitlab { url: None })
}

/// `maxd guest glab <program> [args...]`: runs `glab` with the token for
/// the workspace's GitLab project and that GitLab as its host, in this
/// process. Without a token it doesn't run, so `glab` never falls back on
/// a login of its own.
pub(crate) fn glab(socket: &Path, command: &[&str]) -> ExitCode {
    let (program, args) = match command {
        [program, args @ ..] => (*program, args),
        [] => return ExitCode::FAILURE,
    };
    if !Path::new(program).is_file() {
        eprintln!("glab isn't installed in this container.");
        return ExitCode::from(127);
    }
    let (token, host) = match ask_reply(socket, &AgentWant::Gitlab { url: None }) {
        Ok(AgentReply::Token {
            value,
            gitlab: Some(host),
            ..
        }) => (value, host),
        Ok(AgentReply::Refused { reason }) | Err(reason) => {
            eprintln!("no GitLab token: {reason}");
            return ExitCode::FAILURE;
        }
        Ok(_) => {
            eprintln!("no GitLab token: this workspace has no GitLab repository");
            return ExitCode::FAILURE;
        }
    };
    let mut glab = Command::new(program);
    glab.args(args);
    for (name, value) in glab_env(token.expose(), &host) {
        glab.env(name, value);
    }
    let err = glab.exec();
    eprintln!("couldn't start {program}: {err}");
    ExitCode::FAILURE
}

/// What `glab` runs with: the token, the GitLab it's for, and no prompts.
/// Any other token it might find in the environment goes.
fn glab_env<'a>(token: &'a str, host: &'a str) -> [(&'static str, &'a str); 5] {
    [
        ("GITLAB_TOKEN", token),
        ("GITLAB_ACCESS_TOKEN", token),
        ("OAUTH_TOKEN", token),
        ("GITLAB_HOST", host),
        ("GLAB_NO_PROMPT", "1"),
    ]
}

/// `maxd guest git-credential <action>`.
pub(crate) fn git_credential(socket: &Path, action: &str) -> ExitCode {
    let mut input = String::new();
    // Git writes the request whatever the action, so it's read in full
    // before answering.
    if io::stdin()
        .lock()
        .take(INPUT_MAX)
        .read_to_string(&mut input)
        .is_err()
    {
        return ExitCode::FAILURE;
    }
    if action != "get" {
        return ExitCode::SUCCESS;
    }
    let mut stdout = io::stdout().lock();
    match credential_get(&input, |want| ask_reply(socket, want), &mut stdout) {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("no credential: {reason}");
            ExitCode::FAILURE
        }
    }
}

/// Answers git's `get` over https: for github.com with the GitHub App's
/// token, and for the workspace's GitLab with its project's token. It
/// prints nothing for anything else, so git asks its other helpers.
fn credential_get(
    input: &str,
    ask: impl FnOnce(&AgentWant) -> Result<AgentReply, String>,
    out: &mut impl Write,
) -> Result<(), String> {
    let mut protocol = None;
    let mut host = None;
    let mut path = None;
    for line in input.lines() {
        if line.is_empty() {
            break;
        }
        match line.split_once('=') {
            Some(("protocol", value)) => protocol = Some(value),
            Some(("host", value)) => host = Some(value),
            Some(("path", value)) => path = Some(value),
            _ => {}
        }
    }
    let (Some("https"), Some(host)) = (protocol, host) else {
        return Ok(());
    };
    let (want, user) = if host.eq_ignore_ascii_case("github.com") {
        let repo = match path {
            Some(path) => match github_repo(path) {
                Some(repo) => Some(repo),
                None => return Ok(()),
            },
            None => None,
        };
        (AgentWant::Github { repo }, "x-access-token")
    } else {
        // git names the project only with `useHttpPath`, which the
        // recipe sets, and without it no project is matched.
        let Some(path) = path else {
            return Ok(());
        };
        let url = format!("https://{host}/{}", path.trim_start_matches('/'));
        (AgentWant::Gitlab { url: Some(url) }, "oauth2")
    };
    let (token, expires_at) = match ask(&want)? {
        AgentReply::Token {
            value, expires_at, ..
        } => (value, expires_at),
        AgentReply::Elsewhere => return Ok(()),
        AgentReply::Refused { reason } => return Err(reason),
    };
    let expiry = expires_at.0 / 1000;
    write!(
        out,
        "username={user}\npassword={}\npassword_expiry_utc={expiry}\n",
        token.expose()
    )
    .map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use std::os::unix::net::UnixListener;
    use std::path::PathBuf;
    use std::thread;

    use super::*;
    use crate::testing::TempDir;

    /// A guest at a socket in `temp` that answers one ask with `reply`,
    /// and gives back the line it was asked.
    fn guest(temp: &TempDir, reply: AgentReply) -> (PathBuf, thread::JoinHandle<String>) {
        let socket = temp.path().join("agent.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let answering = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut asked = String::new();
            BufReader::new(&stream).read_line(&mut asked).unwrap();
            let mut line = serde_json::to_vec(&reply).unwrap();
            line.push(b'\n');
            (&stream).write_all(&line).unwrap();
            asked
        });
        (socket, answering)
    }

    #[test]
    fn codexs_auth_command_prints_the_token_alone() {
        let temp = TempDir::new();
        let (value, expires_at) = token();
        let (socket, asked) = guest(
            &temp,
            AgentReply::Token {
                value,
                expires_at,
                gitlab: None,
            },
        );
        let mut out = Vec::new();
        write_token(&socket, &AgentWant::Codex, &mut out).unwrap();
        assert_eq!(String::from_utf8(out).unwrap(), "test-not-a-real-token\n");
        let asked: AgentWant = serde_json::from_str(&asked.join().unwrap()).unwrap();
        assert_eq!(asked, AgentWant::Codex);

        let temp = TempDir::new();
        let reason = "this device isn't signed in to Codex".to_owned();
        let (socket, _) = guest(
            &temp,
            AgentReply::Refused {
                reason: reason.clone(),
            },
        );
        let mut out = Vec::new();
        let err = write_token(&socket, &AgentWant::Codex, &mut out).unwrap_err();
        assert_eq!(err, reason);
        assert!(out.is_empty());
    }

    fn token() -> (Secret, Timestamp) {
        (
            Secret::new("test-not-a-real-token".into()),
            Timestamp(1_800_000_000_000),
        )
    }

    fn granted() -> Result<AgentReply, String> {
        let (value, expires_at) = token();
        Ok(AgentReply::Token {
            value,
            expires_at,
            gitlab: None,
        })
    }

    #[test]
    fn git_gets_a_token_for_github_over_https() {
        let mut out = Vec::new();
        let mut asked = None;
        let input = "protocol=https\nhost=github.com\npath=example-user/maxhq.git\n\n";
        credential_get(
            input,
            |want| {
                asked = Some(want.clone());
                granted()
            },
            &mut out,
        )
        .unwrap();
        assert_eq!(
            asked,
            Some(AgentWant::Github {
                repo: Some("example-user/maxhq".into())
            })
        );
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "username=x-access-token\npassword=test-not-a-real-token\npassword_expiry_utc=1800000000\n"
        );

        let mut asked = None;
        let mut out = Vec::new();
        credential_get(
            "protocol=https\nhost=GitHub.com\n",
            |want| {
                asked = Some(want.clone());
                granted()
            },
            &mut out,
        )
        .unwrap();
        assert_eq!(asked, Some(AgentWant::Github { repo: None }));
    }

    #[test]
    fn git_gets_a_token_for_the_workspaces_gitlab_over_https() {
        let mut out = Vec::new();
        let mut asked = None;
        let input = "protocol=https\nhost=gitlab.example.com:8443\npath=group/app.git\n\n";
        credential_get(
            input,
            |want| {
                asked = Some(want.clone());
                granted()
            },
            &mut out,
        )
        .unwrap();
        assert_eq!(
            asked,
            Some(AgentWant::Gitlab {
                url: Some("https://gitlab.example.com:8443/group/app.git".into())
            })
        );
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "username=oauth2\npassword=test-not-a-real-token\npassword_expiry_utc=1800000000\n"
        );

        // A host the workspace serves nothing on gets nothing, quietly.
        let mut out = Vec::new();
        credential_get(
            "protocol=https\nhost=other.example\npath=a/b.git\n",
            |_| Ok(AgentReply::Elsewhere),
            &mut out,
        )
        .unwrap();
        assert!(out.is_empty());
    }

    #[test]
    fn git_gets_nothing_for_other_hosts() {
        for input in [
            "protocol=http\nhost=github.com\n",
            "protocol=http\nhost=gitlab.com\npath=a/b.git\n",
            "protocol=https\nhost=gitlab.com\n",
            "host=github.com\n",
        ] {
            let mut out = Vec::new();
            credential_get(input, |_| panic!("asked for {input:?}"), &mut out).unwrap();
            assert!(out.is_empty(), "{input:?}");
        }
    }

    #[test]
    fn glab_runs_with_the_token_and_its_gitlab_alone() {
        let env = glab_env("test-not-a-real-token", "https://gitlab.example.com");
        let get = |name: &str| env.iter().find(|(key, _)| *key == name).map(|(_, v)| *v);
        assert_eq!(get("GITLAB_TOKEN"), Some("test-not-a-real-token"));
        assert_eq!(get("GITLAB_HOST"), Some("https://gitlab.example.com"));
        assert_eq!(get("GLAB_NO_PROMPT"), Some("1"));
        // Every variable glab reads a token from carries this one.
        for name in ["GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN"] {
            assert_eq!(get(name), Some("test-not-a-real-token"), "{name}");
        }
    }

    #[test]
    fn a_refusal_prints_nothing() {
        let mut out = Vec::new();
        let err = credential_get(
            "protocol=https\nhost=github.com\n",
            |_| {
                Ok(AgentReply::Refused {
                    reason: "nope".into(),
                })
            },
            &mut out,
        )
        .unwrap_err();
        assert_eq!(err, "nope");
        assert!(out.is_empty());
    }
}
