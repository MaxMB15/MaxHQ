// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A GitLab that runs inside the test, on 127.0.0.1, over plain HTTP or,
//! for a GitLab of your own behind a CA of your own, over TLS with a
//! certificate that CA signed. It signs you in through an OAuth
//! application's device flow and hands out tokens such as
//! `glpat-test-not-a-real-token-1`, takes a pasted token it knows, and
//! answers the REST and GraphQL reads and writes a merge request's source
//! makes, and those of the runs that wait on you, its manual jobs and its
//! deployments held for approval, and a project's webhooks, from what the
//! test put in its state. It makes and revokes project access tokens for
//! containers, whose bots reach that project alone. It keeps every request
//! it got, and can answer
//! every one with 429.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};

use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, ExtendedKeyUsagePurpose, IsCa, KeyPair,
    KeyUsagePurpose,
};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpListener;

/// The test application's client ID.
pub const CLIENT_ID: &str = "test0client0id";
/// What every token starts with.
pub const TOKEN_PREFIX: &str = "glpat-test-not-a-real-token-";
/// What every refresh token starts with.
pub const REFRESH_PREFIX: &str = "glrt-test-not-a-real-token-";
/// The device code every device flow polls with.
pub const DEVICE_CODE: &str = "test-not-a-real-device-code";
/// The code you'd enter on GitLab.
pub const USER_CODE: &str = "ABCD-1234";
/// Who every token signs in as.
pub const LOGIN: &str = "octo";

/// One request the server got.
#[derive(Clone, Debug)]
pub struct Request {
    /// Its method.
    pub method: String,
    /// Its path and query.
    pub target: String,
    /// The bearer token it carried.
    pub token: Option<String>,
    /// Its body, as JSON or a form's fields.
    pub body: Value,
}

/// What the fake GitLab holds.
pub struct State {
    /// Every request, oldest first.
    pub requests: Vec<Request>,
    /// Whether the device flow is offered at all.
    pub device_flow: bool,
    /// What each poll answers before the token, in order.
    pub polls: VecDeque<&'static str>,
    /// Seconds each access token lasts, or none.
    pub expires_in: Option<u64>,
    /// The tokens that work, with whether each is a personal access
    /// token and its scopes.
    pub tokens: HashMap<String, Vec<&'static str>>,
    /// The refresh token that works now.
    pub refresh: Option<String>,
    /// How many tokens were handed out.
    pub issued: usize,
    /// The open MRs every project lists, as GraphQL gives them.
    pub open: Vec<Value>,
    /// Every MR by number, as GraphQL gives one.
    pub mrs: HashMap<u64, Value>,
    /// Notes by MR number, as REST gives them.
    pub notes: HashMap<u64, Vec<Value>>,
    /// The project's MRs, as REST lists them.
    pub listed: Vec<Value>,
    /// The project's issues, as REST lists them.
    pub issues: Vec<Value>,
    /// The project, as REST gives it.
    pub project: Value,
    /// Whether every request is answered with 429.
    pub limited: bool,
    /// The `RateLimit-*` headers every reply carries: left, allowed, reset.
    pub rate: Option<(u32, u32, u64)>,
    /// Whether the user may merge and approve.
    pub may_write: bool,
    /// What holds the project's pipelines, for the runs that wait on you.
    pub gates: Gates,
    /// Whether the user who signed in is a Maintainer of the project.
    pub maintainer: bool,
    /// Whether the project may have project access tokens, which gitlab.com
    /// keeps to Premium and Ultimate.
    pub project_tokens: bool,
    /// The project access tokens made, as GitLab lists them, with the token
    /// itself and whether it was revoked.
    pub made: Vec<Value>,
    /// The tokens whose user is a project's bot, which belongs to that
    /// project alone.
    pub bots: Vec<String>,
    /// The project's webhooks, as made, with their secrets.
    pub hooks: Vec<Value>,
    /// Whether this GitLab is older than signed webhooks, so it takes no
    /// signing secret.
    pub unsigned_hooks: bool,
}

/// The project every token reaches: its ID and its path.
pub const PROJECT_ID: u64 = 42;
/// The project's path.
pub const PROJECT_PATH: &str = "group/app";

