// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a CLI says about the MCP servers it's set up with, kept without
//! anything secret. Claude Code lists every server with its state as each
//! turn starts. Codex tells of one server at a time, as it starts and once
//! it's ready or failed, whenever it loads a thread or its settings change.
//!
//! A failure's text can name a server's address or repeat what the server
//! printed, so [`said`] keeps one short line of it, with each address cut
//! to its host and what looks like a token masked.

use std::collections::HashSet;

use maxhq_core::mask::{mask_text, MASK};
use maxhq_core::tools;
use maxhq_protocol::mcp::{AgentMcp, McpFailure, McpOwner, McpServer, McpState};
use serde_json::Value;

use crate::drive::claude::clip;

/// The most servers kept of one CLI.
const MOST: usize = 64;

/// The longest server name kept.
const NAME_CHARS: usize = 100;

/// The longest reason kept.
const REASON_CHARS: usize = 200;

/// How much of what a CLI said about a failure is read.
const READ_CHARS: usize = 4096;

/// How long a run of letters and digits is a token at the shortest.
const TOKEN_CHARS: usize = 16;

/// The server Codex reaches ChatGPT's own apps through, which no config
/// names.
const CODEX_APPS: &str = "codex_apps";

/// The MCP servers of one agent's CLI, as it last told of them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Servers {
    list: Vec<McpServer>,
    /// The servers Codex hasn't named since it began to load them again.
    /// One it never names is no longer in its config.
    unheard: HashSet<String>,
    /// Whether Codex loads them again for sure.
    sure: bool,
}

impl Servers {
    /// The servers as `maxd` stored them.
    pub fn known(list: &[McpServer]) -> Self {
        Self {
            list: list.to_vec(),
            ..Self::default()
        }
    }

    /// The servers as the agent shows them, none for a CLI without any.
    pub fn shown(&self) -> Option<Box<AgentMcp>> {
        (!self.list.is_empty()).then(|| {
            Box::new(AgentMcp {
                servers: self.list.clone(),
            })
        })
    }

    /// Reads the list in Claude Code's `system/init` line, which replaces
    /// what it said before. A CLI too old to list them changes nothing.
    pub fn claude(&mut self, line: &Value) {
        let Some(servers) = line.get("mcp_servers").and_then(Value::as_array) else {
            return;
        };
        self.list = servers.iter().filter_map(claude).take(MOST).collect();
    }

    /// Reads one of Codex's `mcpServer/startupStatus/updated` notices.
    pub fn codex(&mut self, params: &Value) {
        let Some(server) = codex(params) else {
            tracing::debug!("codex told of an MCP server in a way the driver doesn't know");
            return;
        };
        self.unheard.remove(&server.name);
        let Some(known) = self.list.iter_mut().find(|known| known.name == server.name) else {
            if self.list.len() < MOST {
                self.list.push(server);
            }
            return;
        };
        // Codex starts its servers over when a thread's settings change, and
        // calls off the starts under way then. Until the new start ends, the
        // server is what it was.
        let news = match server.state {
            McpState::Starting => known.state == McpState::Off,
            McpState::Off => known.state == McpState::Starting,
            _ => true,
        };
        if news {
            *known = server;
        }
    }

    /// Codex loads its servers again, and names each one it still has. It
    /// may not, when `sure` is false: a thread let go a moment ago is still
    /// loaded, and comes back with nothing said.
    pub fn loads(&mut self, sure: bool) {
        self.unheard = self.list.iter().map(|known| known.name.clone()).collect();
        self.sure |= sure;
    }

    /// A turn ended, so Codex has named every server it loaded for it. The
    /// others are gone from its config, unless it loaded none again.
    pub fn loaded(&mut self) {
        let unheard = std::mem::take(&mut self.unheard);
        let sure = std::mem::take(&mut self.sure);
        if sure || self.list.iter().any(|known| !unheard.contains(&known.name)) {
            self.list.retain(|known| !unheard.contains(&known.name));
        }
    }

    /// The CLI starts over, so a server that was in trouble gets another
    /// try, and nobody knows yet how that goes.
    pub fn starts_over(&mut self) {
        for known in &mut self.list {
            if known.in_trouble() {
                known.state = McpState::Starting;
                known.why = None;
            }
        }
    }
}

/// A server from Claude Code's list, or none for one in a state MaxHQ
/// doesn't know. It gives no reason for a failure.
fn claude(server: &Value) -> Option<McpServer> {
    let text = |key: &str| server.get(key).and_then(Value::as_str);
    let state = match text("status")? {
        "connected" => McpState::Connected,
        "pending" => McpState::Starting,
        "needs-auth" => McpState::NeedsSignIn,
        "failed" => McpState::Failed,
        "disabled" => McpState::Off,
        _ => return None,
    };
    let name = text("name")?;
    let mut server = McpServer::new(shown_name(name)?, state);
    // Only the program that started the CLI can register an `sdk` server,
    // so one of yours that took the name isn't MaxHQ's.
    if name == tools::SERVER && text("source") == Some("sdk") {
        server.own = Some(McpOwner::Maxhq);
    }
    Some(server)
}

