// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The calls to a GitLab's REST and GraphQL APIs and its OAuth endpoints,
//! on the store's [`http`] client. Each GitLab gets a client of its own,
//! which trusts the CA certificate you gave for it besides the system's
//! roots. Nothing here logs a token or a reply.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use maxhq_protocol::Secret;
use reqwest::header::{CONTENT_TYPE, RETRY_AFTER};
use reqwest::{Client, Method, RequestBuilder, Response};
use serde::Deserialize;
use serde_json::{json, Value};
use zeroize::Zeroizing;

use super::GitlabError;
use crate::secrets::http::{self, describe, form_post};

/// The headers with the rate limit: requests left, allowed, and when the
/// window starts over in seconds since 1970.
const RATE_REMAINING: &str = "ratelimit-remaining";
const RATE_LIMIT: &str = "ratelimit-limit";
const RATE_RESET: &str = "ratelimit-reset";

/// What a reply said of how fast to read.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Paced {
    /// Requests left in this window.
    pub remaining: Option<u32>,
    /// Requests allowed in a window.
    pub limit: Option<u32>,
    /// When the window starts over, in seconds since 1970.
    pub reset: Option<u64>,
}

/// What GitLab's OAuth endpoints answer. A refusal comes with an `error`.
#[derive(Default, Deserialize)]
pub struct OauthReply {
    /// The code a device flow polls with.
    pub device_code: Option<Secret>,
    /// The code you enter on GitLab.
    pub user_code: Option<String>,
    /// The page you enter it on.
    pub verification_uri: Option<String>,
    /// Seconds the code or the access token lasts.
    pub expires_in: Option<u64>,
    /// Seconds to wait between polls.
    pub interval: Option<u64>,
    /// Your token.
    pub access_token: Option<Secret>,
    /// What renews it.
    pub refresh_token: Option<Secret>,
    /// Why GitLab refused, such as `authorization_pending`.
    pub error: Option<String>,
    /// GitLab's words for it.
    pub error_description: Option<String>,
}

/// Who a token signs in as, from `GET /user`.
#[derive(Deserialize)]
pub struct User {
    /// GitLab's ID for you.
    pub id: u64,
    /// Your username.
    pub username: String,
}

/// The clients built so far, one for each CA certificate and for a GitLab
/// on this machine, so a GitLab's client is built once.
#[derive(Default)]
pub struct Clients {
    built: Mutex<HashMap<(bool, Option<String>), Client>>,
}

impl Clients {
    /// The client for a GitLab at `url` that trusts `ca` too. A GitLab on
    /// this machine, as in tests, is reached directly rather than through a
    /// proxy.
    pub fn get(&self, url: &str, ca: Option<&str>) -> Result<Client, GitlabError> {
        let local = url.starts_with("http://127.0.0.1")
            || url.starts_with("https://127.0.0.1")
            || url.starts_with("https://localhost");
        let key = (local, ca.map(str::to_owned));
        let mut built = self.built.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(client) = built.get(&key) {
            return Ok(client.clone());
        }
        let client = http::client_trusting(!local, ca.map(str::as_bytes))
            .map_err(GitlabError::Unreachable)?;
        built.insert(key, client.clone());
        Ok(client)
    }
}

/// One GitLab: where it is and the client that reaches it.
pub struct Api {
    http: Client,
    /// Where GitLab is, without a slash at the end.
    url: String,
}

impl Api {
    /// GitLab at `url`, through `http`.
    pub fn new(http: Client, url: &str) -> Self {
        Self {
            http,
            url: url.trim_end_matches('/').to_owned(),
        }
    }

    /// Posts `form` to the OAuth endpoint at `path`, such as
    /// `/oauth/token`. A refusal GitLab names in `error` comes back as a
    /// reply, whatever its status.
    pub async fn oauth(
        &self,
        path: &str,
        form: &[(&str, &str)],
    ) -> Result<OauthReply, GitlabError> {
        let body = Zeroizing::new(
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(form)
                .finish(),
        );
        let response = form_post(&self.http, &format!("{}{path}", self.url), &body)
            .send()
            .await
            .map_err(|err| GitlabError::Unreachable(describe(&err)))?;
        let status = response.status();
        let body = Zeroizing::new(
            response
                .bytes()
                .await
                .map_err(|err| GitlabError::Unreachable(describe(&err)))?
                .to_vec(),
        );
        match serde_json::from_slice::<OauthReply>(&body) {
            Ok(reply) if status.is_success() || reply.error.is_some() => Ok(reply),
            _ if status.is_success() => Err(GitlabError::BadReply),
            _ => Err(GitlabError::Refused {
                status: status.as_u16(),
                message: message(&body, status.canonical_reason()),
            }),
        }
    }

    /// `GET /user`: who `token` signs in as.
    pub async fn user(&self, token: &Secret) -> Result<User, GitlabError> {
        let (value, _) = self.get(token, "/user").await?;
        User::deserialize(&value).map_err(|_| GitlabError::BadReply)
    }

    /// `GET path` under the REST API as whoever `token` is, with what the
    /// reply said of the rate limit.
    pub async fn get(&self, token: &Secret, path: &str) -> Result<(Value, Paced), GitlabError> {
        let request = self.rest(Method::GET, path, token);
        let response = send(request).await?;
        let paced = paced(&response);
        Ok((read(response).await?, paced))
    }

