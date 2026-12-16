// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where a repository lives: the forge that hosts it, the host and the
//! repository's path there. Every remote URL, `owner/name` and PR link
//! MaxHQ reads goes through [`RepoRef::parse`], [`RepoRef::at`] and
//! [`pull_link`], so a forge adds its host and its rules here, not another
//! parser.
//!
//! github.com and gitlab.com are known by name. A GitLab of your own is
//! known only once something on this device says so through [`Known`]:
//! `maxd` does once you sign in to it there or `glab` is signed in to it
//! there. MaxHQ never guesses a forge from a host's name and never probes a
//! host it doesn't know, so a remote on any other host has no forge and its
//! PR features stay hidden.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};

pub use maxhq_protocol::forge::Forge;

/// A host read as a forge's besides those known by name: a GitLab of your
/// own.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KnownHost {
    /// The forge it is.
    pub forge: Forge,
    /// The host, in lower case.
    pub host: String,
    /// The path the forge is installed under, such as `gitlab` for
    /// `https://example.com/gitlab`, without slashes, or empty.
    pub base: String,
}

impl KnownHost {
    /// The host GitLab answers at `url`, such as `https://example.com` or
    /// `https://example.com/gitlab/`, or none when that isn't an https
    /// address of a host.
    pub fn gitlab(url: &str) -> Option<Self> {
        let rest = url.trim().strip_prefix("https://")?;
        let (authority, base) = rest.split_once('/').unwrap_or((rest, ""));
        let host = without_port(authority)?;
        let base = base.trim_matches('/');
        let word = |part: &str| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        };
        let fits = !host.is_empty()
            && host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-.".contains(&b))
            && (base.is_empty() || base.split('/').all(word));
        fits.then(|| Self {
            forge: Forge::Gitlab,
            host: host.to_ascii_lowercase(),
            base: base.to_owned(),
        })
    }
}

/// The hosts every [`Known`] says, by who said it and the host.
static KNOWN: Mutex<BTreeMap<(u64, String), KnownHost>> = Mutex::new(BTreeMap::new());
/// The next [`Known`]'s ID.
static NEXT: AtomicU64 = AtomicU64::new(1);

/// One source of known hosts, such as a device's secret store. What it says
/// lasts until it says otherwise or drops, so two stores in one process,
/// as in tests, each keep their own.
pub struct Known(u64);

impl Known {
    /// A source that knows nothing yet.
    #[must_use]
    pub fn new() -> Self {
        Self(NEXT.fetch_add(1, Ordering::Relaxed))
    }

    /// Makes `hosts` all this source knows.
    pub fn set(&self, hosts: impl IntoIterator<Item = KnownHost>) {
        let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
        known.retain(|(source, _), _| *source != self.0);
        for host in hosts {
            known.insert((self.0, host.host.clone()), host);
        }
    }
}

impl Default for Known {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for Known {
    fn drop(&mut self) {
        self.set([]);
    }
}

/// What's known of `host`: a forge known by name, or a host a [`Known`]
/// said. None for any other host.
pub fn known(host: &str) -> Option<KnownHost> {
    let said = KNOWN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .values()
        .find(|known| known.host.eq_ignore_ascii_case(host))
        .cloned();
    said.or_else(|| {
        Forge::at(host).map(|forge| KnownHost {
            forge,
            host: host.to_ascii_lowercase(),
            base: String::new(),
        })
    })
}

/// A repository on a forge: the forge, the host it's at and its path
/// there. Two references are the same repository whatever their case.
#[derive(Clone, Debug)]
pub struct RepoRef {
    forge: Forge,
    /// In lower case.
    host: String,
    /// The path the forge is installed under, or empty.
    base: String,
    path: String,
}

impl RepoRef {
    /// Reads a clone URL or GitHub's `owner/name`:
    /// `https://github.com/owner/name.git`, `git@github.com:owner/name`,
    /// `ssh://git@github.com/owner/name` or `github.com/owner/name`, and
    /// the same on a GitLab, groups and all. None for anything else, such
    /// as a host MaxHQ doesn't read, plain http, a URL carrying a login, or
    /// a path the forge wouldn't name a repository.
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        let (known, path, web) = match remote(text)? {
            (Some(host), path, web) => (known(host)?, path, web),
            // A bare `owner/name` is GitHub's, as its tools spell one.
            (None, path, _) => (known(Forge::Github.host())?, path, false),
        };
        Self::on(known, without_git(path), web)
    }

    /// [`RepoRef::parse`], with `known` for the host it's on, for a caller
    /// that knows the host where nothing here does, such as the app, which
    /// reads your GitLab hosts from the devices' sign-ins. None for a clone
    /// URL on any other host.
    pub fn parse_on(text: &str, known: KnownHost) -> Option<Self> {
        let (host, path, web) = remote(text.trim())?;
        host.is_some_and(|host| host.eq_ignore_ascii_case(&known.host))
            .then(|| Self::on(known, without_git(path), web))?
    }

