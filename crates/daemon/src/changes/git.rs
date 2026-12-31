// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The git calls behind a read, each with the options that keep git from
//! running what the repository names.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use maxhq_core::bounded::{self, Ran, RunError};
use maxhq_hold::RunAs;
use maxhq_protocol::changes::{ChangedFile, ChangedPath, ChangesCommit, MAX_CHANGED_FILES};

use super::parse;
use crate::guest::worktree;

/// The most bytes of any answer but a patch.
const MAX_LIST: usize = 8 * 1024 * 1024;

/// The same for a list of every file in a repository, which has hundreds of
/// thousands of them in the biggest ones.
const MAX_TREE: usize = 256 * 1024 * 1024;

/// The most of git's own words an error repeats.
const MAX_WORDS: usize = 300;

/// The branches a branch is likely to have started from, on a remote or
/// here.
const LIKELY: &[&str] = &["main", "master", "dev", "develop", "trunk"];

/// The most branches offered to compare with.
const MAX_BASES: usize = 12;

/// Options on every call. Git runs none of these programs with them, and
/// prints paths as they are. A huge file counts as binary, so nobody waits
/// for a diff of a log.
const SAFE: &[&str] = &[
    "--no-pager",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "safe.bareRepository=explicit",
    "-c",
    "core.quotePath=false",
    "-c",
    "core.splitIndex=false",
    "-c",
    "core.bigFileThreshold=32m",
    "-c",
    "advice.addEmbeddedRepo=false",
    // With it, every log checks signatures, by a program that the config
    // names too.
    "-c",
    "log.showSignature=false",
];

/// The events git has hooks for. Since 2.54 a config can name hooks as well,
/// which `core.hooksPath` doesn't stop.
pub(crate) const HOOKS: [&str; 24] = [
    "applypatch-msg",
    "pre-applypatch",
    "post-applypatch",
    "pre-commit",
    "pre-merge-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
    "pre-rebase",
    "post-checkout",
    "post-merge",
    "pre-push",
    "pre-receive",
    "update",
    "proc-receive",
    "post-receive",
    "post-update",
    "reference-transaction",
    "push-to-checkout",
    "pre-auto-gc",
    "post-rewrite",
    "sendemail-validate",
    "fsmonitor-watchman",
    "post-index-change",
];

/// Options on every diff: no external diff, no text converter, nothing run
/// in a submodule, and the same shape whatever the user's config says.
const DIFF: &[&str] = &[
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-submodules=dirty",
    "--submodule=short",
    "--no-color",
    "--no-relative",
    "--find-renames",
    "--unified=3",
    "--inter-hunk-context=0",
    "--src-prefix=a/",
    "--dst-prefix=b/",
];

/// Where a checkout keeps what a read needs.
pub(crate) struct Tree {
    /// Its top folder.
    pub(crate) root: PathBuf,
    /// The repository's own folder, which its worktrees share.
    pub(crate) common: PathBuf,
    index: PathBuf,
    objects: PathBuf,
}

/// What a read compares.
pub(super) struct Sides {
    /// The commit or tree before.
    pub(super) from: String,
    /// The commit after, or none for the checkout's files as they are.
    pub(super) to: Option<String>,
    /// Whether the patches leave out lines that differ only in whitespace.
    pub(super) ignore_space: bool,
}

/// New files git doesn't track.
#[derive(Default)]
pub(super) struct Untracked {
    /// At most [`MAX_CHANGED_FILES`].
    pub(super) paths: HashSet<String>,
    /// How many more there are.
    pub(super) left_out: usize,
}

/// The branches others start from and land on.
pub(crate) struct Mains {
    /// Them, such as `origin/main`, each once.
    pub(crate) names: Vec<String>,
    /// Whether they're a remote's. Otherwise they're only on this device.
    pub(crate) remote: bool,
}

/// The remote branch a branch follows.
pub(super) struct Follows {
    pub(super) name: String,
    pub(super) ahead: u32,
    pub(super) behind: u32,
}

/// A patch, and whether it was stopped at its limit.
pub(super) struct Patch {
    pub(super) text: String,
    pub(super) cut: bool,
}

/// Git in one checkout, until the read's deadline.
pub(crate) struct Git<'a> {
    dir: PathBuf,
    user: Option<&'a RunAs>,
    until: Instant,
    /// Settings every call overrides.
    over: Vec<(String, String)>,
    /// The most bytes of an answer.
    most: usize,
}

impl<'a> Git<'a> {
    pub(crate) fn new(dir: &Path, user: Option<&'a RunAs>, until: Instant) -> Self {
        Self {
            dir: dir.to_owned(),
            user,
            until,
            over: Vec::new(),
            most: MAX_LIST,
        }
    }

    /// The same, in another folder.
    pub(crate) fn at(&self, dir: &Path) -> Self {
        Self {
            over: self.over.clone(),
            most: self.most,
            ..Self::new(dir, self.user, self.until)
        }
    }