/// A project's pipelines, jobs and deployments, as REST gives them.
#[derive(Default)]
pub struct Gates {
    /// Each pipeline by ID, as `GET .../pipelines/:id` gives it.
    pub pipelines: HashMap<u64, Value>,
    /// Every job, as the jobs lists give them, with its `pipeline`.
    pub jobs: Vec<Value>,
    /// Every deployment, with its `approval_summary` where the tier has
    /// one, as `GET .../deployments/:id` gives it.
    pub deployments: Vec<Value>,
    /// The protected environments, or none to answer 403, as for a role
    /// that can't list them.
    pub protected: Option<Vec<Value>>,
    /// What an approval is refused with, if anything.
    pub refuse: Option<(u16, &'static str)>,
    /// Each approval taken: the deployment, and the body.
    pub approvals: Vec<(u64, Value)>,
    /// Each job run, by ID.
    pub played: Vec<u64>,
}

/// The server, and what it knows.
pub struct Fake {
    /// Where it is, as a sign-in names it.
    pub url: String,
    /// The CA certificate its TLS chains to, as PEM, when it speaks TLS.
    pub ca: Option<String>,
    state: Arc<Mutex<State>>,
}

impl Fake {
    /// Starts a GitLab on plain HTTP.
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(State::default()));
        let serving = state.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let state = serving.clone();
                tokio::spawn(async move {
                    let _ = serve(stream, &state).await;
                });
            }
        });
        Self {
            url,
            ca: None,
            state,
        }
    }

    /// Starts a GitLab at `https://localhost`, whose certificate a CA of
    /// its own signed.
    pub async fn start_tls() -> Self {
        let (ca, config) = tls();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(Mutex::new(State::default()));
        let serving = state.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let state = serving.clone();
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    if let Ok(stream) = acceptor.accept(stream).await {
                        let _ = serve(stream, &state).await;
                    }
                });
            }
        });
        Self {
            url: format!("https://localhost:{port}"),
            ca: Some(ca),
            state,
        }
    }

    /// What the server knows, for the test to read or change.
    pub fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    /// The host a sign-in names.
    pub fn host(&self) -> String {
        let rest = self.url.split_once("://").map_or("", |(_, rest)| rest);
        rest.split(':').next().unwrap_or_default().to_owned()
    }

    /// A project access token you made for the project, with `scopes`,
    /// whose bot belongs to the project alone.
    pub fn bot_token(&self, scopes: &[&'static str]) -> String {
        let token = self.token(scopes);
        self.state().bots.push(token.clone());
        token
    }

    /// The project access tokens made that weren't revoked.
    pub fn live_made(&self) -> Vec<Value> {
        self.state()
            .made
            .iter()
            .filter(|made| made["revoked"] == false)
            .cloned()
            .collect()
    }

    /// A personal access token that works, with `scopes`.
    pub fn token(&self, scopes: &[&'static str]) -> String {
        let mut state = self.state();
        state.issued += 1;
        let token = format!("{TOKEN_PREFIX}{}", state.issued);
        state.tokens.insert(token.clone(), scopes.to_vec());
        token
    }
}

impl Default for State {
    fn default() -> Self {
        Self {
            requests: Vec::new(),
            device_flow: true,
            polls: VecDeque::new(),
            expires_in: Some(7_200),
            tokens: HashMap::new(),
            refresh: None,
            issued: 0,
            open: Vec::new(),
            mrs: HashMap::new(),
            notes: HashMap::new(),
            listed: Vec::new(),
            issues: Vec::new(),
            project: json!({ "default_branch": "main", "squash_option": "default_off" }),
            limited: false,
            rate: None,
            may_write: true,
            gates: Gates::default(),
            maintainer: true,
            project_tokens: true,
            made: Vec::new(),
            bots: Vec::new(),
            hooks: Vec::new(),
            unsigned_hooks: false,
        }
    }
}

/// A scope by its name, as the fake keeps scopes.
fn scope(name: &str) -> &'static str {
    match name {
        "api" => "api",
        "read_api" => "read_api",
        "read_repository" => "read_repository",
        "write_repository" => "write_repository",
        "read_user" => "read_user",
        _ => "other",
    }
}

