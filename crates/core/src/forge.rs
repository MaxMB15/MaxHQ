// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where a repository lives: the forge that hosts it, the host and the
//! repository's path there. Every remote URL, `owner/name` and PR link
//! MaxHQ reads goes through [`RepoRef::parse`] and [`pull_link`], so a
//! second forge adds its host and its rules here, not another parser.
//!
//! GitHub is the only forge read yet, so a remote on any other host has no
//! forge and its PR features stay hidden, as before.

use std::fmt;

/// A service that hosts repositories and their pull requests.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Forge {
    /// github.com.
    Github,
}

impl Forge {
    /// The forge at `host`, whatever its case, or none for a host MaxHQ
    /// doesn't read.
    pub fn at(host: &str) -> Option<Self> {
        host.eq_ignore_ascii_case("github.com")
            .then_some(Self::Github)
    }

    /// The host its repositories are at, which a bare path names.
    pub fn host(self) -> &'static str {
        match self {
            Self::Github => "github.com",
        }
    }

    /// The path segment before a PR's number in its page's URL.
    fn pull_segment(self) -> &'static str {
        match self {
            Self::Github => "pull",
        }
    }

    /// Whether `path` names a repository on this forge. On GitHub that's
    /// an account and a name, each spelled the way GitHub allows.
    fn holds(self, path: &str) -> bool {
        match self {
            Self::Github => {
                let Some((owner, name)) = path.split_once('/') else {
                    return false;
                };
                let owner_ok = (1..=39).contains(&owner.len())
                    && owner
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-');
                let name_ok = (1..=100).contains(&name.len())
                    && name != "."
                    && name != ".."
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
                owner_ok && name_ok
            }
        }
    }
}

/// A repository on a forge: the forge, the host it's at and its path
/// there. Two references are the same repository whatever their case, as on
/// GitHub.
#[derive(Clone, Debug)]
pub struct RepoRef {
    forge: Forge,
    /// In lower case.
    host: String,
    path: String,
}

impl RepoRef {
    /// Reads a clone URL or GitHub's `owner/name`:
    /// `https://github.com/owner/name.git`, `git@github.com:owner/name`,
    /// `ssh://git@github.com/owner/name` or `github.com/owner/name`. None
    /// for anything else, such as a host MaxHQ doesn't read, plain http, a
    /// URL carrying a login, or a path the forge wouldn't name a
    /// repository.
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let (forge, host, path) = match remote(text)? {
            (Some(host), path) => (Forge::at(host)?, host, path),
            // A bare `owner/name` is GitHub's, as its tools spell one.
            (None, path) => (Forge::Github, Forge::Github.host(), path),
        };
        let path = path.trim_end_matches('/');
        let path = path.strip_suffix(".git").unwrap_or(path);
        forge.holds(path).then(|| Self {
            forge,
            host: host.to_ascii_lowercase(),
            path: path.to_owned(),
        })
    }

    /// The forge it's on.
    pub fn forge(&self) -> Forge {
        self.forge
    }

    /// The host it's at, in lower case.
    pub fn host(&self) -> &str {
        &self.host
    }

    /// Its path on the host, as it was spelled: `owner/name` on GitHub.
    pub fn path(&self) -> &str {
        &self.path
    }

    /// The account or group it's under: the path before its name.
    pub fn owner(&self) -> &str {
        self.path.rsplit_once('/').map_or("", |(owner, _)| owner)
    }

    /// Its name: the last part of its path.
    pub fn name(&self) -> &str {
        self.path
            .rsplit_once('/')
            .map_or(&self.path, |(_, name)| name)
    }

    /// The name it's kept and looked up by, the same for any case: its
    /// path in lower case, which is what a PR's key holds.
    pub fn key(&self) -> String {
        self.path.to_ascii_lowercase()
    }

    /// The URL it's cloned from over https.
    pub fn clone_url(&self) -> String {
        format!("https://{}/{}.git", self.host(), self.path)
    }
}

impl PartialEq for RepoRef {
    fn eq(&self, other: &Self) -> bool {
        self.forge == other.forge
            && self.host == other.host
            && self.path.eq_ignore_ascii_case(&other.path)
    }
}

impl Eq for RepoRef {}

impl fmt::Display for RepoRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.path)
    }
}

/// A remote's host, none for a bare path, and the path after it. Only the
/// forms a clone URL takes for a forge count: https, ssh as `git`, the
/// scp-like `git@host:path`, and `host/path` without a scheme.
fn remote(text: &str) -> Option<(Option<&str>, &str)> {
    if let Some((scheme, rest)) = text.split_once("://") {
        let (authority, path) = rest.split_once('/')?;
        let host = match authority.split_once('@') {
            None => authority,
            // Only ssh's `git` user. A login in an https URL is someone's
            // credential, not a repository's name.
            Some(("git", host)) if scheme.eq_ignore_ascii_case("ssh") => host,
            Some(_) => return None,
        };
        let secure = scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("ssh");
        return secure.then_some((Some(without_port(host)?), path));
    }
    if let Some((host, path)) = text
        .strip_prefix("git@")
        .and_then(|rest| rest.split_once(':'))
    {
        return Some((Some(host), path));
    }
    if text.contains(':') {
        return None;
    }
    // `github.com/owner/name`: a known host before the first slash.
    match text.split_once('/') {
        Some((host, path)) if Forge::at(host).is_some() => Some((Some(host), path)),
        _ => Some((None, text)),
    }
}