    /// The same, for lists of every file in a big repository.
    pub(crate) fn for_whole_trees(mut self) -> Self {
        self.most = MAX_TREE;
        self
    }

    /// The same, with `name` set to `value` whatever the config says.
    pub(crate) fn with(mut self, name: &str, value: &str) -> Self {
        self.over.push((name.to_owned(), value.to_owned()));
        self
    }

    /// The same, with every filter any config names turned off, so git
    /// compares files without running one. A changed file still counts as
    /// changed, and one that only looks it may too.
    pub(crate) fn without_filters(self) -> Result<Self, String> {
        self.without_filters_but(&[])
    }

    /// The same, except for the filters called one of `kept`.
    pub(crate) fn without_filters_but(mut self, kept: &[&str]) -> Result<Self, String> {
        let all = self.must(self.command(["config", "--list", "-z"]), None)?;
        let off = settings(&all).into_iter().filter_map(|(setting, _)| {
            let (name, part) = setting.strip_prefix("filter.")?.rsplit_once('.')?;
            let off = match part {
                _ if kept.contains(&name) => None,
                "clean" | "smudge" | "process" => Some(""),
                "required" => Some("false"),
                _ => None,
            }?;
            Some((setting, off.to_owned()))
        });
        self.over.extend(off.collect::<Vec<_>>());
        Ok(self)
    }

    pub(crate) fn command<S: AsRef<OsStr>>(&self, args: impl IntoIterator<Item = S>) -> Command {
        let mut command = worktree::git(self.user);
        command.arg("-C").arg(&self.dir);
        keep_safe(&mut command);
        command
            .args(args)
            // Optional locks stay off, so a read never holds up the agent's
            // own git, and paths are names, never patterns.
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_LITERAL_PATHSPECS", "1");
        if !self.over.is_empty() {
            // Through the environment, since a name can hold an `=`.
            command.env("GIT_CONFIG_COUNT", self.over.len().to_string());
            for (at, (name, value)) in self.over.iter().enumerate() {
                command
                    .env(format!("GIT_CONFIG_KEY_{at}"), name)
                    .env(format!("GIT_CONFIG_VALUE_{at}"), value);
            }
        }
        command
    }

    fn ran(&self, command: Command, input: Option<Vec<u8>>, limit: usize) -> Result<Ran, String> {
        bounded::run(command, input, limit, self.until).map_err(why_not)
    }

    /// Whether git answers a call with yes.
    pub(crate) fn says_yes(&self, command: Command) -> Result<bool, String> {
        Ok(self.ran(command, None, self.most)?.ok)
    }

    /// The lines a call printed, as many as fit, for a list whose start
    /// is enough.
    pub(crate) fn lines<S: AsRef<OsStr>>(
        &self,
        args: impl IntoIterator<Item = S>,
    ) -> Result<Vec<String>, String> {
        let ran = self.ran(self.command(args), None, self.most)?;
        if !ran.ok && !ran.over {
            return Err(words(&ran.stderr));
        }
        let text = String::from_utf8_lossy(&ran.stdout);
        let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
        if ran.over {
            // The last one may be cut.
            lines.pop();
        }
        Ok(lines)
    }

    /// Runs a call that reads all of `from`, and gives what it printed.
    pub(crate) fn feed(&self, command: Command, from: File) -> Result<Vec<u8>, String> {
        let ran = bounded::run_from(command, from, self.most, self.until).map_err(why_not)?;
        if !ran.ok {
            return Err(words(&ran.stderr));
        }
        Ok(ran.stdout)
    }

    /// Runs a call that writes to `to`, stopped once that holds more than
    /// `limit` bytes. Returns false for one that was.
    pub(crate) fn fill(
        &self,
        command: Command,
        input: Vec<u8>,
        to: &File,
        limit: u64,
    ) -> Result<bool, String> {
        let ran = bounded::run_into(command, input, to, limit, self.until).map_err(why_not)?;
        if !ran.ok && !ran.over {
            return Err(words(&ran.stderr));
        }
        Ok(!ran.over)
    }

    /// What a call printed, or None when git says no.
    pub(crate) fn maybe<S: AsRef<OsStr>>(
        &self,
        args: impl IntoIterator<Item = S>,
    ) -> Result<Option<String>, String> {
        let ran = self.ran(self.command(args), None, self.most)?;
        Ok(ran
            .ok
            .then(|| String::from_utf8_lossy(&ran.stdout).trim_end().to_owned())
            .filter(|text| !text.is_empty()))
    }

    /// What a call that has to work printed.
    pub(crate) fn must(&self, command: Command, input: Option<Vec<u8>>) -> Result<Vec<u8>, String> {
        let ran = self.ran(command, input, self.most)?;
        if ran.over {
            return Err("too much changed to list".to_owned());
        }
        if !ran.ok {
            return Err(words(&ran.stderr));
        }
        Ok(ran.stdout)
    }