/// A CA, as PEM, and a server's TLS settings with a certificate it signed
/// for localhost, good from yesterday for a month.
fn tls() -> (String, rustls::ServerConfig) {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let today = jiff::Timestamp::now()
        .to_zoned(jiff::tz::TimeZone::UTC)
        .date();
    let day = |date: jiff::civil::Date| {
        rcgen::date_time_ymd(
            i32::from(date.year()),
            u8::try_from(date.month()).unwrap(),
            u8::try_from(date.day()).unwrap(),
        )
    };
    let from = day(today.yesterday().unwrap());
    let until = day(today.checked_add(jiff::Span::new().days(30)).unwrap());
    let ca_key = KeyPair::generate().unwrap();
    let mut ca = CertificateParams::default();
    ca.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    ca.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    ca.distinguished_name = DistinguishedName::new();
    ca.distinguished_name
        .push(rcgen::DnType::CommonName, "MaxHQ test CA");
    ca.not_before = from;
    ca.not_after = until;
    let ca = rcgen::CertifiedIssuer::self_signed(ca, ca_key).unwrap();
    let leaf_key = KeyPair::generate().unwrap();
    let mut leaf = CertificateParams::new(vec!["localhost".to_owned()]).unwrap();
    leaf.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    leaf.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    leaf.not_before = from;
    leaf.not_after = until;
    let leaf_cert = leaf.signed_by(&leaf_key, &ca).unwrap();
    let config = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(
            vec![leaf_cert.der().clone(), ca.der().clone()],
            rustls::pki_types::PrivateKeyDer::Pkcs8(leaf_key.serialize_der().into()),
        )
        .unwrap();
    (pem(ca.der()), config)
}

/// A certificate as PEM.
fn pem(der: &[u8]) -> String {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    let body = STANDARD.encode(der);
    let lines: Vec<&str> = body
        .as_bytes()
        .chunks(64)
        .map(|line| std::str::from_utf8(line).unwrap())
        .collect();
    format!(
        "-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n",
        lines.join("\n")
    )
}

/// Answers one request on `stream`, then closes it.
async fn serve<S: AsyncRead + AsyncWrite + Unpin>(
    mut stream: S,
    state: &Mutex<State>,
) -> std::io::Result<()> {
    let mut read = Vec::new();
    let mut chunk = [0; 4096];
    let head_end = loop {
        let got = stream.read(&mut chunk).await?;
        if got == 0 {
            return Ok(());
        }
        read.extend_from_slice(&chunk[..got]);
        if let Some(at) = read.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
    };
    let head = String::from_utf8_lossy(&read[..head_end]).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let method = first.next().unwrap_or_default().to_owned();
    let target = first.next().unwrap_or_default().to_owned();
    let mut length = 0;
    let mut token = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        match name.trim().to_ascii_lowercase().as_str() {
            "content-length" => length = value.trim().parse().unwrap_or(0),
            "authorization" => token = value.trim().strip_prefix("Bearer ").map(str::to_owned),
            _ => {}
        }
    }
    while read.len() < head_end + length {
        let got = stream.read(&mut chunk).await?;
        if got == 0 {
            break;
        }
        read.extend_from_slice(&chunk[..got]);
    }
    let body = &read[head_end..(head_end + length).min(read.len())];
    let body = serde_json::from_slice(body).unwrap_or_else(|_| {
        let fields: serde_json::Map<String, Value> = url::form_urlencoded::parse(body)
            .map(|(name, value)| (name.into_owned(), Value::String(value.into_owned())))
            .collect();
        Value::Object(fields)
    });
    let (status, reply, extra) = {
        let mut state = state.lock().unwrap();
        state.requests.push(Request {
            method: method.clone(),
            target: target.clone(),
            token: token.clone(),
            body: body.clone(),
        });
        let rate = state
            .rate
            .map(|(left, limit, reset)| {
                format!("ratelimit-remaining: {left}\r\nratelimit-limit: {limit}\r\nratelimit-reset: {reset}\r\n")
            })
            .unwrap_or_default();
        if state.limited {
            (
                429,
                json!({ "message": "Retry later" }),
                format!("retry-after: 30\r\n{rate}"),
            )
        } else {
            let (status, reply) = state.answer(&method, &target, token.as_deref(), &body);
            (status, reply, rate)
        }
    };
    let reply = reply.to_string();
    let response = format!(
        "HTTP/1.1 {status} Fake\r\ncontent-type: application/json\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n{reply}",
        reply.len()
    );
    stream.write_all(response.as_bytes()).await?;
    stream.shutdown().await
}