    /// A GraphQL query as whoever `token` is. A reply with errors and no
    /// data is a refusal with GitLab's first error.
    pub async fn graphql(
        &self,
        token: &Secret,
        query: &str,
        variables: &Value,
    ) -> Result<(Value, Paced), GitlabError> {
        let body = json!({ "query": query, "variables": variables });
        let request = self
            .http
            .post(format!("{}/api/graphql", self.url))
            .bearer_auth(token.expose())
            .header(CONTENT_TYPE, "application/json")
            .body(body.to_string());
        let response = send(request).await?;
        let paced = paced(&response);
        let reply = read(response).await?;
        Ok((graphql_data(reply)?, paced))
    }

    /// `method path` under the REST API with a JSON `body`, none when it's
    /// null, as whoever `token` is. An empty reply reads as null.
    pub async fn send(
        &self,
        method: Method,
        path: &str,
        token: &Secret,
        body: &Value,
    ) -> Result<Value, GitlabError> {
        let mut request = self.rest(method, path, token);
        if !body.is_null() {
            request = request
                .header(CONTENT_TYPE, "application/json")
                .body(body.to_string());
        }
        read(send(request).await?).await
    }

    /// A request to `path` under the REST API, carrying `token` in a header
    /// reqwest marks sensitive.
    fn rest(&self, method: Method, path: &str, token: &Secret) -> RequestBuilder {
        self.http
            .request(method, format!("{}/api/v4{path}", self.url))
            .bearer_auth(token.expose())
    }
}

/// Sends `request`. A 429 says how long GitLab asked to wait.
async fn send(request: RequestBuilder) -> Result<Response, GitlabError> {
    let response = request
        .send()
        .await
        .map_err(|err| GitlabError::Unreachable(describe(&err)))?;
    if response.status().as_u16() == 429 {
        let wait = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse().ok())
            .unwrap_or(60);
        return Err(GitlabError::RateLimited(wait));
    }
    Ok(response)
}

/// What a reply's headers say of the rate limit.
fn paced(response: &Response) -> Paced {
    let number = |name: &str| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok())
    };
    Paced {
        remaining: number(RATE_REMAINING).and_then(|left| u32::try_from(left).ok()),
        limit: number(RATE_LIMIT).and_then(|limit| u32::try_from(limit).ok()),
        reset: number(RATE_RESET),
    }
}

/// Reads a JSON reply, an empty one as null. Any status but 2xx comes back
/// as [`GitlabError::Refused`] with GitLab's message.
async fn read(response: Response) -> Result<Value, GitlabError> {
    let status = response.status();
    let body = response
        .bytes()
        .await
        .map_err(|err| GitlabError::Unreachable(describe(&err)))?;
    if !status.is_success() {
        return Err(GitlabError::Refused {
            status: status.as_u16(),
            message: message(&body, status.canonical_reason()),
        });
    }
    let body: &[u8] = if body.is_empty() { b"null" } else { &body };
    serde_json::from_slice(body).map_err(|_| GitlabError::BadReply)
}

/// The data of a GraphQL reply, or GitLab's first error when it has none.
pub fn graphql_data(reply: Value) -> Result<Value, GitlabError> {
    let first_error = reply["errors"][0]["message"].as_str().map(short);
    match reply.get("data") {
        Some(data) if !data.is_null() => Ok(data.clone()),
        _ => Err(match first_error {
            Some(message) => GitlabError::Refused {
                status: 200,
                message,
            },
            None => GitlabError::BadReply,
        }),
    }
}

/// GitLab's own words for a refusal, from its JSON body, kept short. It
/// says them in `message`, `error_description` or `error`, and `message`
/// may be a list or an object of them.
pub fn message(body: &[u8], reason: Option<&str>) -> String {
    let said = serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|value| {
            let text = |field: &Value| -> Option<String> {
                match field {
                    Value::String(text) => Some(text.clone()),
                    Value::Array(items) => items
                        .iter()
                        .find_map(|item| item.as_str().map(str::to_owned)),
                    Value::Object(fields) => fields.iter().find_map(|(name, said)| match said {
                        Value::Array(items) => items
                            .first()
                            .and_then(Value::as_str)
                            .map(|first| format!("{name} {first}")),
                        Value::String(text) => Some(format!("{name} {text}")),
                        _ => None,
                    }),
                    _ => None,
                }
            };
            text(&value["message"])
                .or_else(|| text(&value["error_description"]))
                .or_else(|| text(&value["error"]))
        });
    short(&said.unwrap_or_else(|| reason.unwrap_or("no reason given").to_owned()))
}

/// The first line of `text`, kept short.
fn short(text: &str) -> String {
    let line = text.lines().next().unwrap_or_default();
    line.chars().take(300).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_gitlabs_message_short_wherever_it_says_it() {
        assert_eq!(
            message(br#"{"message":"404 Project Not Found"}"#, None),
            "404 Project Not Found"
        );
        assert_eq!(
            message(br#"{"message":{"sha":["does not match"]}}"#, None),
            "sha does not match"
        );
        assert_eq!(message(br#"{"message":["one","two"]}"#, None), "one");
        assert_eq!(
            message(
                br#"{"error":"invalid_token","error_description":"Token expired"}"#,
                None
            ),
            "Token expired"
        );
        assert_eq!(message(b"<html>", Some("Bad Gateway")), "Bad Gateway");
    }

    #[test]
    fn a_graphql_reply_gives_its_data_or_its_first_error() {
        let data = graphql_data(json!({"data": {"project": null}})).unwrap();
        assert_eq!(data, json!({"project": null}));
        let refused = graphql_data(json!({"errors": [{"message": "Field 'x' doesn't exist"}]}));
        assert_eq!(
            refused.unwrap_err(),
            GitlabError::Refused {
                status: 200,
                message: "Field 'x' doesn't exist".to_owned()
            }
        );
    }
}