    /// What a call that has to work printed, when git didn't say that
    /// anything went wrong either. `git status` ends well when it couldn't
    /// open a folder and only warns about it, so its answer isn't one to
    /// remove anything on.
    pub(crate) fn surely<S: AsRef<OsStr>>(
        &self,
        args: impl IntoIterator<Item = S>,
    ) -> Result<Vec<u8>, String> {
        let ran = self.ran(self.command(args), None, self.most)?;
        if ran.over {
            return Err("git had too much to say".to_owned());
        }
        if !ran.ok || !ran.stderr.trim().is_empty() {
            return Err(words(&ran.stderr));
        }
        Ok(ran.stdout)
    }

    /// The settings in the repository's own config that name a program or
    /// a place git would use during a read, or with `writes` as it writes a
    /// checkout's files, as `name = value`. No option turns these off.
    pub(crate) fn settings_that_run(&self, writes: bool) -> Result<Vec<String>, String> {
        let settings = self.own_settings(&[])?;
        let smudges = writes && self.smudges_elsewhere(&settings)?;
        Ok(settings
            .into_iter()
            .filter(|(name, _)| runs(name) || (writes && smudge(name)) || (smudges && helps(name)))
            .map(|(name, value)| format!("{name} = {value}"))
            .collect())
    }

    /// The settings in the repository's own config and its worktree's, with
    /// `more` options for `git config`.
    fn own_settings(&self, more: &[&str]) -> Result<Vec<(String, String)>, String> {
        let list = |whose: &str| {
            let mut command = self.command(["config", whose]);
            command.args(more).args(["--list", "-z"]);
            Ok::<_, String>(settings(&self.must(command, None)?))
        };
        let mut all = list("--local")?;
        if all
            .iter()
            .any(|(name, value)| name == "extensions.worktreeconfig" && value != "false")
        {
            all.extend(list("--worktree")?);
        }
        Ok(all)
    }

    /// Whether git would run a hook that the repository's own config names, or
    /// a file it includes, though the options say to run none. Only 2.54 does.
    pub(crate) fn runs_hooks(&self) -> Result<bool, String> {
        let all = self.own_settings(&["--includes"])?;
        if !all.iter().any(|(name, _)| names_hook(name)) {
            return Ok(false);
        }
        // A test says in the repository which git it means.
        #[cfg(test)]
        if let Some((_, said)) = all.iter().find(|(name, _)| name == "maxhq.testgit") {
            return Ok(version_in(said).is_none_or(|version| version == NAMED_HOOKS_RUN));
        }
        let version = self.version()?;
        Ok(version.is_none_or(|version| version == NAMED_HOOKS_RUN))
    }

    /// Which git this is, by its first two numbers, when they read.
    pub(crate) fn version(&self) -> Result<Option<(u32, u32)>, String> {
        let said = self.maybe(["version"])?.unwrap_or_default();
        Ok(said.strip_prefix("git version ").and_then(version_in))
    }

    /// Whether a filter in your own config, as Git LFS sets one up, runs as
    /// git writes files. `local` is the repository's own settings.
    fn smudges_elsewhere(&self, local: &[(String, String)]) -> Result<bool, String> {
        let all = self.must(self.command(["config", "--list", "-z"]), None)?;
        let filters = |all: &[(String, String)]| {
            all.iter()
                .filter(|(name, _)| smudge(name) || name.ends_with(".process"))
                .filter(|(name, _)| name.starts_with("filter."))
                .count()
        };
        Ok(filters(&settings(&all)) > filters(local))
    }

    /// Where the checkout's parts are. None in a repository with no files
    /// checked out.
    pub(crate) fn tree(&self) -> Result<Option<Tree>, String> {
        let args = [
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
            "--git-path",
            "index",
            "--git-path",
            "objects",
        ];
        let Some(printed) = self.maybe(args)? else {
            return Ok(None);
        };
        let lines: Vec<&str> = printed.lines().collect();
        let [root, common, index, objects] = lines[..] else {
            return Err("the checkout's path has a line break in it".to_owned());
        };
        Ok(Some(Tree {
            // Git writes "/" on every system, and a Windows device writes its
            // own paths with "\\", which putting the parts together again does.
            root: Path::new(root).components().collect(),
            common: Path::new(common).components().collect(),
            index: PathBuf::from(index),
            objects: PathBuf::from(objects),
        }))
    }

    /// The commit `name` stands for.
    pub(crate) fn commit(&self, name: &str) -> Result<Option<String>, String> {
        let name = format!("{name}^{{commit}}");
        self.maybe([
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            &name,
        ])
    }

    /// The tree with nothing in it, which the first commit is compared
    /// with.
    pub(super) fn empty_tree(&self) -> Result<String, String> {
        let command = self.command(["hash-object", "-t", "tree", "--stdin"]);
        let printed = self.must(command, Some(Vec::new()))?;
        Ok(String::from_utf8_lossy(&printed).trim().to_owned())
    }