impl State {
    /// The status and reply for one request.
    fn answer(
        &mut self,
        method: &str,
        target: &str,
        token: Option<&str>,
        body: &Value,
    ) -> (u16, Value) {
        let field = |name: &str| body[name].as_str().unwrap_or_default().to_owned();
        match (method, target) {
            ("POST", "/oauth/authorize_device") => {
                if !self.device_flow {
                    return (404, json!({ "message": "404 Not Found" }));
                }
                if field("client_id") != CLIENT_ID {
                    return (
                        401,
                        json!({ "error": "invalid_client", "error_description": "Client authentication failed" }),
                    );
                }
                (
                    200,
                    json!({
                        "device_code": DEVICE_CODE,
                        "user_code": USER_CODE,
                        "verification_uri": "https://gitlab.example.test/oauth/device",
                        "expires_in": 300,
                        "interval": 5,
                        "scope_asked": field("scope"),
                    }),
                )
            }
            ("POST", "/oauth/token") => match field("grant_type").as_str() {
                "urn:ietf:params:oauth:grant-type:device_code" => {
                    if field("device_code") != DEVICE_CODE {
                        return (400, json!({ "error": "invalid_grant" }));
                    }
                    if let Some(error) = self.polls.pop_front() {
                        return (400, json!({ "error": error }));
                    }
                    (200, self.issue(&field("scope")))
                }
                "refresh_token" => {
                    if Some(field("refresh_token")) != self.refresh {
                        return (400, json!({ "error": "invalid_grant" }));
                    }
                    (200, self.issue(""))
                }
                _ => (400, json!({ "error": "unsupported_grant_type" })),
            },
            _ => {
                let Some(scopes) = token.and_then(|token| self.tokens.get(token)).cloned() else {
                    return (401, json!({ "message": "401 Unauthorized" }));
                };
                let token = token.unwrap_or_default();
                if let Some(answer) = self.containers(method, target, token, body) {
                    return answer;
                }
                self.api(method, target, &scopes, body)
            }
        }
    }

    /// A new access token and refresh token.
    fn issue(&mut self, _scope: &str) -> Value {
        self.issued += 1;
        let token = format!("{TOKEN_PREFIX}{}", self.issued);
        let refresh = format!("{REFRESH_PREFIX}{}", self.issued);
        self.tokens.insert(token.clone(), Vec::new());
        self.refresh = Some(refresh.clone());
        json!({
            "access_token": token,
            "token_type": "Bearer",
            "expires_in": self.expires_in,
            "refresh_token": refresh,
            "created_at": 1_765_000_000,
        })
    }

