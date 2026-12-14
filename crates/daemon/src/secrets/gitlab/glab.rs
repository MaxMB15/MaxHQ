// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Reading GitLab through `glab`'s own login, where this device has no
//! sign-in of MaxHQ's for a host: `glab auth status` says which hosts it's
//! signed in to, and `glab api` reads, GETs and GraphQL queries only.
//! `maxd` never sees that login. It runs `glab` with no token, host or
//! debug switch in its environment and lets `glab` read its own, so
//! nothing here holds or logs a token.

use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;
use tokio::process::Command;
use tokio::sync::Semaphore;

use super::api::{graphql_data, message, Paced};
use super::GitlabError;
use crate::secrets::github::{run_cli, Ran, Reply, RunError};
use crate::service::find_program;

/// How long one run may take before it's stopped.
const TIMEOUT: Duration = Duration::from_secs(15);
/// The most runs at once.
const RUNS: usize = 4;
/// Variables that would sign `glab` in as someone else, point it at
/// another host, or make it print more than its reply.
const UNSET: [&str; 9] = [
    "GITLAB_TOKEN",
    "GITLAB_ACCESS_TOKEN",
    "OAUTH_TOKEN",
    "GITLAB_HOST",
    "GL_HOST",
    "GITLAB_API_HOST",
    "GLAB_DEBUG",
    "DEBUG",
    "FORCE_HYPERLINKS",
];
/// Variables that keep `glab` from asking anything, checking for updates
/// or coloring what it prints.
const SET: [(&str, &str); 4] = [
    ("GLAB_NO_PROMPT", "1"),
    ("NO_PROMPT", "1"),
    ("GLAB_CHECK_UPDATE", "false"),
    ("NO_COLOR", "1"),
];

/// A host `glab` is signed in to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GlabHost {
    /// The host, in lower case.
    pub host: String,
    /// Who it's signed in as.
    pub login: String,
    /// Where GitLab is, from its REST endpoint: `https://{host}`, with the
    /// path of a GitLab under one.
    pub url: String,
}

/// `glab` on this device, run a few at a time.
pub struct Glab {
    runner: Runner,
    runs: Semaphore,
}

/// What runs `glab`.
enum Runner {
    /// The program itself, found again on each run so one installed later
    /// is used.
    Program,
    /// A test's stand-in, which answers on the spot.
    #[cfg(test)]
    Fake(Answer),
}

/// How a test's stand-in answers a run's arguments.
#[cfg(test)]
type Answer = Box<dyn Fn(&[String]) -> Result<Ran, RunError> + Send + Sync>;

impl Glab {
    /// The `glab` installed on this device.
    pub fn installed() -> Self {
        Self::with(Runner::Program)
    }

    /// A stand-in that answers each run's arguments with `answer`.
    #[cfg(test)]
    pub fn fake(
        answer: impl Fn(&[String]) -> Result<Ran, RunError> + Send + Sync + 'static,
    ) -> Self {
        Self::with(Runner::Fake(Box::new(answer)))
    }

    fn with(runner: Runner) -> Self {
        Self {
            runner,
            runs: Semaphore::new(RUNS),
        }
    }

    /// The hosts `glab` is signed in to. None when there's no `glab` or it
    /// couldn't say, which isn't the same as signed in nowhere.
    pub async fn hosts(&self) -> Option<Vec<GlabHost>> {
        let args = ["auth", "status"].map(str::to_owned);
        let ran = self.run(&args).await.ok()?;
        // It prints each host's status as errors, whatever came of it.
        let mut said = String::from_utf8_lossy(&ran.stdout).into_owned();
        said.push('\n');
        said.push_str(&String::from_utf8_lossy(&ran.stderr));
        Some(signed_in(&said))
    }

    /// `GET path` under the REST API of the GitLab at `host`.
    pub async fn get(&self, host: &str, path: &str) -> Result<(Value, Paced), GitlabError> {
        let mut args: Vec<String> = ["api", "--hostname", host, "--method", "GET", "--include"]
            .map(str::to_owned)
            .into();
        args.push(path.trim_start_matches('/').to_owned());
        let ran = self.run_api(&args).await?;
        read(&ran)
    }