    /// The branch that's checked out, or none on a detached HEAD.
    pub(crate) fn branch(&self) -> Result<Option<String>, String> {
        self.maybe(["symbolic-ref", "--quiet", "--short", "HEAD"])
    }

    /// The branches others start from and land on: the remote's default one,
    /// then its [`LIKELY`] ones, or the ones here when no remote has any.
    pub(crate) fn mains(&self) -> Result<Mains, String> {
        let format = "--format=%(refname)%00%(symref)";
        let listed = self
            .maybe(["for-each-ref", format, "refs/remotes", "refs/heads"])?
            .unwrap_or_default();
        let current = self.branch()?;
        let mut remote = Vec::new();
        let mut local = Vec::new();
        let mut default = Vec::new();
        for line in listed.lines() {
            let (name, symref) = line.split_once('\0').unwrap_or((line, ""));
            // origin/HEAD names the remote's default branch.
            if !symref.is_empty() {
                default.extend(symref.strip_prefix("refs/remotes/").map(str::to_owned));
            } else if let Some(name) = name.strip_prefix("refs/remotes/") {
                let branch = name.split_once('/').map_or(name, |(_, branch)| branch);
                if LIKELY.contains(&branch) {
                    remote.push(name.to_owned());
                }
            } else if let Some(name) = name.strip_prefix("refs/heads/")
                && LIKELY.contains(&name)
                && current.as_deref() != Some(name)
            {
                local.push(name.to_owned());
            }
        }
        default.append(&mut remote);
        let remote = !default.is_empty();
        let mut names = if remote { default } else { local };
        let mut seen = HashSet::new();
        names.retain(|name| seen.insert(name.clone()));
        Ok(Mains { names, remote })
    }

    /// The branches to compare with, the one HEAD left last first. Remote
    /// branches count when there are any, since a local one may be old.
    pub(super) fn bases(&self, head: Option<&str>) -> Result<Vec<String>, String> {
        let Some(head) = head else {
            return Ok(Vec::new());
        };
        let mut names = self.mains()?.names;
        names.truncate(MAX_BASES);
        // The fewest commits of its own says which branch it left last. The
        // order above settles a tie.
        let mut ranked = Vec::new();
        for name in names {
            let Some(commit) = self.base_commit(&name)? else {
                continue;
            };
            let range = format!("{commit}..{head}");
            let own = self.maybe(["rev-list", "--count", &range])?;
            ranked.push((own.and_then(|n| n.parse::<u64>().ok()), name));
        }
        ranked.sort_by_key(|(own, _)| own.unwrap_or(u64::MAX));
        Ok(ranked.into_iter().map(|(_, name)| name).collect())
    }

    /// The commit a base names, on a remote or here. The name only ever
    /// follows `refs/`, so it can't pass for an option.
    pub(crate) fn base_commit(&self, base: &str) -> Result<Option<String>, String> {
        for folder in ["refs/remotes", "refs/heads"] {
            if let Some(commit) = self.commit(&format!("{folder}/{base}"))? {
                return Ok(Some(commit));
            }
        }
        Ok(None)
    }

    /// The commit HEAD left `base` at.
    pub(super) fn left(&self, base: &str) -> Result<String, String> {
        let Some(commit) = self.base_commit(base)? else {
            return Err(format!("there's no branch {base} here"));
        };
        self.maybe(["merge-base", &commit, "HEAD"])?
            .ok_or_else(|| format!("the branch shares no commit with {base}"))
    }

    /// The remote branch `branch` follows, with how far apart they are.
    pub(super) fn upstream(&self, branch: &str) -> Result<Option<Follows>, String> {
        let format = "--format=%(upstream)%00%(upstream:short)";
        let name = format!("refs/heads/{branch}");
        let Some(printed) = self.maybe(["for-each-ref", "--count=1", format, &name])? else {
            return Ok(None);
        };
        let Some((upstream, short)) = printed.split_once('\0') else {
            return Ok(None);
        };
        if upstream.is_empty() {
            return Ok(None);
        }
        // One deleted on the remote has nothing to count.
        let apart = self.apart("HEAD", upstream)?;
        Ok(apart.map(|(ahead, behind)| Follows {
            name: short.to_owned(),
            ahead,
            behind,
        }))
    }

    /// How many commits `ours` and `theirs` each have that the other
    /// doesn't, or none when one of them isn't there.
    pub(crate) fn apart(&self, ours: &str, theirs: &str) -> Result<Option<(u32, u32)>, String> {
        let range = format!("{ours}...{theirs}");
        let counts = self.maybe(["rev-list", "--left-right", "--count", &range, "--"])?;
        Ok(counts.map(|counts| {
            let mut counts = counts.split_whitespace().map(|n| n.parse().unwrap_or(0));
            (counts.next().unwrap_or(0), counts.next().unwrap_or(0))
        }))
    }

    /// The remotes' names.
    pub(crate) fn remotes(&self) -> Result<Vec<String>, String> {
        self.lines(["remote"])
    }