    /// What the API answers about the project's own access tokens and who
    /// a token reaches, or none for anything else.
    fn containers(
        &mut self,
        method: &str,
        target: &str,
        token: &str,
        body: &Value,
    ) -> Option<(u16, Value)> {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let bot = self.bots.iter().any(|known| known == token);
        let tokens_path = format!("/api/v4/projects/{PROJECT_ID}/access_tokens");
        Some(match (method, path) {
            ("GET", "/api/v4/projects") if query.contains("membership=true") => {
                let mine = json!({ "id": PROJECT_ID, "path_with_namespace": PROJECT_PATH });
                let other = json!({ "id": 7, "path_with_namespace": "someone/else" });
                (
                    200,
                    if bot {
                        json!([mine])
                    } else {
                        json!([mine, other])
                    },
                )
            }
            ("POST", path) if path == tokens_path => {
                if !self.project_tokens {
                    return Some((
                        403,
                        json!({ "message": "403 Forbidden - Project access tokens are not available on this plan" }),
                    ));
                }
                if !self.maintainer || bot {
                    return Some((403, json!({ "message": "403 Forbidden" })));
                }
                self.issued += 1;
                let value = format!("{TOKEN_PREFIX}{}", self.issued);
                let scopes: Vec<&'static str> = body["scopes"]
                    .as_array()
                    .map(|scopes| scopes.iter().filter_map(Value::as_str).map(scope).collect())
                    .unwrap_or_default();
                self.tokens.insert(value.clone(), scopes);
                self.bots.push(value.clone());
                let id = 100 + self.made.len() as u64;
                let made = json!({
                    "id": id,
                    "name": body["name"],
                    "description": body["description"],
                    "scopes": body["scopes"],
                    "expires_at": body["expires_at"],
                    "access_level": body["access_level"],
                    "active": true,
                    "revoked": false,
                    "token": value,
                });
                self.made.push(made.clone());
                (201, made)
            }
            ("DELETE", path) if path.starts_with(&format!("{tokens_path}/")) => {
                if !self.maintainer || bot {
                    return Some((403, json!({ "message": "403 Forbidden" })));
                }
                let id = path
                    .rsplit('/')
                    .next()
                    .and_then(|id| id.parse::<u64>().ok());
                match self.made.iter().position(|made| made["id"].as_u64() == id) {
                    Some(at) => {
                        self.revoke(at);
                        (204, Value::Null)
                    }
                    None => (404, json!({ "message": "404 Not Found" })),
                }
            }
            ("DELETE", "/api/v4/personal_access_tokens/self") => {
                match self.made.iter().position(|made| made["token"] == token) {
                    Some(at) => self.revoke(at),
                    None => {
                        self.tokens.remove(token);
                    }
                }
                (204, Value::Null)
            }
            ("GET", path)
                if path
                    .strip_prefix("/api/v4/projects/")
                    .is_some_and(|rest| !rest.contains('/')) =>
            {
                let rest = path.strip_prefix("/api/v4/projects/").unwrap_or_default();
                let asked = url::form_urlencoded::parse(rest.as_bytes())
                    .next()
                    .map(|(name, _)| name.into_owned())
                    .unwrap_or_default();
                if bot && !asked.eq_ignore_ascii_case(PROJECT_PATH) {
                    return Some((404, json!({ "message": "404 Project Not Found" })));
                }
                let level = if bot || !self.maintainer { 30 } else { 40 };
                let mut project = self.project.clone();
                project["id"] = json!(PROJECT_ID);
                project["path_with_namespace"] = json!(PROJECT_PATH);
                // A role the test set stands, except for a bot's.
                if bot || project.get("permissions").is_none() {
                    project["permissions"] = json!({
                        "project_access": { "access_level": level },
                        "group_access": null,
                    });
                }
                (200, project)
            }
            _ => return None,
        })
    }

    /// Revokes the made token at `at`.
    fn revoke(&mut self, at: usize) {
        let made = &mut self.made[at];
        made["revoked"] = json!(true);
        made["active"] = json!(false);
        if let Some(value) = made["token"].as_str() {
            self.tokens.remove(value);
        }
    }