/// A server from one of Codex's notices. Codex words a server you aren't
/// signed in to as one that failed, and marks only a sign-in that ran out.
fn codex(params: &Value) -> Option<McpServer> {
    let text = |key: &str| params.get(key).and_then(Value::as_str);
    let error = text("error").unwrap_or_default();
    let state = match text("status")? {
        "starting" => McpState::Starting,
        "ready" => McpState::Connected,
        "cancelled" => McpState::Off,
        "failed"
            if text("failureReason") == Some("reauthenticationRequired")
                || error.contains("not logged in")
                || error.contains("codex mcp login") =>
        {
            McpState::NeedsSignIn
        }
        "failed" => McpState::Failed,
        _ => return None,
    };
    let name = text("name")?;
    let mut server = McpServer::new(shown_name(name)?, state);
    if state == McpState::Failed {
        server.why = why(error);
    }
    if name == CODEX_APPS {
        server.own = Some(McpOwner::Cli);
    }
    Some(server)
}

/// A server's name on one line, or none for an empty one.
fn shown_name(name: &str) -> Option<String> {
    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    Some(clip(&name, NAME_CHARS)).filter(|name| !name.is_empty())
}

/// Why a server failed, from what the CLI said, or none when it said
/// nothing.
fn why(error: &str) -> Option<McpFailure> {
    if let Some(seconds) = waited(error) {
        return Some(McpFailure::TimedOut { seconds });
    }
    let text = said(error);
    (!text.is_empty()).then_some(McpFailure::Said { text })
}

/// The seconds in "timed out after 30 seconds", the way Codex says a
/// server didn't answer.
fn waited(error: &str) -> Option<u32> {
    let (_, after) = error.split_once("timed out after ")?;
    let (seconds, _) = after.split_once(" second")?;
    seconds.parse().ok()
}

/// What a CLI said, as one short line without anything secret. It hides
/// too much rather than too little.
fn said(text: &str) -> String {
    let text: String = text.chars().take(READ_CHARS).collect();
    let words: Vec<String> = text.split_whitespace().map(without_paths).collect();
    let line = words.join(" ");
    let masked = mask_text(&line);
    let words: Vec<String> = masked.split(' ').map(without_tokens).collect();
    // Last, so a token cut in half can't pass for a word.
    clip(&words.join(" "), REASON_CHARS)
}

/// A word with each address in it cut to its host: the path, the query and
/// the user before the host can each hold a key. A comma or a quote closes
/// an address and can also be part of one, so what follows it goes, up to
/// the next address.
fn without_paths(word: &str) -> String {
    let closes = |c: char| "\"'`)>,;".contains(c);
    let Some((before, mut address)) = word.split_once("://") else {
        return word.to_owned();
    };
    let mut out = before.to_owned();
    loop {
        out.push_str("://");
        let end = |at: Option<usize>| at.unwrap_or(address.len());
        let user = end(address.find(['/', '?', '#'])).max(end(address.find(closes)));
        let host = address[..user].rfind('@').map_or(0, |at| at + 1);
        let host = &address[host..];
        let (host, after) = host.split_at(host.find(closes).unwrap_or(host.len()));
        out.push_str(host.split(['/', '?', '#']).next().unwrap_or(host));
        let rest = after.trim_start_matches(closes);
        out.push_str(&after[..after.len() - rest.len()]);
        let Some((scheme, next)) = rest.split_once("://") else {
            return out;
        };
        let other = |c: char| !c.is_ascii_alphanumeric();
        out.push_str(scheme.rsplit(other).next().unwrap_or(scheme));
        address = next;
    }
}