    /// The one of `remotes` that the branch here called `branch` goes with:
    /// the one it follows, else origin, else the only one.
    pub(crate) fn remote_of(
        &self,
        branch: &str,
        remotes: &[String],
    ) -> Result<Option<String>, String> {
        let follows = self.maybe(["config", "--get", &format!("branch.{branch}.remote")])?;
        let known = |name: &String| remotes.contains(name);
        let only = match remotes {
            [one] => Some(one.clone()),
            _ => None,
        };
        Ok(follows
            .filter(known)
            .or_else(|| Some("origin".to_owned()).filter(known))
            .or(only))
    }

    /// Has the newest commit of `branch` on `remote` here, as
    /// `refs/remotes/<remote>/<branch>`, and changes nothing else: no other
    /// branch, no tag, no submodule and no tidying up after. Nobody is asked
    /// for anything, so a remote that needs an answer fails.
    ///
    /// Left to itself git goes by the repository's config too. One set up as
    /// a mirror has each fetch put your branches where the remote's are, so
    /// commits that aren't pushed would go.
    ///
    /// It runs with your sign-ins, outside any sandbox, and an agent can
    /// write the repository's config. So your own config may name programs,
    /// as a credential helper, and a repository whose own does, or sends the
    /// fetch some other way, isn't fetched. It could hand your sign-in on.
    pub(crate) fn fetch(&self, remote: &str, branch: &str) -> Result<(), String> {
        // What an included file sets counts as the repository's too.
        let own = self.own_settings(&["--includes"])?;
        if let Some((name, _)) = own.iter().find(|(name, _)| steers(name)) {
            return Err(format!(
                "this repository's own git settings say how to fetch ({})",
                plain(name)
            ));
        }
        let theirs = format!("refs/remotes/{remote}/{branch}");
        // Git writes through a name that stands for another, such as for a
        // branch of yours.
        if let Some(other) = self.maybe(["symbolic-ref", "--quiet", &theirs])? {
            return Err(format!("it only stands for {} here", plain(&other)));
        }
        let refspec = format!("+refs/heads/{branch}:{theirs}");
        // A newer git also makes the remote's HEAD here.
        let head = format!("remote.{remote}.followRemoteHEAD");
        let mut command = self.at(&self.dir).with(&head, "never").command([
            "-c",
            "protocol.ext.allow=never",
            "-c",
            "credential.interactive=false",
            "-c",
            "maintenance.auto=false",
            "-c",
            "gc.auto=0",
            "fetch",
            "--quiet",
            // None of the branches that the config maps to others.
            "--refmap=",
            "--no-tags",
            "--no-prune",
            "--no-prune-tags",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            "--no-write-commit-graph",
            "--end-of-options",
            remote,
            &refspec,
        ]);
        // An empty one is asked instead of a window with a password field.
        command
            .env("GIT_ASKPASS", "")
            .env("SSH_ASKPASS_REQUIRE", "never")
            .env("GCM_INTERACTIVE", "never");
        if let Some(ssh) = self.ssh_that_never_asks()? {
            command.env("GIT_SSH_COMMAND", ssh);
        }
        self.must(command, None).map(|_| ())
    }

    /// The SSH command you have git use, told to ask nothing. None for one
    /// that isn't OpenSSH's, which may not know the option.
    fn ssh_that_never_asks(&self) -> Result<Option<String>, String> {
        if std::env::var_os("GIT_SSH").is_some() {
            return Ok(None);
        }
        let yours = match std::env::var("GIT_SSH_COMMAND") {
            Ok(command) => Some(command),
            Err(_) => self.maybe(["config", "--get", "core.sshCommand"])?,
        };
        let ssh = yours.unwrap_or_else(|| "ssh".to_owned());
        let program = ssh.split_whitespace().next().map(Path::new);
        let open_ssh = program.and_then(Path::file_stem) == Some(OsStr::new("ssh"));
        Ok(open_ssh.then(|| format!("{ssh} -o BatchMode=yes")))
    }

    /// How many commits HEAD has that no remote does.
    pub(super) fn unpushed(&self) -> Result<u32, String> {
        let count = self.maybe(["rev-list", "--count", "HEAD", "--not", "--remotes"])?;
        Ok(count.and_then(|n| n.parse().ok()).unwrap_or(0))
    }

    /// Whether to look for new files. A repository told not to, as one over
    /// a home folder often is, gets no look, and neither does one over the
    /// whole home folder, where looking would go through every app's data.
    fn looks_for_new(&self, root: &Path) -> Result<bool, String> {
        let look = self.maybe(["config", "--get", "status.showUntrackedFiles"])?;
        let home = std::env::home_dir().is_some_and(|home| home == root);
        Ok(!home && !matches!(look.as_deref(), Some("no" | "false")))
    }