    /// What the API answers a signed-in request.
    fn api(&mut self, method: &str, target: &str, scopes: &[&str], body: &Value) -> (u16, Value) {
        let path = target.split('?').next().unwrap_or_default();
        let mr = |rest: &str| -> Option<(u64, String)> {
            let after = path.split("/merge_requests/").nth(1)?;
            let (number, tail) = after.split_once('/').unwrap_or((after, ""));
            let _ = rest;
            Some((number.parse().ok()?, tail.to_owned()))
        };
        match (method, path) {
            ("GET", "/api/v4/user") => (200, json!({ "id": 7, "username": LOGIN })),
            ("GET", "/api/v4/metadata") => {
                (200, json!({ "version": "17.9.1", "enterprise": false }))
            }
            ("GET", "/api/v4/personal_access_tokens/self") if !scopes.is_empty() => (
                200,
                json!({ "scopes": scopes, "expires_at": "2027-06-30", "active": true }),
            ),
            ("GET", "/api/v4/personal_access_tokens/self") => {
                (404, json!({ "message": "404 Not Found" }))
            }
            ("POST", "/api/graphql") => (200, self.graphql(body)),
            (_, path) if Gates::serves(path) => self.gates.answer(method, target, scopes, body),
            (_, path) if path.contains("/hooks") => self.project_hooks(method, path, scopes, body),
            ("GET", path) if path.ends_with("/repository/branches") => {
                (200, json!([{ "name": "main" }, { "name": "fix" }]))
            }
            ("GET", path) if path.ends_with("/merge_requests") => {
                (200, Value::Array(self.searched(&self.listed, target)))
            }
            ("GET", path) if path.ends_with("/issues") => {
                (200, Value::Array(self.searched(&self.issues, target)))
            }
            ("GET", path) if path.contains("/issues/") => {
                let number = path.rsplit('/').next().and_then(|n| n.parse::<u64>().ok());
                match self
                    .issues
                    .iter()
                    .find(|issue| issue["iid"].as_u64() == number)
                {
                    Some(issue) => (200, issue.clone()),
                    None => (404, json!({ "message": "404 Not found" })),
                }
            }
            ("GET", path)
                if path.starts_with("/api/v4/projects/") && !path.contains("/merge_requests") =>
            {
                (200, self.project.clone())
            }
            ("GET", _) => match mr(path) {
                Some((number, tail)) if tail.is_empty() => {
                    match self
                        .listed
                        .iter()
                        .find(|mr| mr["iid"].as_u64() == Some(number))
                    {
                        Some(mr) => (200, mr.clone()),
                        None => (404, json!({ "message": "404 Not found" })),
                    }
                }
                Some((number, tail)) if tail == "notes" => (
                    200,
                    Value::Array(self.notes.get(&number).cloned().unwrap_or_default()),
                ),
                Some((_, tail)) if tail == "diffs" => (
                    200,
                    json!([{ "new_path": "src/lib.rs", "old_path": "src/lib.rs", "new_file": false, "deleted_file": false, "renamed_file": false, "diff": "@@ -1 +1,2 @@\n-a\n+b\n+c\n" }]),
                ),
                _ => (404, json!({ "message": "404 Not found" })),
            },
            ("POST", path) if path.ends_with("/merge_requests") => {
                if !self.may_write {
                    return (403, json!({ "message": "403 Forbidden" }));
                }
                (
                    201,
                    json!({
                        "iid": 9,
                        "web_url": "https://gitlab.example.test/group/app/-/merge_requests/9",
                        "target_branch": body["target_branch"],
                    }),
                )
            }
            ("PUT" | "POST", _) => {
                let Some((number, tail)) = mr(path) else {
                    return (404, json!({ "message": "404 Not found" }));
                };
                if !self.may_write {
                    return (401, json!({ "message": "401 Unauthorized" }));
                }
                let Some(found) = self.mrs.get_mut(&number) else {
                    return (404, json!({ "message": "404 Not found" }));
                };
                if body["sha"].as_str() != found["diffHeadSha"].as_str() {
                    return (
                        409,
                        json!({ "message": "SHA does not match HEAD of source branch" }),
                    );
                }
                match tail.as_str() {
                    "merge" => {
                        found["state"] = json!("merged");
                        (200, json!({ "state": "merged" }))
                    }
                    "approve" => (201, json!({ "approved": true })),
                    _ => (404, json!({ "message": "404 Not found" })),
                }
            }
            _ => (404, json!({ "message": "404 Not found" })),
        }
    }

    /// What the API answers about the project's webhooks, each one as
    /// GitLab shows it: with whether it has a secret token and a signing
    /// secret, never the secrets.
    fn project_hooks(
        &mut self,
        method: &str,
        path: &str,
        scopes: &[&str],
        body: &Value,
    ) -> (u16, Value) {
        if !scopes.is_empty() && !scopes.contains(&"api") {
            return (403, json!({ "message": "403 Forbidden" }));
        }
        let shown = |hook: &Value| {
            let mut hook = hook.clone();
            if let Some(fields) = hook.as_object_mut() {
                fields.remove("token");
                fields.remove("signing_token");
            }
            hook
        };
        let id = path
            .rsplit('/')
            .next()
            .and_then(|id| id.parse::<u64>().ok());
        let signed = !self.unsigned_hooks;
        let take = |hook: &mut Value, body: &Value| {
            if let (Some(hook), Some(body)) = (hook.as_object_mut(), body.as_object()) {
                for (name, value) in body {
                    hook.insert(name.clone(), value.clone());
                }
            }
            hook["token_present"] = json!(hook["token"].is_string());
            hook["signing_token_present"] = json!(signed && hook["signing_token"].is_string());
        };
        match (method, id) {
            ("GET", None) => (200, Value::Array(self.hooks.iter().map(shown).collect())),
            ("POST", None) => {
                let id = 100 + self.hooks.len() as u64 + self.requests.len() as u64;
                let mut hook = json!({ "id": id, "alert_status": "executable" });
                take(&mut hook, body);
                self.hooks.push(hook.clone());
                (201, shown(&hook))
            }
            ("PUT", Some(id)) => match self.hooks.iter_mut().find(|hook| hook["id"] == json!(id)) {
                Some(hook) => {
                    take(hook, body);
                    (200, shown(hook))
                }
                None => (404, json!({ "message": "404 Not found" })),
            },
            ("DELETE", Some(id)) => {
                let before = self.hooks.len();
                self.hooks.retain(|hook| hook["id"] != json!(id));
                if self.hooks.len() < before {
                    (204, Value::Null)
                } else {
                    (404, json!({ "message": "404 Not found" }))
                }
            }
            _ => (404, json!({ "message": "404 Not found" })),
        }
    }

