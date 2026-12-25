// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What git's words mean when it can't get to a repository, or can't write
//! it, so the app can say what to do about it. Git runs with `LC_ALL=C`, so
//! the words are always these.

use maxhq_protocol::model::CloneProblem;

/// What git, curl and ssh say when the server never answered.
const OUT: &[&str] = &[
    "could not resolve host",
    "couldn't resolve host",
    "name or service not known",
    "nodename nor servname provided",
    "temporary failure in name resolution",
    "connection refused",
    "connection timed out",
    "operation timed out",
    "no route to host",
    "network is unreachable",
    "failed to connect",
    "couldn't connect to server",
    "could not connect to server",
];

/// What they say when the connection broke while the repository came.
const LOST: &[&str] = &[
    "connection reset",
    "connection was reset",
    "early eof",
    "unexpected disconnect",
    "the remote end hung up unexpectedly",
];

const SPACE: &[&str] = &[
    "no space left on device",
    "disk quota exceeded",
    "not enough space on the disk",
];

const HOST_KEY: &[&str] = &[
    "host key verification failed",
    "remote host identification has changed",
];

const NOT_FOUND: &[&str] = &["repository not found", "' not found", "http 404"];

const SIGN_IN: &[&str] = &[
    "could not read username",
    "could not read password",
    "authentication failed",
    "permission denied (",
    "access denied",
    "invalid username or",
    "could not be found or you don't have permission",
    "returned error: 401",
    "returned error: 403",
];

/// Whether `said`, in lower case, holds one of `words`.
fn says(said: &str, words: &[&str]) -> bool {
    words.iter().any(|words| said.contains(words))
}

/// Whether what git said means that the server never answered.
pub fn out_of_reach(said: &str) -> bool {
    says(&said.to_lowercase(), OUT)
}

/// What a line git printed says went wrong, or none for one that says
/// nothing known. Lines that start with `remote:` are the server's own words,
/// which only count for whether it lets this device in.
pub fn problem(line: &str) -> Option<CloneProblem> {
    let said = line.trim().to_lowercase();
    let theirs = said.starts_with("remote:");
    if !theirs && says(&said, SPACE) {
        Some(CloneProblem::Space)
    } else if !theirs && says(&said, HOST_KEY) {
        Some(CloneProblem::HostKey)
    } else if !theirs && (says(&said, OUT) || says(&said, LOST)) {
        Some(CloneProblem::Network)
    } else if says(&said, SIGN_IN) {
        Some(CloneProblem::SignIn)
    } else if says(&said, NOT_FOUND) {
        Some(CloneProblem::NotFound)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gits_words_say_what_to_do_about_them() {
        use CloneProblem::*;

        for (said, want) in [
            (
                "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
                SignIn,
            ),
            (
                "remote: HTTP Basic: Access denied. If a password was provided",
                SignIn,
            ),
            (
                "fatal: Authentication failed for 'https://gitlab.com/group/app.git/'",
                SignIn,
            ),
            ("git@github.com: Permission denied (publickey).", SignIn),
            (
                "remote: The project you were looking for could not be found or you don't have \
                 permission to view it.",
                SignIn,
            ),
            ("remote: Repository not found.", NotFound),
            ("ERROR: Repository not found.", NotFound),
            (
                "fatal: repository 'https://git.example.com/owner/name/' not found",
                NotFound,
            ),
            (
                "fatal: unable to access 'https://nope.example.com/x/': Could not resolve host: \
                 nope.example.com",
                Network,
            ),
            (
                "ssh: connect to host git.example.com port 22: Operation timed out",
                Network,
            ),
            (
                "fetch-pack: unexpected disconnect while reading sideband packet",
                Network,
            ),
            ("fatal: early EOF", Network),
            ("fatal: write error: No space left on device", Space),
            ("Host key verification failed.", HostKey),
        ] {
            assert_eq!(problem(said), Some(want), "{said}");
        }
    }

    #[test]
    fn a_server_cant_say_the_disk_is_full() {
        for said in [
            "remote: No space left on device",
            "remote: Host key verification failed.",
            "fatal: Could not read from remote repository.",
            "warning: You appear to have cloned an empty repository.",
        ] {
            assert_eq!(problem(said), None, "{said}");
        }
    }
}