    /// The files git tracks and the new ones it doesn't ignore, each ended
    /// by a NUL, in no order and some twice. None when their names take more
    /// than `limit` bytes.
    pub(crate) fn present(&self, root: &Path, limit: usize) -> Result<Option<Vec<u8>>, String> {
        let mut command = self.command(["ls-files", "--cached", "-z"]);
        if self.looks_for_new(root)? {
            command.args(["--others", "--exclude-standard"]);
        }
        let ran = self.ran(command, None, limit)?;
        if ran.over {
            return Ok(None);
        }
        if !ran.ok {
            return Err(words(&ran.stderr));
        }
        Ok(Some(ran.stdout))
    }

    /// The new files git doesn't track and doesn't ignore, when it looks for
    /// them at all.
    pub(super) fn untracked(&self, root: &Path) -> Result<Untracked, String> {
        if !self.looks_for_new(root)? {
            return Ok(Untracked {
                paths: HashSet::new(),
                left_out: 0,
            });
        }
        let args = ["ls-files", "--others", "--exclude-standard", "-z"];
        let listed = self.must(self.command(args), None)?;
        // A name that ends in a slash is another repository in this one,
        // whose files aren't ours.
        let mut paths: Vec<&str> = listed
            .split(|&byte| byte == 0)
            .filter_map(|path| std::str::from_utf8(path).ok())
            .filter(|path| !path.is_empty() && !path.ends_with('/'))
            .collect();
        paths.sort_unstable();
        Ok(Untracked {
            left_out: paths.len().saturating_sub(MAX_CHANGED_FILES),
            paths: paths
                .into_iter()
                .take(MAX_CHANGED_FILES)
                .map(str::to_owned)
                .collect(),
        })
    }

    /// Marks the new files to be added in the scratch index, so a diff
    /// shows them.
    pub(super) fn add_untracked(
        &self,
        scratch: &Scratch,
        untracked: &Untracked,
    ) -> Result<(), String> {
        if untracked.paths.is_empty() {
            return Ok(());
        }
        let mut names = Vec::new();
        for path in &untracked.paths {
            names.extend_from_slice(path.as_bytes());
            names.push(0);
        }
        let mut command = self.command([
            "add",
            "--intent-to-add",
            "--ignore-errors",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ]);
        scratch.hand_to(&mut command);
        // A file that went away meanwhile makes git complain, and the rest
        // still count. One left out only doesn't show.
        self.ran(command, Some(names), MAX_LIST)?;
        Ok(())
    }

    /// The newest commits HEAD leads back to, the last one first.
    pub(super) fn newest_commits(&self, most: usize) -> Result<Vec<ChangesCommit>, String> {
        let most = format!("--max-count={most}");
        // Before the first commit HEAD names nothing, and there are none.
        let listed = self
            .maybe(["rev-list", &most, "--format=%H%x00%ct%x00%s", "HEAD", "--"])?
            .unwrap_or_default();
        Ok(parse::commits(&listed))
    }

    /// The files that differ between `sides`.
    pub(super) fn files(
        &self,
        scratch: &Scratch,
        sides: &Sides,
    ) -> Result<Vec<ChangedFile>, String> {
        let mut command = self.command(DIFF);
        command
            .args(["-z", "--raw", "--numstat", &sides.from])
            .args(&sides.to)
            .arg("--");
        scratch.hand_to(&mut command);
        Ok(parse::files(&self.must(command, None)?))
    }

    /// Whether git names `before` among the commits that led to `commit`.
    pub(crate) fn comes_after(&self, commit: &str, before: &str) -> Result<bool, String> {
        let args = ["merge-base", "--is-ancestor", before, commit];
        Ok(self.ran(self.command(args), None, MAX_LIST)?.ok)
    }

    /// Where the checkout keeps each of `names` of its own, such as
    /// `MERGE_HEAD`.
    pub(crate) fn own_paths(&self, names: &[&str]) -> Result<Vec<PathBuf>, String> {
        let mut command = self.command(["rev-parse", "--path-format=absolute"]);
        for name in names {
            command.args(["--git-path", name]);
        }
        let printed = String::from_utf8_lossy(&self.must(command, None)?).into_owned();
        let paths: Vec<PathBuf> = printed.lines().map(PathBuf::from).collect();
        if paths.len() != names.len() {
            return Err("the checkout's path has a line break in it".to_owned());
        }
        Ok(paths)
    }

    /// The files that differ from the last commit, as `git status` lists them
    /// for programs, each ended by a NUL. A folder with nothing git tracks is
    /// one entry. None when there's more than `limit` bytes of them.
    pub(crate) fn status(&self, limit: usize) -> Result<Option<Vec<u8>>, String> {
        let command = self.command([
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=dirty",
            "--find-renames",
        ]);
        let ran = self.ran(command, None, limit)?;
        if ran.over {
            return Ok(None);
        }
        if !ran.ok {
            return Err(words(&ran.stderr));
        }
        Ok(Some(ran.stdout))
    }

