// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The signature of the fleet the Windows and Linux apps carry. Their
//! installers are built before the release signs anything, so that one
//! approval starts every release job that holds a key, and they carry
//! `maxd-release.json` without its `.sig`. The release uploads both beside
//! the installers. The app fetches them from the release of its own
//! version when it looks for updates by itself and before Update
//! everything, and keeps the signature while it runs when the release's
//! manifest is the one it carries. Each device checks the signature before
//! it runs a `maxd`, so the app only carries it. The Mac app carries its
//! signature and fetches nothing here. What any app fetches for a Mac it
//! carries no `maxd` for is [`crate::mac_maxd`]'s.

use std::time::Duration;

use maxhq_app::fleet::{self, BinaryDirs};
use tauri::AppHandle;

use crate::updater;

/// How long fetching each of the two small files may take. Update
/// everything waits for it before it starts.
pub const FETCH_TIMEOUT: Duration = Duration::from_secs(10);

/// Fetches the signature of the manifest this app carries without one.
/// Does nothing when there's none to fetch, or when the updater doesn't
/// look on GitHub, as in a build from source.
pub async fn fetch(app: &AppHandle) {
    let Some(carried) = BinaryDirs::for_app().unsigned_manifest() else {
        return;
    };
    let version = app.package_info().version.to_string();
    let Some(files) = updater::release_files(app, &version) else {
        return;
    };
    match fetch_from(&files, &carried).await {
        Ok(true) => tracing::info!(%version, "fetched the fleet's signature from the release"),
        Ok(false) => {
            tracing::info!(%version, "the release's fleet isn't the one this app carries");
        }
        Err(error) => tracing::warn!(%error, "couldn't fetch the fleet's signature"),
    }
}

/// Fetches the manifest and its signature from `files`, the release's
/// download folder, and keeps the signature when the manifest is `carried`.
/// Says whether it kept it.
async fn fetch_from(files: &str, carried: &str) -> Result<bool, reqwest::Error> {
    let client = client(FETCH_TIMEOUT)?;
    let published = text(&client, files, fleet::RELEASE_MANIFEST).await?;
    let signature = text(&client, files, fleet::RELEASE_SIGNATURE).await?;
    Ok(fleet::keep_fetched_signature(
        carried, &published, signature,
    ))
}

/// What fetches a release's files, each within `timeout`.
pub fn client(timeout: Duration) -> Result<reqwest::Client, reqwest::Error> {
    // reqwest leaves the TLS provider to the program, and the app's other
    // connections use ring too.
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder().timeout(timeout).build()
}

/// The file `name` in `files`, a release's download folder.
async fn file(
    client: &reqwest::Client,
    files: &str,
    name: &str,
) -> Result<reqwest::Response, reqwest::Error> {
    let request = client.get(format!("{files}/{name}"));
    request.send().await?.error_for_status()
}

/// [`file`] as text.
pub async fn text(
    client: &reqwest::Client,
    files: &str,
    name: &str,
) -> Result<String, reqwest::Error> {
    file(client, files, name).await?.text().await
}

/// [`file`] as bytes.
pub async fn bytes(
    client: &reqwest::Client,
    files: &str,
    name: &str,
) -> Result<Vec<u8>, reqwest::Error> {
    Ok(file(client, files, name).await?.bytes().await?.to_vec())
}

#[cfg(test)]
pub(crate) mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use super::*;

    /// Serves `files` from a release's download folder over plain HTTP, one
    /// request a connection, and answers 404 for anything else. Returns the
    /// folder's address.
    pub(crate) fn serve(files: &'static [(&'static str, &'static str)]) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut request = [0; 4096];
                let read = stream.read(&mut request).unwrap_or(0);
                let request = String::from_utf8_lossy(&request[..read]);
                let path = request.split_whitespace().nth(1).unwrap_or("");
                let body = files
                    .iter()
                    .find(|(name, _)| path == format!("/download/v1.2.3/{name}"))
                    .map(|(_, body)| *body);
                let answer = match body {
                    Some(body) => format!(
                        "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    ),
                    None => {
                        "HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                            .to_owned()
                    }
                };
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        format!("http://{address}/download/v1.2.3")
    }

    #[tokio::test]
    async fn the_signature_is_kept_only_for_the_manifest_the_app_carries() {
        // Text no other test carries, since what's kept lasts the process.
        let files = serve(&[
            (fleet::RELEASE_MANIFEST, "the release's own manifest"),
            (fleet::RELEASE_SIGNATURE, "its signature"),
        ]);
        assert!(fetch_from(&files, "the release's own manifest")
            .await
            .unwrap());
        // A build from source carries another manifest.
        assert!(!fetch_from(&files, "a manifest built here").await.unwrap());

        // A release from before the signature moved out of the installers.
        let older = serve(&[]);
        assert!(fetch_from(&older, "an older manifest").await.is_err());
    }
}