    /// The items of `all` whose title holds the `search` in `target`, or
    /// all of them without one.
    fn searched(&self, all: &[Value], target: &str) -> Vec<Value> {
        let query = target.split_once('?').map_or("", |(_, query)| query);
        let search = url::form_urlencoded::parse(query.as_bytes())
            .find(|(name, _)| name == "search")
            .map(|(_, value)| value.to_lowercase());
        all.iter()
            .filter(|item| {
                search.as_ref().is_none_or(|search| {
                    item["title"]
                        .as_str()
                        .is_some_and(|title| title.to_lowercase().contains(search))
                })
            })
            .cloned()
            .collect()
    }

    /// What GraphQL answers: the open list or one MR, by the query.
    fn graphql(&self, body: &Value) -> Value {
        let query = body["query"].as_str().unwrap_or_default();
        if query.contains("mergeRequests(") {
            return json!({ "data": { "project": { "mergeRequests": { "nodes": self.open } } } });
        }
        let iid: u64 = body["variables"]["iid"]
            .as_str()
            .and_then(|iid| iid.parse().ok())
            .unwrap_or(0);
        json!({ "data": { "project": { "mergeRequest": self.mrs.get(&iid) } } })
    }
}

impl Gates {
    /// Whether `path` is one of a project's pipelines, jobs, deployments
    /// or protected environments.
    fn serves(path: &str) -> bool {
        let Some(rest) = path.strip_prefix("/api/v4/projects/") else {
            return false;
        };
        let rest = rest.split_once('/').map_or("", |(_, rest)| rest);
        ["jobs", "pipelines", "deployments", "protected_environments"]
            .iter()
            .any(|part| rest == *part || rest.starts_with(&format!("{part}/")))
    }

