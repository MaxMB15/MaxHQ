// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which addresses `maxd` clones a repository from when nobody here has seen
//! it yet. The address may come from a stranger, so it's read strictly: what
//! isn't plainly a server and a path on it never reaches git.
//!
//! What each rule stops:
//!
//! - https and ssh alone: `ext::sh -c …` runs a command, `evil::x` runs
//!   `git-remote-evil` from the PATH, and `file:` or a path reads this disk.
//!   http and git aren't encrypted, so anyone on the way can change the code.
//! - Nothing starts with a dash, neither the address nor a user, a host or a
//!   path over ssh. Git or ssh would read it as an option, and
//!   `-oProxyCommand=…` runs a command.
//! - No password, no login over https and no query, since each can hold a
//!   secret, which git would keep in the checkout's config.
//! - Plain characters alone. A lookalike letter, a line break or one written
//!   as `%0a` would show you another address than git reads.
//!
//! The app reads what you type into such an address, in
//! packages/shared/src/clone/address.ts. Both sides test the ones in
//! crates/daemon/fixtures/clone-addresses.json, so they can't drift.

/// The most bytes an address may have.
const MOST: usize = 2048;

const KINDS: &str = "MaxHQ clones from https and ssh addresses only, such as \
                     https://github.com/owner/name.git or git@github.com:owner/name.git.";
const ODD: &str = "That isn't an address git can clone from.";
const SECRET: &str = "The address has a sign-in or a query in it, which git would keep in the \
                      checkout. Leave it out, and sign in on the device instead.";

/// Refuses an address that isn't plainly a repository on a server. The
/// reason never repeats the address, which may hold a secret.
pub fn check(url: &str) -> Result<(), &'static str> {
    if url.is_empty() || url.len() > MOST || url.starts_with('-') {
        return Err(ODD);
    }
    if let Some(rest) = url.strip_prefix("https://") {
        let (server, path) = rest.split_once('/').ok_or(ODD)?;
        if server.contains('@') || rest.contains(['?', '#']) {
            return Err(SECRET);
        }
        return on_server(server, path);
    }
    if let Some(rest) = url.strip_prefix("ssh://") {
        let (server, path) = rest.split_once('/').ok_or(ODD)?;
        return on_server(as_user(server)?, path);
    }
    // The short way for ssh, `user@host:path`. One with `::` names a program.
    let (server, path) = url.split_once(':').ok_or(KINDS)?;
    if server.contains('/') || !server.contains('@') || path.starts_with([':', '-']) {
        return Err(KINDS);
    }
    if !host(as_user(server)?) {
        return Err(ODD);
    }
    a_path(path)
}

/// `server` without the user before its `@`, which has to be a plain name.
fn as_user(server: &str) -> Result<&str, &'static str> {
    let Some((user, server)) = server.rsplit_once('@') else {
        return Ok(server);
    };
    if user.contains(':') {
        return Err(SECRET);
    }
    let mut chars = user.bytes();
    let starts = chars
        .next()
        .is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_');
    if starts && chars.all(|b| b.is_ascii_alphanumeric() || b"_-.+".contains(&b)) {
        Ok(server)
    } else {
        Err(ODD)
    }
}

fn on_server(server: &str, path: &str) -> Result<(), &'static str> {
    let (name, port) = server
        .split_once(':')
        .map_or((server, None), |(name, port)| (name, Some(port)));
    let digits = |port: &str| port.bytes().all(|b| b.is_ascii_digit());
    let fine = port.is_none_or(|port| digits(port) && port.parse::<u16>().is_ok_and(|at| at > 0));
    if !fine || !host(name) {
        return Err(ODD);
    }
    a_path(path)
}

fn host(name: &str) -> bool {
    let mut chars = name.bytes();
    name.len() <= 255
        && chars.next().is_some_and(|b| b.is_ascii_alphanumeric())
        && chars.all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
}

/// Refuses a path on a server that isn't a plain one, also once git reads
/// its `%2e` as a dot.
fn a_path(path: &str) -> Result<(), &'static str> {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"-._~/%+@,=:".contains(&b);
    if !path.bytes().all(plain) {
        return Err(ODD);
    }
    let read = decoded(path).ok_or(ODD)?;
    let names: Vec<&[u8]> = read
        .split(|&b| b == b'/')
        .filter(|name| !name.is_empty())
        .collect();
    let climbs = names.iter().any(|name| matches!(*name, b"." | b".."));
    if names.is_empty() || climbs || read.iter().any(u8::is_ascii_control) {
        return Err(ODD);
    }
    Ok(())
}

