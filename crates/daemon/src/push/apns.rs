// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Sends a push to APNs over HTTP/2, signed with the device's provider
//! token. A request's URL holds the phone's token, so no error text here
//! names it.

use std::borrow::Cow;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use maxhq_protocol::phones::{PushEnvironment, PushToken};
use maxhq_protocol::time::Timestamp;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use reqwest::{Client, StatusCode};
use serde::Deserialize;

use super::Sent;
use crate::secrets::http::{describe, http2_client};
use crate::secrets::ApnsKey;

/// APNs for TestFlight and App Store builds.
const PRODUCTION: &str = "https://api.push.apple.com";
/// APNs for development builds.
const SANDBOX: &str = "https://api.sandbox.push.apple.com";

/// One push: what the phone gets, and its collapse ID.
pub struct Request<'a> {
    pub payload: &'a str,
    pub collapse: &'a str,
}

/// The client.
pub struct Apns {
    http: Client,
    /// The host every push goes to, for the tests' fake. Otherwise each
    /// token's environment picks Apple's host.
    host: Option<String>,
}

/// APNs's error body.
#[derive(Deserialize)]
struct Reason {
    reason: String,
}

/// The most bytes APNs takes in a collapse ID. It refuses the whole push
/// over a longer one.
const COLLAPSE_MAX: usize = 64;

/// `id` as APNs takes it. The phone reads what some start with, such as
/// `done:`, so a long one keeps its start, and a hash of all of it stands
/// for the rest, which keeps two long ones apart.
fn collapse_id(id: &str) -> Cow<'_, str> {
    if id.len() <= COLLAPSE_MAX {
        return Cow::Borrowed(id);
    }
    let hash = ring::digest::digest(&ring::digest::SHA256, id.as_bytes());
    let hash = URL_SAFE_NO_PAD.encode(&hash.as_ref()[..16]);
    let start = super::clip(id, COLLAPSE_MAX - hash.len());
    Cow::Owned(start + &hash)
}

impl Apns {
    /// A client for Apple's hosts.
    pub fn new() -> Result<Self, String> {
        Ok(Self {
            http: http2_client(true)?,
            host: None,
        })
    }

    /// A client for the fake at `host`.
    #[cfg(test)]
    pub fn at(host: String) -> Self {
        Self {
            http: http2_client(false).unwrap(),
            host: Some(host),
        }
    }

    /// Sends `request` to the phone `to` names, with a provider token from
    /// `key` for `now`.
    pub async fn send(
        &self,
        key: &ApnsKey,
        now: Timestamp,
        to: &PushToken,
        request: Request<'_>,
    ) -> Sent {
        let jwt = match key.token(now) {
            Ok(jwt) => jwt,
            Err(reason) => return Sent::Failed(reason.to_owned()),
        };
        let host = self.host.as_deref().unwrap_or(match to.environment {
            PushEnvironment::Production => PRODUCTION,
            PushEnvironment::Sandbox => SANDBOX,
        });
        let url = format!("{host}/3/device/{}", to.token.expose());
        let sent = self
            .http
            .post(url)
            .header(AUTHORIZATION, format!("bearer {}", jwt.expose()))
            .header(CONTENT_TYPE, "application/json")
            .header("apns-topic", &to.topic)
            .header("apns-push-type", "alert")
            .header("apns-priority", "10")
            .header("apns-collapse-id", &*collapse_id(request.collapse))
            .body(request.payload.to_owned())
            .send()
            .await;
        let response = match sent {
            Ok(response) => response,
            Err(err) => return Sent::Failed(describe(&err.without_url())),
        };
        let status = response.status();
        if status.is_success() {
            return Sent::Done;
        }
        let body = response.bytes().await.unwrap_or_default();
        let reason = serde_json::from_slice::<Reason>(&body)
            .map_or_else(|_| status.to_string(), |r| r.reason);
        match (status, reason.as_str()) {
            (StatusCode::GONE, _) | (_, "Unregistered") => Sent::Gone,
            (StatusCode::FORBIDDEN, "ExpiredProviderToken") => Sent::Expired,
            _ => Sent::Failed(format!("APNs said {reason}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_collapse_id_apns_would_refuse_gets_a_short_one_of_its_own() {
        let device = "0199a7c2-0000-7000-8000-000000000001";
        let prompt = format!("needs-input:{device}");
        assert_eq!(collapse_id(&prompt), prompt, "one that fits stays");

        let restart = |boot: &str| format!("restart:{device}:{boot}");
        let long = restart("0199a7c2-0000-7000-8000-000000000002");
        let short = collapse_id(&long);
        assert_eq!(short.len(), COLLAPSE_MAX);
        assert!(short.starts_with("restart:"));
        assert_eq!(short, collapse_id(&long), "the same each time");
        let next = restart("0199a7c2-0000-7000-8000-000000000003");
        assert_ne!(short, collapse_id(&next), "another restart is its own");

        let cut_inside = format!("{}\u{e9}{}", "x".repeat(41), "y".repeat(40));
        assert!(collapse_id(&cut_inside).len() <= COLLAPSE_MAX);
    }
}