    /// [`RepoRef::parse`], for a repository on GitHub only, as what reads
    /// only GitHub, such as its App, takes one.
    pub fn github(text: &str) -> Option<Self> {
        Self::parse(text).filter(|repo| repo.forge == Forge::Github)
    }

    /// The repository at `path` on `host`, as a PR's key or a request
    /// names it, or GitHub's `owner/name` or a clone URL without a host.
    /// None for a host MaxHQ doesn't read or a path its forge wouldn't
    /// name a repository.
    pub fn at(host: Option<&str>, path: &str) -> Option<Self> {
        match host {
            None => Self::parse(path),
            Some(host) => Self::on(known(host)?, path.trim().trim_matches('/'), false),
        }
    }

    /// `path` on a known host. A path from a web address starts with the
    /// path the forge is installed under, which an ssh one doesn't.
    fn on(known: KnownHost, path: &str, web: bool) -> Option<Self> {
        let path = match known.base.as_str() {
            base if web && !base.is_empty() => path
                .strip_prefix(base)
                .and_then(|rest| rest.strip_prefix('/'))?,
            _ => path,
        };
        known.forge.holds(path).then(|| Self {
            forge: known.forge,
            host: known.host,
            base: known.base,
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

    /// The host as a PR's key names it: none on github.com, as every key
    /// from before other hosts reads.
    pub fn key_host(&self) -> Option<String> {
        (self.forge != Forge::Github || self.host != Forge::Github.host())
            .then(|| self.host.clone())
    }

    /// Its path on the host, as it was spelled: `owner/name` on GitHub,
    /// `group/sub/project` on GitLab.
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

    /// The name it's kept and looked up by on its host, the same for any
    /// case: its path in lower case, which is what a PR's key holds.
    pub fn key(&self) -> String {
        self.path.to_ascii_lowercase()
    }

    /// The name it's told apart by across hosts: its [`RepoRef::key`] on
    /// github.com, as before other hosts, and the host before it anywhere
    /// else. A GitHub key has one slash and this has two or more, so the
    /// two never meet.
    pub fn id(&self) -> String {
        match self.key_host() {
            None => self.key(),
            Some(host) => format!("{host}/{}", self.key()),
        }
    }

    /// The address the forge answers at: `https://{host}`, with the path
    /// it's installed under.
    pub fn web_base(&self) -> String {
        match self.base.as_str() {
            "" => format!("https://{}", self.host),
            base => format!("https://{}/{base}", self.host),
        }
    }

    /// Its page on its forge.
    pub fn web_url(&self) -> String {
        format!("{}/{}", self.web_base(), self.path)
    }

    /// A PR's page on its forge.
    pub fn pull_url(&self, number: u64) -> String {
        format!("{}/{}/{number}", self.web_url(), self.forge.pull_segment())
    }

    /// The URL it's cloned from over https.
    pub fn clone_url(&self) -> String {
        format!("{}.git", self.web_url())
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

/// A remote's host, none for a bare path, the path after it, and whether
/// that's a web address's path. Only the forms a clone URL takes for a
/// forge count: https, ssh as `git`, the scp-like `git@host:path`, and
/// `host/path` without a scheme.
fn remote(text: &str) -> Option<(Option<&str>, &str, bool)> {
    if let Some((scheme, rest)) = text.split_once("://") {
        let (authority, path) = rest.split_once('/')?;
        let host = match authority.split_once('@') {
            None => authority,
            // Only ssh's `git` user. A login in an https URL is someone's
            // credential, not a repository's name.
            Some(("git", host)) if scheme.eq_ignore_ascii_case("ssh") => host,
            Some(_) => return None,
        };
        let web = scheme.eq_ignore_ascii_case("https");
        let secure = web || scheme.eq_ignore_ascii_case("ssh");
        return secure.then_some((Some(without_port(host)?), path, web));
    }
    if let Some((host, path)) = text
        .strip_prefix("git@")
        .and_then(|rest| rest.split_once(':'))
    {
        return Some((Some(host), path, false));
    }
    if text.contains(':') {
        return None;
    }
    // `github.com/owner/name`: a known host before the first slash.
    match text.split_once('/') {
        Some((host, path)) if known(host).is_some() => Some((Some(host), path, true)),
        _ => Some((None, text, false)),
    }
}

/// A clone URL's path without the slash or the `.git` it may end in.
fn without_git(path: &str) -> &str {
    let path = path.trim_end_matches('/');
    path.strip_suffix(".git").unwrap_or(path)
}

/// The host a clone URL names, in lower case, whether or not MaxHQ reads
/// it, or github.com for GitHub's bare `owner/name`. None for what isn't a
/// clone URL.
pub fn remote_host(text: &str) -> Option<String> {
    match remote(text.trim())? {
        (Some(host), _, _) => Some(host.to_ascii_lowercase()),
        (None, _, _) => Some(Forge::Github.host().to_owned()),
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
/// `https://github.com/owner/name/pull/12`, which `gh pr create` prints,
/// or `https://gitlab.com/group/project/-/merge_requests/12`, which `glab
/// mr create` does. It may go on to the PR's files or checks. None for any
/// other link, and for a host MaxHQ doesn't read.
pub fn pull_link(url: &str) -> Option<(RepoRef, u64)> {
    page_link(url, Forge::pull_segment)
}

/// The same for an issue's page, such as
/// `https://gitlab.com/group/project/-/issues/5`.
pub fn issue_link(url: &str) -> Option<(RepoRef, u64)> {
    page_link(url, Forge::issue_segment)
}

/// The repository and number of a page under `segment` of a repository.
fn page_link(url: &str, segment: fn(Forge) -> &'static str) -> Option<(RepoRef, u64)> {
    if url.contains(char::is_whitespace) {
        return None;
    }
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let (host, path) = rest.split_once('/')?;
    let known = known(host)?;
    let segment = segment(known.forge);
    let (repo, number) = match known.forge {
        // A GitHub repository is two words, so what follows them is the
        // page.
        Forge::Github => {
            let mut parts = path.splitn(3, '/');
            let (owner, name, rest) = (parts.next()?, parts.next()?, parts.next()?);
            (format!("{owner}/{name}"), rest.strip_prefix(segment)?)
        }
        // A GitLab project's path may be any depth, so its page starts
        // after the `/-/` that ends it.
        Forge::Gitlab => {
            let (repo, number) = path.split_once(&format!("/{segment}"))?;
            (repo.to_owned(), number)
        }
    };
    let number = number.strip_prefix('/')?;
    let end = number
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(number.len());
    let (digits, after) = number.split_at(end);
    let tail_ok = after.is_empty() || after.starts_with(['/', '?', '#']);
    let number: u64 = digits.parse().ok().filter(|number| *number > 0)?;
    let repo = RepoRef::on(known, &repo, true)?;
    tail_ok.then_some((repo, number))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(text: &str) -> Option<String> {
        RepoRef::parse(text).map(|repo| repo.to_string())
    }

    #[test]
    fn reads_a_remote_on_a_host_only_the_caller_knows() {
        let own = || KnownHost::gitlab("https://code.parse-on.example.test/gitlab").unwrap();
        for text in [
            "https://code.parse-on.example.test/gitlab/group/app.git",
            "git@code.parse-on.example.test:group/app.git",
        ] {
            assert!(RepoRef::parse(text).is_none());
            let repo = RepoRef::parse_on(text, own()).unwrap();
            assert_eq!(repo.path(), "group/app", "{text}");
            assert_eq!(
                repo.key_host().as_deref(),
                Some("code.parse-on.example.test")
            );
        }
        for text in ["https://gitlab.com/group/app", "group/app", "not a remote"] {
            assert!(RepoRef::parse_on(text, own()).is_none(), "{text}");
        }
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
            "https://example.com/octo/maxhq",
            "git@example.com:octo/maxhq.git",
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
            "https://example.com/owner/repo/-/merge_requests/4",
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

    #[test]
    fn reads_every_gitlab_remote_form_on_gitlab_com() {
        for text in [
            "https://gitlab.com/Group/Sub/Project.git",
            "https://gitlab.com/Group/Sub/Project",
            "git@gitlab.com:Group/Sub/Project.git",
            "ssh://git@gitlab.com:2222/Group/Sub/Project.git",
            "gitlab.com/Group/Sub/Project",
        ] {
            let repo = RepoRef::parse(text).unwrap_or_else(|| panic!("{text}"));
            assert_eq!(repo.forge(), Forge::Gitlab, "{text}");
            assert_eq!(repo.host(), "gitlab.com", "{text}");
            assert_eq!(repo.path(), "Group/Sub/Project", "{text}");
        }
        let repo = RepoRef::parse("git@gitlab.com:Group/Sub/Project.git").unwrap();
        assert_eq!(repo.owner(), "Group/Sub");
        assert_eq!(repo.name(), "Project");
        assert_eq!(repo.key(), "group/sub/project");
        assert_eq!(repo.id(), "gitlab.com/group/sub/project");
        assert_eq!(repo.key_host().as_deref(), Some("gitlab.com"));
        assert_eq!(
            repo.pull_url(12),
            "https://gitlab.com/Group/Sub/Project/-/merge_requests/12"
        );
        let github = RepoRef::parse("octo/maxhq").unwrap();
        assert_eq!(github.id(), "octo/maxhq");
        assert_eq!(github.key_host(), None);
        assert_ne!(
            RepoRef::parse("gitlab.com/octo/maxhq"),
            RepoRef::parse("github.com/octo/maxhq")
        );
        for text in [
            "https://gitlab.com/project",
            "https://gitlab.com/group/-/project",
            "http://gitlab.com/group/project",
        ] {
            assert_eq!(parsed(text), None, "{text}");
        }
    }

    #[test]
    fn a_gitlab_of_your_own_is_read_only_once_known() {
        let remote = "git@code.known-one.test:team/app.git";
        assert_eq!(parsed(remote), None);
        let known = Known::new();
        known.set([KnownHost::gitlab("https://code.known-one.test").unwrap()]);
        let repo = RepoRef::parse(remote).unwrap();
        assert_eq!(
            (repo.forge(), repo.host(), repo.path()),
            (Forge::Gitlab, "code.known-one.test", "team/app")
        );
        assert_eq!(
            RepoRef::at(Some("Code.Known-One.test"), "team/app"),
            Some(repo)
        );
        drop(known);
        assert_eq!(parsed(remote), None);
    }

    #[test]
    fn a_gitlab_under_a_path_reads_from_https_and_ssh_alike() {
        let known = Known::new();
        let host = KnownHost::gitlab("https://known-two.test:8443/gitlab/").unwrap();
        assert_eq!(
            (host.host.as_str(), host.base.as_str()),
            ("known-two.test", "gitlab")
        );
        known.set([host]);
        let https = RepoRef::parse("https://known-two.test/gitlab/team/app.git").unwrap();
        let ssh = RepoRef::parse("ssh://git@known-two.test:2222/team/app.git").unwrap();
        assert_eq!(https, ssh);
        assert_eq!(https.path(), "team/app");
        assert_eq!(https.web_url(), "https://known-two.test/gitlab/team/app");
        let (repo, number) =
            pull_link("https://known-two.test/gitlab/team/app/-/merge_requests/7/diffs").unwrap();
        assert_eq!((repo, number), (https, 7));
    }

    #[test]
    fn reads_a_merge_requests_and_an_issues_page() {
        let (repo, number) =
            pull_link("https://gitlab.com/Group/Sub/Project/-/merge_requests/12").unwrap();
        assert_eq!(
            (repo.path(), number, repo.forge()),
            ("Group/Sub/Project", 12, Forge::Gitlab)
        );
        for url in [
            "https://gitlab.com/group/project/-/merge_requests/12/diffs",
            "https://gitlab.com/group/project/-/merge_requests/12?tab=pipelines",
            "https://gitlab.com/group/project/-/merge_requests/12#note_1",
        ] {
            assert_eq!(pull_link(url).map(|(_, n)| n), Some(12), "{url}");
        }
        for url in [
            "https://gitlab.com/group/project/merge_requests/12",
            "https://gitlab.com/group/project/-/issues/12",
            "https://gitlab.com/project/-/merge_requests/12",
            "https://gitlab.com/group/project/-/merge_requests/0",
            "https://gitlab.com/group/project/-/merge_requests/x",
        ] {
            assert_eq!(pull_link(url).map(|(_, n)| n), None, "{url}");
        }
        let (repo, number) = issue_link("https://gitlab.com/group/project/-/issues/5").unwrap();
        assert_eq!((repo.path(), number), ("group/project", 5));
        let (repo, number) = issue_link("https://github.com/owner/repo/issues/5").unwrap();
        assert_eq!((repo.forge(), number), (Forge::Github, 5));
    }

    #[test]
    fn a_remote_names_its_host_whether_or_not_it_is_read() {
        assert_eq!(
            remote_host("git@Code.Unknown.test:team/app.git").as_deref(),
            Some("code.unknown.test")
        );
        assert_eq!(remote_host("octo/maxhq").as_deref(), Some("github.com"));
        assert_eq!(
            remote_host("https://gitlab.com/a/b").as_deref(),
            Some("gitlab.com")
        );
        assert_eq!(remote_host("http://example.test/a/b"), None);
    }

    #[test]
    fn a_gitlab_address_is_https_and_a_host() {
        for url in [
            "http://example.test",
            "https://",
            "https://a@b.test",
            "ftp://x",
        ] {
            assert_eq!(KnownHost::gitlab(url), None, "{url}");
        }
        let host = KnownHost::gitlab("https://Example.test").unwrap();
        assert_eq!(
            (host.host.as_str(), host.base.as_str()),
            ("example.test", "")
        );
    }
}