    /// What the last commit has at `path`, or none when it has no file there.
    /// It's stopped past `limit` bytes, and then says it's `over`.
    pub(crate) fn committed(&self, path: &str, limit: usize) -> Result<Option<Ran>, String> {
        let command = self.command(["cat-file", "blob", &format!("HEAD:{path}")]);
        let ran = self.ran(command, None, limit)?;
        Ok((ran.ok || ran.over).then_some(ran))
    }

    /// The entries a merge left in conflict, each ended by a NUL.
    pub(crate) fn unmerged(&self) -> Result<Vec<u8>, String> {
        self.must(self.command(["ls-files", "--unmerged", "-z"]), None)
    }

    /// The files a merge left in conflict.
    pub(crate) fn conflicts(&self) -> Result<HashSet<String>, String> {
        Ok(self
            .unmerged()?
            .split(|&byte| byte == 0)
            .filter_map(|entry| std::str::from_utf8(entry).ok())
            .filter_map(|entry| entry.split_once('\t'))
            .map(|(_, path)| path.to_owned())
            .collect())
    }

    /// The patch of `paths` between `sides`, stopped after `limit` bytes.
    pub(super) fn patch(
        &self,
        scratch: &Scratch,
        sides: &Sides,
        paths: &[ChangedPath],
        limit: usize,
    ) -> Result<Patch, String> {
        let mut command = self.command(DIFF);
        if sides.ignore_space {
            command.arg("--ignore-all-space");
        }
        command
            .args(["--patch", &sides.from])
            .args(&sides.to)
            .arg("--");
        // A move shows as one only when both its names are asked for.
        for one in paths {
            command.args(one.from.iter().chain([&one.path]));
        }
        scratch.hand_to(&mut command);
        let ran = self.ran(command, None, limit)?;
        if !ran.ok && !ran.over {
            return Err(words(&ran.stderr));
        }
        Ok(Patch {
            text: String::from_utf8_lossy(&ran.stdout).into_owned(),
            cut: ran.over,
        })
    }
}

fn why_not(err: RunError) -> String {
    match err {
        RunError::Start(err) => format!("couldn't run git: {err}"),
        RunError::TooLong => "git took too long".to_owned(),
    }
}

/// Git's words for what went wrong, on one line.
pub(crate) fn words(stderr: &str) -> String {
    let said = plain(stderr.lines().next().unwrap_or_default());
    if said.is_empty() {
        "git failed".to_owned()
    } else {
        format!("git says: {said}")
    }
}

/// `text` from a repository or git, short enough to show.
fn plain(text: &str) -> String {
    let shown = text.chars().filter(|c| !c.is_control());
    shown.take(MAX_WORDS).collect()
}

/// The names and values in what `git config --list -z` printed.
fn settings(listed: &[u8]) -> Vec<(String, String)> {
    listed
        .split(|&byte| byte == 0)
        .filter(|entry| !entry.is_empty())
        .map(|entry| {
            let entry = String::from_utf8_lossy(entry);
            let (name, value) = entry.split_once('\n').unwrap_or((&entry, ""));
            (name.to_owned(), value.to_owned())
        })
        .collect()
}

/// The one git that knows hooks named in a config and no way to turn all of an
/// event's off.
const NAMED_HOOKS_RUN: (u32, u32) = (2, 54);

/// The first two numbers of a version such as `2.50.1 (Apple Git-155)`.
fn version_in(said: &str) -> Option<(u32, u32)> {
    let mut parts = said.split('.');
    let mut number = || parts.next()?.trim().parse().ok();
    Some((number()?, number()?))
}

/// Whether a setting has git run a program or read somewhere else during a
/// read, with no option to turn it off. Git gives the first and last part
/// of a name in lower case.
fn runs(name: &str) -> bool {
    (name.starts_with("filter.") && (name.ends_with(".clean") || name.ends_with(".process")))
        || name.starts_with("include.")
        || name.starts_with("includeif.")
        || name == "core.worktree"
        || name == "extensions.partialclone"
        || name.ends_with(".promisor")
        || name.ends_with(".partialclonefilter")
        || names_hook(name)
}

/// Whether a setting names the program of a hook.
fn names_hook(name: &str) -> bool {
    name.starts_with("hook.") && name.ends_with(".command")
}

/// Whether a setting has git run a program as it writes a file.
fn smudge(name: &str) -> bool {
    name.starts_with("filter.") && name.ends_with(".smudge")
}

/// Whether a setting names a program that a filter such as Git LFS's, or
/// the git it calls, runs to get a file's contents.
pub(super) fn helps(name: &str) -> bool {
    let within = |start: &str, ends: &[&str]| {
        name.starts_with(start) && ends.iter().any(|end| name.ends_with(end))
    };
    within("lfs.", &[".path", ".clean", ".smudge"])
        || name == "lfs.standalonetransferagent"
        || within("credential.", &["helper"])
        || within("remote.", &[".vcs", ".uploadpack"])
        || matches!(name, "core.sshcommand" | "core.askpass" | "core.gitproxy")
}

