// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Downloads. maxd fetches every file itself, hashes it as it comes and
//! writes it into the place through [`Exec`], so a container needs no curl
//! and a checksum is never left to the place to check.

use std::path::Path;
use std::sync::LazyLock;

use maxhq_fetch::{failure, pour, HostFile, Sink};
use ring::digest::{Context, SHA256};

use crate::recipe::{Exec, ExecError, ExecUser};

pub use maxhq_fetch::{hex, plain, short, Fetched, Kind, Progress};

/// The one HTTP client downloads use.
pub fn client() -> &'static reqwest::Client {
    static CLIENT: LazyLock<reqwest::Client> =
        LazyLock::new(|| builder().build().unwrap_or_default());
    &CLIENT
}

/// A client builder with the downloads' timeouts and user agent.
pub fn builder() -> reqwest::ClientBuilder {
    maxhq_fetch::builder(concat!("maxd/", env!("CARGO_PKG_VERSION")))
}

/// Reads a small text file, such as a checksum list or a release's JSON.
pub async fn text(url: &str) -> Result<String, String> {
    text_up_to(url, Kind::Tool.most()).await
}

/// Reads a text file of at most `most` bytes. A bigger one is refused
/// before it's all read.
pub async fn text_up_to(url: &str, most: u64) -> Result<String, String> {
    let couldnt = |err: &reqwest::Error| format!("couldn't read {}: {}", short(url), plain(err));
    let too_big = || format!("{} is bigger than its {most} bytes", short(url));
    let mut response = client()
        .get(url)
        .header("accept", "application/json, text/plain, */*")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|err| couldnt(&err))?;
    if response
        .content_length()
        .is_some_and(|length| length > most)
    {
        return Err(too_big());
    }
    let mut body = Vec::new();
    while let Some(bytes) = response.chunk().await.map_err(|err| couldnt(&err))? {
        if (body.len() + bytes.len()) as u64 > most {
            return Err(too_big());
        }
        body.extend_from_slice(&bytes);
    }
    String::from_utf8(body).map_err(|_| format!("{} isn't text", short(url)))
}

/// Downloads `url` to `path` in the place as `user`, telling `progress` as
/// it comes. It stops past `most` bytes. A file that's there is replaced.
pub async fn download<E: Exec + ?Sized>(
    exec: &E,
    url: &str,
    path: &str,
    user: ExecUser,
    most: Option<u64>,
    progress: Progress<'_>,
) -> Result<Fetched, ExecError> {
    let mut response = client()
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|err| Placed::<E>::fail(failure(url, &err)))?;
    let total = response.content_length();
    let mut hash = Context::new(&SHA256);
    let mut sink = Placed { exec, path, user };
    let most = most.unwrap_or(Kind::Tool.most());
    let size = pour(
        &mut response,
        url,
        &mut hash,
        0,
        total,
        most,
        &mut sink,
        progress,
    )
    .await?;
    Ok(Fetched {
        sha256: hex(hash.finish().as_ref()),
        size,
    })
}

/// Downloads `url` to `path` on this host, as [`download`] does in a
/// place. A Windows device has no sh to write through, so maxd writes the
/// file itself. A file that's there is replaced.
pub async fn download_here(
    url: &str,
    path: &Path,
    most: Option<u64>,
    progress: Progress<'_>,
) -> Result<Fetched, String> {
    let mut response = client()
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|err| failure(url, &err))?;
    let total = response.content_length();
    let mut hash = Context::new(&SHA256);
    let file = tokio::fs::File::create(path)
        .await
        .map_err(|err| format!("couldn't write {}: {err}", path.display()))?;
    let mut sink = HostFile(file);
    let most = most.unwrap_or(Kind::Tool.most());
    let got = pour(
        &mut response,
        url,
        &mut hash,
        0,
        total,
        most,
        &mut sink,
        progress,
    )
    .await;
    sink.0
        .sync_all()
        .await
        .map_err(|err| format!("couldn't write {}: {err}", path.display()))?;
    Ok(Fetched {
        sha256: hex(hash.finish().as_ref()),
        size: got?,
    })
}

/// A file in a place, written through [`Exec`].
struct Placed<'a, E: ?Sized> {
    exec: &'a E,
    path: &'a str,
    user: ExecUser,
}

impl<E: Exec + ?Sized> Sink for Placed<'_, E> {
    type Error = ExecError;

    fn fail(message: String) -> ExecError {
        ExecError::Transport(message)
    }

    async fn put(&mut self, bytes: &[u8], first: bool) -> Result<(), ExecError> {
        let script = if first {
            r#"cat > "$1""#
        } else {
            r#"cat >> "$1""#
        };
        let cmd = ["sh", "-c", script, "sh", self.path];
        let output = self.exec.run(&cmd, self.user, Some(bytes)).await?;
        if output.success() {
            Ok(())
        } else {
            Err(ExecError::failed(&cmd, &output))
        }
    }
}