    /// A GraphQL query on the GitLab at `host`. `variables` are strings.
    pub async fn graphql(
        &self,
        host: &str,
        query: &str,
        variables: &[(&str, String)],
    ) -> Result<(Value, Paced), GitlabError> {
        let mut args: Vec<String> = ["api", "graphql", "--hostname", host, "--include", "-f"]
            .map(str::to_owned)
            .into();
        args.push(format!("query={query}"));
        for (name, value) in variables {
            args.push("-f".to_owned());
            args.push(format!("{name}={value}"));
        }
        let ran = self.run_api(&args).await?;
        let (reply, paced) = read(&ran)?;
        Ok((graphql_data(reply)?, paced))
    }

    async fn run_api(&self, args: &[String]) -> Result<Ran, GitlabError> {
        self.run(args).await.map_err(|err| match err {
            RunError::Missing => GitlabError::GlabFailed("glab isn't installed".to_owned()),
            RunError::TimedOut => GitlabError::GlabFailed(format!(
                "it didn't answer within {} seconds",
                TIMEOUT.as_secs()
            )),
            RunError::Failed(reason) => GitlabError::GlabFailed(reason),
        })
    }

    async fn run(&self, args: &[String]) -> Result<Ran, RunError> {
        let _turn = self
            .runs
            .acquire()
            .await
            .map_err(|_| RunError::Failed("it stopped taking runs".to_owned()))?;
        match &self.runner {
            Runner::Program => {
                let program = find_program("glab").ok_or(RunError::Missing)?;
                run_cli(command(program, args), TIMEOUT).await
            }
            #[cfg(test)]
            Runner::Fake(answer) => answer(args),
        }
    }
}

/// `program` with `args`, its environment cleared of tokens and hosts,
/// and nothing to read.
fn command(program: PathBuf, args: &[String]) -> Command {
    let mut command = crate::drive::programs::command(&program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for name in UNSET {
        command.env_remove(name);
    }
    for (name, value) in SET {
        command.env(name, value);
    }
    command
}

/// What a run says GitLab answered. `--include` puts the status and
/// headers first.
fn read(ran: &Ran) -> Result<(Value, Paced), GitlabError> {
    if let Some(reply) = Reply::split(&ran.stdout) {
        return match reply.status {
            200..=299 => serde_json::from_slice(reply.body)
                .map(|value| (value, reply.paced()))
                .map_err(|_| GitlabError::BadReply),
            401 => Err(GitlabError::GlabFailed(
                "glab's sign-in stopped working. Run glab auth login on this device".to_owned(),
            )),
            429 => Err(GitlabError::RateLimited(60)),
            status => Err(GitlabError::Refused {
                status,
                message: message(reply.body, Some(reply.reason)),
            }),
        };
    }
    let said = String::from_utf8_lossy(&ran.stderr);
    let said = said.lines().map(str::trim).find(|line| !line.is_empty());
    Err(GitlabError::GlabFailed(match said {
        Some(line) => line.chars().take(300).collect(),
        None => match ran.code {
            Some(code) => format!("it exited with {code}"),
            None => "it was stopped".to_owned(),
        },
    }))
}

impl Reply<'_> {
    /// What the reply's headers said of the rate limit.
    fn paced(&self) -> Paced {
        let number = |name: &str| {
            self.header(name)
                .and_then(|value| value.trim().parse::<u64>().ok())
        };
        Paced {
            remaining: number("ratelimit-remaining").and_then(|left| u32::try_from(left).ok()),
            limit: number("ratelimit-limit").and_then(|limit| u32::try_from(limit).ok()),
            reset: number("ratelimit-reset"),
        }
    }
}