/// A host without the port after it, none when what follows the colon
/// isn't one.
fn without_port(host: &str) -> Option<&str> {
    match host.split_once(':') {
        Some((host, port)) => {
            (!port.is_empty() && port.bytes().all(|b| b.is_ascii_digit())).then_some(host)
        }
        None => Some(host),
    }
}

/// The repository and number of a PR's page, such as
/// `https://github.com/owner/name/pull/12`, which `gh pr create` prints. It
/// may go on to the PR's files or checks. None for any other link.
pub fn pull_link(url: &str) -> Option<(RepoRef, u64)> {
    if url.contains(char::is_whitespace) {
        return None;
    }
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let (host, path) = rest.split_once('/')?;
    let forge = Forge::at(host)?;
    let mut parts = path.splitn(4, '/');
    let (owner, name, segment, number) =
        (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    let end = number
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(number.len());
    let (digits, after) = number.split_at(end);
    let tail_ok = after.is_empty() || after.starts_with(['/', '?', '#']);
    let number: u64 = digits.parse().ok().filter(|number| *number > 0)?;
    let repo = RepoRef {
        forge,
        host: host.to_ascii_lowercase(),
        path: format!("{owner}/{name}"),
    };
    (segment == forge.pull_segment() && tail_ok && forge.holds(&repo.path))
        .then_some((repo, number))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(text: &str) -> Option<String> {
        RepoRef::parse(text).map(|repo| repo.to_string())
    }

    #[test]
    fn reads_every_github_remote_form() {
        for text in [
            "https://github.com/Example-User/MaxHQ.git",
            "https://github.com/Example-User/MaxHQ",
            "https://github.com/Example-User/MaxHQ/",
            "https://GitHub.com/Example-User/MaxHQ",
            "git@github.com:Example-User/MaxHQ.git",
            "ssh://git@github.com/Example-User/MaxHQ.git",
            "ssh://github.com/Example-User/MaxHQ",
            "ssh://git@github.com:22/Example-User/MaxHQ",
            "github.com/Example-User/MaxHQ",
            "Example-User/MaxHQ",
            "Example-User/MaxHQ.git",
            " Example-User/MaxHQ\n",
        ] {
            let repo = RepoRef::parse(text).unwrap_or_else(|| panic!("{text}"));
            assert_eq!(repo.forge(), Forge::Github, "{text}");
            assert_eq!(repo.host(), "github.com", "{text}");
            assert_eq!(repo.path(), "Example-User/MaxHQ", "{text}");
        }
        let repo = RepoRef::parse("Example-User/MaxHQ").unwrap();
        assert_eq!(repo.owner(), "Example-User");
        assert_eq!(repo.name(), "MaxHQ");
        assert_eq!(repo.key(), "example-user/maxhq");
        assert_eq!(
            repo.clone_url(),
            "https://github.com/Example-User/MaxHQ.git"
        );
        assert_eq!(
            parsed("octo/max.hq_2-x").as_deref(),
            Some("octo/max.hq_2-x")
        );
    }

    #[test]
    fn two_spellings_of_one_repository_are_the_same() {
        let a = RepoRef::parse("OCTO/MaxHQ").unwrap();
        let b = RepoRef::parse("git@github.com:octo/maxhq.git").unwrap();
        assert_eq!(a, b);
        assert_eq!(a.key(), b.key());
        assert_ne!(a, RepoRef::parse("octo/other").unwrap());
    }

    #[test]
    fn refuses_other_hosts_logins_plain_http_and_odd_paths() {
        let long_owner = format!("{}/maxhq", "a".repeat(40));
        let long_name = format!("octo/{}", "a".repeat(101));
        for text in [
            "",
            "octo",
            "octo/",
            "/maxhq",
            "octo/maxhq/extra",
            "a/b/c",
            "octo/..",
            "../b",
            "oc to/maxhq",
            "octo/max hq",
            "oct.o/maxhq",
            "http://github.com/octo/maxhq",
            "git://github.com/octo/maxhq",
            "file:///home/agent/work/maxhq",
            "/home/agent/work/maxhq",
            "https://gitlab.com/octo/maxhq",
            "git@gitlab.com:octo/maxhq.git",
            "https://someone@github.com/octo/maxhq",
            "ssh://someone@github.com/octo/maxhq",
            "https://github.com/octo",
            "https://github.com/../maxhq",
            "https://github.com:x/octo/maxhq",
            "github.com.example/octo/maxhq",
            long_owner.as_str(),
            long_name.as_str(),
        ] {
            assert_eq!(parsed(text), None, "{text}");
        }
    }

    #[test]
    fn reads_a_pull_requests_page() {
        let (repo, number) = pull_link("https://github.com/Owner/Repo/pull/12").unwrap();
        assert_eq!((repo.path(), number), ("Owner/Repo", 12));
        for url in [
            "https://github.com/owner/repo/pull/12/files",
            "https://github.com/owner/repo/pull/12?tab=checks",
            "https://github.com/owner/repo/pull/12#discussion",
            "http://github.com/owner/repo/pull/12",
        ] {
            assert_eq!(pull_link(url).map(|(_, n)| n), Some(12), "{url}");
        }
        for url in [
            "https://example.com/owner/repo/pull/4",
            "https://gitlab.com/owner/repo/-/merge_requests/4",
            "https://github.com/owner/repo/issues/5",
            "https://github.com/owner/repo/pull/0",
            "https://github.com/owner/repo/pull/1a",
            "https://github.com/owner/repo/pull/",
            "https://github.com/../repo/pull/1",
            "see https://github.com/owner/repo/pull/3",
            "github.com/owner/repo/pull/3",
        ] {
            assert_eq!(pull_link(url).map(|(_, n)| n), None, "{url}");
        }
    }
}