    /// What the API answers about a project's runs.
    fn answer(
        &mut self,
        method: &str,
        target: &str,
        scopes: &[&str],
        body: &Value,
    ) -> (u16, Value) {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let rest = path
            .strip_prefix("/api/v4/projects/")
            .and_then(|rest| rest.split_once('/'))
            .map_or("", |(_, rest)| rest);
        let parts: Vec<&str> = rest.split('/').collect();
        let manual = query.contains("manual");
        let not_found = || (404, json!({ "message": "404 Not found" }));
        let id = |at: usize| parts.get(at).and_then(|part| part.parse::<u64>().ok());
        if method == "POST" && !scopes.is_empty() && !scopes.contains(&"api") {
            return (
                403,
                json!({ "error": "insufficient_scope", "error_description": "The request requires higher privileges than provided by the access token." }),
            );
        }
        match (method, parts.as_slice()) {
            ("GET", ["protected_environments"]) => match &self.protected {
                Some(listed) => (200, Value::Array(listed.clone())),
                None => (403, json!({ "message": "403 Forbidden" })),
            },
            ("GET", ["jobs"]) => (
                200,
                Value::Array(
                    self.jobs
                        .iter()
                        .rev()
                        .filter(|job| !manual || job["status"] == "manual")
                        .cloned()
                        .collect(),
                ),
            ),
            ("GET", ["deployments"]) => (
                200,
                Value::Array(
                    self.deployments
                        .iter()
                        .rev()
                        .filter(|deployment| {
                            !query.contains("status=blocked") || deployment["status"] == "blocked"
                        })
                        .cloned()
                        .collect(),
                ),
            ),
            ("GET", ["deployments", _]) => match self.deployment(id(1)) {
                Some(found) => (200, found.clone()),
                None => not_found(),
            },
            ("GET", ["pipelines", _]) => match id(1).and_then(|id| self.pipelines.get(&id)) {
                Some(pipeline) => (200, pipeline.clone()),
                None => not_found(),
            },
            ("GET", ["pipelines", _, "jobs"]) => {
                let Some(pipeline) = id(1).filter(|id| self.pipelines.contains_key(id)) else {
                    return not_found();
                };
                (
                    200,
                    Value::Array(
                        self.jobs
                            .iter()
                            .rev()
                            .filter(|job| job["pipeline"]["id"].as_u64() == Some(pipeline))
                            .filter(|job| !manual || job["status"] == "manual")
                            .cloned()
                            .collect(),
                    ),
                )
            }
            ("POST", ["jobs", _, "play"]) => {
                let Some(job) = id(1).and_then(|id| {
                    self.jobs
                        .iter_mut()
                        .find(|job| job["id"].as_u64() == Some(id))
                }) else {
                    return not_found();
                };
                if job["status"] != "manual" {
                    return (400, json!({ "message": "400 Unplayable Job" }));
                }
                job["status"] = json!("pending");
                let played = job["id"].as_u64().unwrap_or(0);
                self.played.push(played);
                (200, job.clone())
            }
            ("POST", ["deployments", _, "approval"]) => {
                if let Some((status, message)) = self.refuse {
                    return (status, json!({ "message": message }));
                }
                let Some(found) = id(1) else {
                    return not_found();
                };
                self.approvals.push((found, body.clone()));
                let Some(deployment) = self.deployment_mut(found) else {
                    return not_found();
                };
                if deployment["approval_summary"].is_null() {
                    return not_found();
                }
                let approved = body["status"] == "approved";
                let rule = &mut deployment["approval_summary"]["rules"][0];
                let required = rule["required_approvals"].as_u64().unwrap_or(1);
                if let Some(approvals) = rule["deployment_approvals"].as_array_mut() {
                    approvals.push(json!({
                        "user": { "id": 7, "username": LOGIN },
                        "status": body["status"],
                        "comment": body["comment"],
                    }));
                }
                let given = rule["deployment_approvals"]
                    .as_array()
                    .map_or(0, |approvals| {
                        approvals
                            .iter()
                            .filter(|approval| approval["status"] == "approved")
                            .count() as u64
                    });
                if !approved {
                    deployment["status"] = json!("canceled");
                } else if given >= required {
                    deployment["status"] = json!("created");
                }
                (
                    201,
                    json!({ "user": { "username": LOGIN }, "status": body["status"], "comment": body["comment"] }),
                )
            }
            _ => not_found(),
        }
    }

    fn deployment(&self, id: Option<u64>) -> Option<&Value> {
        let id = id?;
        self.deployments
            .iter()
            .find(|deployment| deployment["id"].as_u64() == Some(id))
    }

    fn deployment_mut(&mut self, id: u64) -> Option<&mut Value> {
        self.deployments
            .iter_mut()
            .find(|deployment| deployment["id"].as_u64() == Some(id))
    }
}

/// An open MR as GraphQL gives it, in `fix` on `main`, at `sha`.
pub fn merge_request(number: u64, sha: &str) -> Value {
    json!({
        "iid": number.to_string(),
        "title": "Fix the build",
        "state": "opened",
        "draft": false,
        "webUrl": format!("https://gitlab.example.test/group/app/-/merge_requests/{number}"),
        "updatedAt": "2026-12-14T10:00:00Z",
        "mergedAt": null,
        "sourceBranch": "fix",
        "targetBranch": "main",
        "diffHeadSha": sha,
        "description": "Fixes it.",
        "author": { "username": "someone" },
        "sourceProject": { "fullPath": "group/app" },
        "detailedMergeStatus": "MERGEABLE",
        "approved": false,
        "approvedBy": { "nodes": [] },
        "reviewers": { "nodes": [] },
        "diffStatsSummary": { "additions": 3, "deletions": 1 },
        "headPipeline": { "status": "SUCCESS", "jobs": { "nodes": [
            { "name": "test", "status": "SUCCESS", "allowFailure": false, "webPath": "/group/app/-/jobs/1" }
        ] } },
    })
}