/// `path` with each `%2f` read as its byte, or none when one isn't whole.
fn decoded(path: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(path.len());
    let mut bytes = path.bytes();
    while let Some(byte) = bytes.next() {
        if byte != b'%' {
            out.push(byte);
            continue;
        }
        let mut digit = || char::from(bytes.next()?).to_digit(16);
        let (high, low) = (digit()?, digit()?);
        out.push(u8::try_from(high * 16 + low).ok()?);
    }
    Some(out)
}

/// Whether a folder called `name` would be git's own for the folder it's in.
/// A repository cloned into one brings its own config there, which names
/// programs that the next git around it runs. Some disks ignore case, and
/// Windows drops a dot or a space at the end, takes `git~1` for `.git` and
/// reads what follows a colon as a part of the file.
pub fn is_gits_own(name: &str) -> bool {
    let name = name.split(':').next().unwrap_or(name);
    let name = name.trim_end_matches(['.', ' ']).to_ascii_lowercase();
    name == ".git" || name == "git~1"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Addresses {
        read: Vec<Read>,
        refused: Vec<String>,
    }

    #[derive(serde::Deserialize)]
    struct Read {
        url: String,
    }

    fn addresses() -> Addresses {
        serde_json::from_str(include_str!("../../daemon/fixtures/clone-addresses.json")).unwrap()
    }

    #[test]
    fn takes_every_address_the_form_sends() {
        for Read { url } in addresses().read {
            assert_eq!(check(&url), Ok(()), "{url}");
        }
    }

    #[test]
    fn refuses_what_the_form_refuses() {
        for url in addresses().refused {
            assert!(check(&url).is_err(), "{url}");
        }
    }

    #[test]
    fn an_address_that_runs_a_program_or_reads_this_disk_is_refused() {
        for url in [
            "ext::sh -c touch% /tmp/ran",
            "ext::sh",
            "evil::https://github.com/owner/name",
            "git@host::path",
            "fd::17",
            "file:///etc",
            "file://host/etc",
            "/etc",
            "../secret",
            "./x:y",
            "C:\\code\\app",
            "C:/code/app",
        ] {
            assert!(check(url).is_err(), "{url}");
        }
    }

    #[test]
    fn nothing_reads_as_an_option() {
        for url in [
            "--upload-pack=touch /tmp/ran",
            "-u",
            "ssh://-oProxyCommand=touch/x",
            "ssh://-oProxyCommand=touch@host/x",
            "ssh://git@-oProxyCommand=touch/x",
            "ssh://%2doProxyCommand=touch/x",
            "-oProxyCommand=touch@host:x",
            "git@-oProxyCommand=touch:x",
            "git@host:-oProxyCommand=touch",
            "https://-host/x",
        ] {
            assert!(check(url).is_err(), "{url}");
        }
    }

    #[test]
    fn a_secret_is_refused_and_never_repeated() {
        for url in [
            "https://hunter2@github.com/owner/name.git",
            "https://user:hunter2@github.com/owner/name.git",
            "https://github.com/owner/name.git?token=hunter2",
            "https://github.com/owner/name.git#hunter2",
            "ssh://git:hunter2@github.com/owner/name.git",
            "git:hunter2@github.com:owner/name.git",
        ] {
            let refused = check(url).unwrap_err();
            assert!(!refused.contains("hunter2"), "{url}");
        }
    }

    #[test]
    fn what_isnt_plain_never_reaches_git() {
        for url in [
            "",
            "https://",
            "https://github.com",
            "https://github.com/",
            "https://github.com//",
            "https:///owner/name",
            "https://g\u{456}thub.com/owner/name",
            "https://github.com/owner/na\u{202e}me",
            "https://github.com/owner/name\nx",
            "https://github.com/owner/name%0ax",
            "https://github.com/owner/%00",
            "https://github.com/owner/%zz",
            "https://github.com/owner/name%2",
            "https://github.com/owner/../name",
            "https://github.com/owner/%2e%2E/name",
            "https://github.com/owner/name;touch",
            "https://github.com/owner/$(touch)",
            "https://github.com:0/owner/name",
            "https://github.com:65536/owner/name",
            "https://github.com:+22/owner/name",
            "https://[::1]/owner/name",
            "http://github.com/owner/name",
            "git://github.com/owner/name",
        ] {
            assert!(check(url).is_err(), "{url:?}");
        }
        let long = format!("https://github.com/owner/{}", "a".repeat(MOST));
        assert!(check(&long).is_err());
    }

    #[test]
    fn gits_own_folder_is_told_however_a_disk_spells_it() {
        for name in [
            ".git",
            ".GIT",
            ".git.",
            ".git ",
            "GIT~1",
            ".git::$INDEX_ALLOCATION",
        ] {
            assert!(is_gits_own(name), "{name}");
        }
        for name in [".github", ".gitlab", "git", "name.git", ".git-hooks"] {
            assert!(!is_gits_own(name), "{name}");
        }
    }
}