/// A word with each part that reads like a token masked: letters and
/// digits mixed, for longer than names go.
fn without_tokens(word: &str) -> String {
    let joins = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let mut out = String::with_capacity(word.len());
    let mut rest = word;
    while !rest.is_empty() {
        let end = rest.find(|c| !joins(c)).unwrap_or(rest.len());
        let (part, after) = rest.split_at(end);
        let token = part.split(['_', '-']).any(|run| {
            run.len() >= TOKEN_CHARS
                && run.contains(|c: char| c.is_ascii_digit())
                && run.contains(|c: char| c.is_ascii_alphabetic())
        });
        out.push_str(if token { MASK } else { part });
        let next = after.find(joins).unwrap_or(after.len());
        let (between, after) = after.split_at(next);
        out.push_str(between);
        rest = after;
    }
    out
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// Each server's name and state.
    fn states(servers: &Servers) -> Vec<(&str, McpState)> {
        servers
            .list
            .iter()
            .map(|server| (server.name.as_str(), server.state))
            .collect()
    }

    /// A Codex notice for `name`.
    fn notice(name: &str, status: &str, error: Option<&str>) -> Value {
        json!({"threadId": "t", "name": name, "status": status, "error": error, "failureReason": null})
    }

    #[test]
    fn claude_codes_list_replaces_the_one_before() {
        let mut servers = Servers::default();
        servers.claude(&json!({"mcp_servers": [
            {"name": "maxhq", "status": "connected", "source": "sdk"},
            {"name": "plugin:docs:docs", "status": "needs-auth", "source": "plugin"},
            {"name": "db", "status": "failed", "source": "project"},
            {"name": "mail", "status": "pending", "source": "claudeai"},
            {"name": "old", "status": "disabled"},
            {"name": "odd", "status": "a state from a newer CLI"},
            {"status": "failed"},
        ]}));
        assert_eq!(
            states(&servers),
            [
                ("maxhq", McpState::Connected),
                ("plugin:docs:docs", McpState::NeedsSignIn),
                ("db", McpState::Failed),
                ("mail", McpState::Starting),
                ("old", McpState::Off),
            ]
        );
        assert_eq!(servers.list[0].own, Some(McpOwner::Maxhq));
        assert_eq!(servers.list[2].why, None);

        // A line from a CLI that lists none leaves the last list.
        servers.claude(&json!({"model": "opus"}));
        assert_eq!(servers.list.len(), 5);
        // A server you removed is gone from the next list.
        servers.claude(&json!({"mcp_servers": [{"name": "db", "status": "connected"}]}));
        assert_eq!(states(&servers), [("db", McpState::Connected)]);
        servers.claude(&json!({"mcp_servers": []}));
        assert!(servers.list.is_empty());
    }

    #[test]
    fn a_server_of_yours_named_maxhq_isnt_maxhqs() {
        let mut servers = Servers::default();
        servers.claude(&json!({"mcp_servers": [
            {"name": "maxhq", "status": "failed", "source": "user"},
        ]}));
        assert_eq!(servers.list[0].own, None);
    }

    #[test]
    fn codex_tells_of_one_server_at_a_time() {
        let mut servers = Servers::default();
        for name in ["docs", "db", "slow", "codex_apps"] {
            servers.codex(&notice(name, "starting", None));
        }
        servers.codex(&notice("docs", "ready", None));
        let error = "The db MCP server is not logged in. Run `codex mcp login db`.";
        servers.codex(&notice("db", "failed", Some(error)));
        let error = "MCP client for `slow` timed out after 30 seconds. Add or adjust \
                     `startup_timeout_sec` in your config.toml";
        servers.codex(&notice("slow", "failed", Some(error)));
        servers.codex(&notice("codex_apps", "failed", Some("no")));
        assert_eq!(
            states(&servers),
            [
                ("docs", McpState::Connected),
                ("db", McpState::NeedsSignIn),
                ("slow", McpState::Failed),
                ("codex_apps", McpState::Failed),
            ]
        );
        let [_, db, slow, apps] = &servers.list[..] else {
            panic!("four servers");
        };
        assert_eq!(db.why, None);
        assert_eq!(slow.why, Some(McpFailure::TimedOut { seconds: 30 }));
        assert!(!apps.in_trouble());

        // A sign-in that ran out says so in its own field.
        let mut expired = notice("docs", "failed", Some("requires OAuth reauthentication"));
        expired["failureReason"] = "reauthenticationRequired".into();
        servers.codex(&expired);
        assert_eq!(servers.list[0].state, McpState::NeedsSignIn);
    }

    #[test]
    fn a_server_codex_starts_over_stays_what_it_was_until_that_ends() {
        let mut servers = Servers::default();
        servers.codex(&notice("db", "starting", None));
        servers.codex(&notice("db", "failed", Some("no")));
        servers.codex(&notice("db", "starting", None));
        assert_eq!(states(&servers), [("db", McpState::Failed)]);
        servers.codex(&notice("db", "cancelled", None));
        assert_eq!(states(&servers), [("db", McpState::Failed)]);
        servers.codex(&notice("db", "ready", None));
        assert_eq!(states(&servers), [("db", McpState::Connected)]);

        // A first start called off isn't running, until the next one.
        servers.codex(&notice("docs", "starting", None));
        servers.codex(&notice("docs", "cancelled", None));
        assert_eq!(servers.list[1].state, McpState::Off);
        servers.codex(&notice("docs", "starting", None));
        assert_eq!(servers.list[1].state, McpState::Starting);
    }

    #[test]
    fn a_server_codex_no_longer_loads_goes_once_the_turn_ends() {
        let mut servers = Servers::default();
        servers.codex(&notice("docs", "ready", None));
        servers.codex(&notice("db", "failed", Some("no")));
        servers.loaded();
        assert_eq!(servers.list.len(), 2);
        servers.loads(false);
        servers.codex(&notice("docs", "starting", None));
        assert_eq!(servers.list.len(), 2);
        servers.loaded();
        assert_eq!(states(&servers), [("docs", McpState::Connected)]);

        // With nothing said, a thread that may still be loaded kept them.
        servers.loads(false);
        servers.loaded();
        assert_eq!(servers.list.len(), 1);
        servers.loads(true);
        servers.loads(false);
        servers.loaded();
        assert!(servers.list.is_empty());
    }

    #[test]
    fn a_cli_that_starts_over_gives_a_server_in_trouble_another_try() {
        let mut servers = Servers::default();
        servers.codex(&notice("docs", "ready", None));
        servers.codex(&notice("db", "failed", Some("no")));
        servers.starts_over();
        assert_eq!(
            states(&servers),
            [("docs", McpState::Connected), ("db", McpState::Starting)]
        );
        assert_eq!(servers.list[1].why, None);
    }

    #[test]
    fn a_reason_is_one_short_line() {
        assert_eq!(
            said("MCP client for `db` failed to start:\n  No such file\tor directory (os error 2)"),
            "MCP client for `db` failed to start: No such file or directory (os error 2)"
        );
        let long = said(&"word ".repeat(500));
        assert!(long.chars().count() <= REASON_CHARS + 1, "{long}");
        assert_eq!(why("  "), None);
    }

    #[test]
    fn a_reason_keeps_no_secret() {
        // Built from parts, so no scanner takes the tests for a leak.
        let key = ["9f8e7d6c", "5b4a3f2e1d0c"].concat();
        let github = ["ghp_", "0123456789abcdefghijABCDEFGHIJ012345"].concat();
        for (error, shown) in [
            (
                format!("error for url (https://mcp.example.com/s/{key}/sse?key={key})"),
                "error for url (https://mcp.example.com)".to_owned(),
            ),
            (
                format!("couldn't reach https://me:{key}@mcp.example.com/sse, giving up"),
                "couldn't reach https://mcp.example.com, giving up".to_owned(),
            ),
            (
                format!("server said: bad key {key}."),
                "server said: bad key [hidden].".to_owned(),
            ),
            (
                format!("token {github} was refused"),
                "token [hidden] was refused".to_owned(),
            ),
            (
                format!("API_KEY={key} node server.js exited"),
                "API_KEY=[hidden] node server.js exited".to_owned(),
            ),
            (
                "npm error 404 '@acme/mcp-server-postgres@2.1.0' is not in this registry"
                    .to_owned(),
                "npm error 404 '@acme/mcp-server-postgres@2.1.0' is not in this registry"
                    .to_owned(),
            ),
        ] {
            assert_eq!(said(&error), shown);
        }
        // A key too short to look like one goes with the path it's in, also
        // in a word with more than one address, or a comma in one.
        for (error, shown) in [
            (
                "tried https://a.example/x,https://b.example/y?key=abc123",
                "tried https://a.example,https://b.example",
            ),
            (
                "tried 'https://a.example/x','https://me:pw1@b.example/y/abc123'",
                "tried 'https://a.example','https://b.example'",
            ),
            (
                "no answer from https://a.example/x?ids=1,2&key=abc123",
                "no answer from https://a.example,",
            ),
            (
                "sent to https://a.example/in?next=https://b.example/cb?code=abc123",
                "sent to https://a.example",
            ),
            (
                "couldn't reach https://me:abc,123@a.example/x",
                "couldn't reach https://a.example",
            ),
        ] {
            assert_eq!(said(error), shown);
        }
        // One that the cut would split goes whole too.
        let long = format!("{} {key}", "x".repeat(REASON_CHARS - 6));
        assert!(!said(&long).contains(&key[..5]), "{}", said(&long));
    }

    #[test]
    fn a_name_fits_on_one_line() {
        assert_eq!(shown_name("a\u{1b}[2Jb\n").as_deref(), Some("a[2Jb"));
        assert_eq!(shown_name("\n"), None);
        let long = shown_name(&"n".repeat(500)).unwrap();
        assert_eq!(long.chars().count(), NAME_CHARS + 1);
    }

    #[test]
    fn a_cli_with_no_end_of_servers_keeps_the_first() {
        let mut servers = Servers::default();
        for at in 0..MOST + 5 {
            servers.codex(&notice(&format!("s{at}"), "ready", None));
        }
        assert_eq!(servers.list.len(), MOST);
        let many: Vec<Value> = (0..MOST + 5)
            .map(|at| json!({"name": format!("s{at}"), "status": "connected"}))
            .collect();
        servers.claude(&json!({"mcp_servers": many}));
        assert_eq!(servers.list.len(), MOST);
    }
}