/// Whether a setting of a repository's own has a fetch run a program, or
/// has your sign-in go to the remote some other way than your own settings
/// send it, as through a proxy that reads along.
fn steers(name: &str) -> bool {
    let within = |start: &str, but: &[&str]| {
        name.starts_with(start) && !but.iter().any(|end| name.ends_with(end))
    };
    helps(name)
        || within("http.", &[".postbuffer"])
        || within("credential.", &[".username", ".usehttppath"])
        || (name.starts_with("remote.") && name.contains(".proxy"))
        || within("protocol.", &[])
        || matches!(name, "core.alternaterefscommand" | "fetch.bundleuri")
}

/// Has git run nothing that an option or a variable can stop it from
/// running, whatever the repository's config says.
pub(super) fn keep_safe(command: &mut Command) {
    command.args(SAFE).env("GIT_NO_LAZY_FETCH", "1");
    for event in HOOKS {
        // Every hook of the event, since 2.55. In 2.54 each has a switch of
        // its own, so there a hook's name asks for your yes: see `runs`.
        command.arg("-c").arg(format!("hook.{event}.enabled=false"));
    }
}

/// A folder of our own for one read, with a copy of the checkout's index
/// and room for what git writes. It goes when the read ends.
pub(crate) struct Scratch {
    dir: PathBuf,
    /// The checkout's own objects, which git reads beside the scratch ones.
    objects: PathBuf,
}

impl Scratch {
    pub(crate) fn new(tree: &Tree, user: Option<&RunAs>, git: &Git<'_>) -> Result<Self, String> {
        let name = uuid::Uuid::now_v7().simple().to_string();
        let scratch = Self {
            dir: std::env::temp_dir().join(format!("maxhq-changes-{name}")),
            objects: tree.objects.clone(),
        };
        let failed = |err: std::io::Error| format!("couldn't make a folder to read in: {err}");
        make_private(&scratch.dir).map_err(failed)?;
        std::fs::create_dir(scratch.dir.join("objects")).map_err(failed)?;
        let index = scratch.dir.join("index");
        // The copy keeps the time the index was written. Git reads a file
        // again when it changed in that second, since its size and time
        // can't tell such a change, and it takes the second from the
        // index's own time. A copy written now would hide the change.
        match user {
            None => match File::open(&tree.index) {
                // Before the first `git add` there's no index.
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                opened => {
                    opened
                        .and_then(|from| copy_index(from, &index))
                        .map_err(|err| format!("couldn't read the checkout's index: {err}"))?;
                }
            },
            // The agent's user copies it, since it may point anywhere and
            // this process can read what that user can't.
            Some(user) => {
                own(&scratch.dir, user).map_err(failed)?;
                let mut copy = Command::new("sh");
                copy.args(["-c", r#"[ ! -e "$1" ] || exec cp -p -- "$1" "$2""#, "sh"])
                    .arg(&tree.index)
                    .arg(&index);
                worktree::as_user(&mut copy, user);
                git.must(copy, None)?;
            }
        }
        Ok(scratch)
    }

    /// Has a command use this folder in place of the checkout's index and
    /// object store.
    pub(crate) fn hand_to(&self, command: &mut Command) {
        command
            .env("GIT_INDEX_FILE", self.dir.join("index"))
            .env("GIT_OBJECT_DIRECTORY", self.dir.join("objects"))
            .env(
                "GIT_ALTERNATE_OBJECT_DIRECTORIES",
                quoted(&self.objects.to_string_lossy()),
            );
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Err(err) = std::fs::remove_dir_all(&self.dir)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!("couldn't remove {}: {err}", self.dir.display());
        }
    }
}

/// A path as git reads one in a list of paths, where a quoted one may hold
/// the separator.
fn quoted(path: &str) -> String {
    format!("\"{}\"", path.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Copies the index that's open as `from` to `to`, with the time that one
/// was written. Its contents and its time come from the one open file, even
/// when git puts a new index in its place meanwhile.
fn copy_index(mut from: File, to: &Path) -> std::io::Result<()> {
    let written = from.metadata()?.modified()?;
    let mut copy = File::create_new(to)?;
    std::io::copy(&mut from, &mut copy)?;
    copy.set_modified(written)
}

/// Makes a folder only its owner can look in.
#[cfg(unix)]
fn make_private(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;

    std::fs::DirBuilder::new().mode(0o700).create(dir)
}

#[cfg(not(unix))]
fn make_private(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir(dir)
}

/// Gives the folder and the objects folder in it to `user`.
#[cfg(unix)]
fn own(dir: &Path, user: &RunAs) -> std::io::Result<()> {
    let objects = dir.join("objects");
    for path in [objects.as_path(), dir] {
        std::os::unix::fs::lchown(path, Some(user.uid), Some(user.gid))?;
    }
    Ok(())
}

/// Windows has no containers to be a user in.
#[cfg(not(unix))]
fn own(_dir: &Path, _user: &RunAs) -> std::io::Result<()> {
    Ok(())
}