/// The hosts `glab auth status` says it's signed in to, each from its
/// "Logged in to HOST as USER" line, with the REST endpoint that follows
/// it, where it says one.
pub fn signed_in(said: &str) -> Vec<GlabHost> {
    let mut hosts: Vec<GlabHost> = Vec::new();
    for line in said.lines().map(plain) {
        if let Some(rest) = line.split("Logged in to ").nth(1) {
            let mut words = rest.split_whitespace();
            let (Some(host), Some("as"), Some(login)) = (words.next(), words.next(), words.next())
            else {
                continue;
            };
            let host = host.to_ascii_lowercase();
            hosts.retain(|seen| seen.host != host);
            hosts.push(GlabHost {
                url: format!("https://{host}"),
                host,
                login: login.to_owned(),
            });
        } else if let Some(endpoint) = line.split("REST API Endpoint: ").nth(1)
            && let Some(last) = hosts.last_mut()
        {
            let endpoint = endpoint.trim().trim_end_matches('/');
            if let Some(url) = endpoint.strip_suffix("/api/v4")
                && url.starts_with(&format!("https://{}", last.host))
            {
                last.url = url.to_owned();
            }
        }
    }
    hosts
}

/// A line without the color codes a `glab` that ignores `NO_COLOR` adds.
fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // An escape runs to its final letter.
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::ffi::OsStr;
    use std::path::Path;

    use super::*;

    #[test]
    fn auth_status_names_each_host_signed_in_and_its_endpoint() {
        let said = "gitlab.com\n  \u{1b}[32m✓\u{1b}[0m Logged in to gitlab.com as octo (keyring)\n  ✓ Git operations for gitlab.com configured to use ssh protocol.\n  ✓ REST API Endpoint: https://gitlab.com/api/v4/\n  ✓ Token found: **************************\ncode.example.test\n  ✓ Logged in to Code.Example.test as other (config)\n  ✓ REST API Endpoint: https://code.example.test/gitlab/api/v4/\nbroken.example.test\n  x broken.example.test: API call failed: 401 Unauthorized\n";
        assert_eq!(
            signed_in(said),
            [
                GlabHost {
                    host: "gitlab.com".into(),
                    login: "octo".into(),
                    url: "https://gitlab.com".into(),
                },
                GlabHost {
                    host: "code.example.test".into(),
                    login: "other".into(),
                    url: "https://code.example.test/gitlab".into(),
                },
            ]
        );
        assert!(signed_in("No GitLab instances configured.").is_empty());
    }

    #[test]
    fn a_reply_reads_with_its_rate_limit() {
        let out = "HTTP/2.0 200 OK\r\nContent-Type: application/json\r\nRatelimit-Remaining: 1990\r\nRatelimit-Limit: 2000\r\n\r\n[1,2]";
        let ran = Ran {
            code: Some(0),
            stdout: out.as_bytes().to_vec(),
            stderr: Vec::new(),
        };
        let (value, paced) = read(&ran).unwrap();
        assert_eq!(value, serde_json::json!([1, 2]));
        assert_eq!((paced.remaining, paced.limit), (Some(1990), Some(2000)));
        let missing = "HTTP/2.0 404 Not Found\r\n\r\n{\"message\":\"404 Project Not Found\"}";
        let ran = Ran {
            code: Some(1),
            stdout: missing.as_bytes().to_vec(),
            stderr: Vec::new(),
        };
        assert_eq!(
            read(&ran).unwrap_err(),
            GitlabError::Refused {
                status: 404,
                message: "404 Project Not Found".to_owned()
            }
        );
    }

    #[test]
    fn a_run_carries_no_token_or_host_and_asks_nothing() {
        let command = command(Path::new("glab").to_owned(), &["api".to_owned()]);
        let envs: HashMap<&OsStr, Option<&OsStr>> = command.as_std().get_envs().collect();
        for name in [
            "GITLAB_TOKEN",
            "GITLAB_ACCESS_TOKEN",
            "OAUTH_TOKEN",
            "GITLAB_HOST",
        ] {
            assert_eq!(envs.get(OsStr::new(name)), Some(&None), "{name}");
        }
        assert_eq!(
            envs.get(OsStr::new("GLAB_NO_PROMPT")),
            Some(&Some(OsStr::new("1")))
        );
    }
}
