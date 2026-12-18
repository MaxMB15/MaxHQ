// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the device an agent leaves finds in its folder, for the card: how
//! much would go along and what would stay. It runs no program the
//! repository names, agreed or not, and changes nothing in the checkout.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::time::Duration;

use maxhq_protocol::work::{
    BigFile, MoveWork, WorkLook, WorkPrograms, WorkStays, WorkWarning, MAX_ENV_FILES, MAX_HISTORY,
    MAX_NAMES,
};
use maxhq_protocol::worktrees::ProjectWorktrees;
use maxhq_transfer::name;

use super::checkout::{failed, is_object, Checkout};
use super::large;
use crate::changes::snapshot::{kind_of, Kind, Listing, Name};
use crate::worktrees::{is_device_name, MAX_COPIED};

/// How long a look may take.
const LOOK_WITHIN: Duration = Duration::from_secs(60);

/// How many of a branch's last commits are named one by one, before the
/// steps between them grow.
const NAMED_COMMITS: usize = 64;

/// The most places a branch left the remotes that are named.
const MAX_LEFT: usize = 100;

/// What to look at.
pub(crate) struct Ask<'a> {
    /// The agent's folder.
    pub(crate) cwd: &'a Path,
    /// The commits the other device has, once it said.
    pub(crate) has: &'a [String],
    /// The ignored files that go along, when the project's setting says so.
    pub(crate) env: Option<&'a ProjectWorktrees>,
    /// How many other agents work in the checkout.
    pub(crate) others: u32,
    /// Whether it's in the container this runs in.
    pub(crate) boxed: bool,
}

/// Looks at the work around an agent's folder. It blocks.
pub(crate) fn look(ask: &Ask<'_>) -> WorkLook {
    read(ask).unwrap_or_else(|why| WorkLook {
        work: MoveWork {
            stays: Some(why),
            ..MoveWork::default()
        },
        ..WorkLook::default()
    })
}

fn read(ask: &Ask<'_>) -> Result<WorkLook, WorkStays> {
    let mut checkout = Checkout::open(ask.cwd, false, LOOK_WITHIN, ask.boxed)?;
    if std::env::home_dir().is_some_and(|home| home == checkout.tree.root) {
        return Err(failed("its repository is your whole home folder".into()));
    }
    let head = checkout.head()?;
    if checkout.programs.is_some() {
        checkout.git = checkout.git.without_filters().map_err(failed)?;
    }
    gather(ask, &checkout, &head).map_err(failed)
}

fn gather(ask: &Ask<'_>, checkout: &Checkout, head: &str) -> Result<WorkLook, String> {
    let Checkout { git, tree, .. } = checkout;
    let reader = checkout.reader();
    let listing = reader.list()?;
    let mut work = MoveWork {
        files: count(listing.files.len()),
        ..MoveWork::default()
    };
    let mut outside = Vec::new();
    for (name, kind) in &listing.files {
        match kind {
            Kind::File { bytes, .. } => {
                let bytes = *bytes;
                work.bytes = work.bytes.saturating_add(bytes);
                if bytes > work.biggest.as_ref().map_or(0, |big| big.bytes) {
                    let path = name.text();
                    work.biggest = Some(BigFile { path, bytes });
                }
            }
            Kind::Link { target } if leads_out(name, target) => outside.push(name),
            Kind::Link { .. } | Kind::Folder | Kind::Gone => {}
        }
    }

    let has: Vec<&String> = ask.has.iter().filter(|id| is_object(id)).collect();
    let mut theirs = Vec::new();
    for id in &has {
        theirs.extend(format!("^{id}\n").into_bytes());
    }
    let count_args = [
        "rev-list",
        "--count",
        "--ignore-missing",
        "--stdin",
        "HEAD",
        "--not",
        "--remotes",
    ];
    let own = git.must(git.command(count_args), Some(theirs.clone()))?;
    work.commits = String::from_utf8_lossy(&own).trim().parse().unwrap_or(0);
    let mut range = vec!["--ignore-missing", "--stdin", "HEAD"];
    if has.is_empty() {
        range.extend(["--not", "--remotes"]);
    }
    work.bytes = work
        .bytes
        .saturating_add(size_of(checkout, &range, &theirs))
        .saturating_add(large::bytes(checkout, &range, &theirs)?);

    let ignored = reader.ignored()?;
    let env = ask.env.map(|kept| env_files(&ignored, &tree.root, kept));
    let env = env.unwrap_or_default();
    let stays = |name: &&Name| !env.iter().any(|(path, _)| path.as_bytes() == name.0);
    let ignored: Vec<&Name> = ignored.iter().filter(stays).collect();
    work.ignored = count(ignored.len());
    work.ignored_names = keys_first(&ignored);
    work.bytes = env
        .iter()
        .fold(work.bytes, |bytes, (_, size)| bytes.saturating_add(*size));
    work.env_files = env.into_iter().map(|(path, _)| path).collect();

    work.warnings = warnings(ask.others, &listing, &outside);
    work.programs = checkout
        .programs
        .iter()
        .map(|programs| WorkPrograms {
            there: false,
            settings: programs.settings.clone(),
            token: programs.token.clone(),
        })
        .collect();
    let tracked = reader.tracked()?;
    let names = tracked.iter().map(|(_, name)| name);
    let (twins, odd_name) = awkward(names.chain(listing.files.keys()));
    Ok(WorkLook {
        work,
        head: head.to_owned(),
        branch: git.branch()?,
        history: history(checkout)?,
        twins,
        odd_name,
        boxed: ask.boxed,
    })
}

/// What to know before the work goes, each kind with the first few names,
/// since nothing stays behind without a word.
fn warnings(others: u32, listing: &Listing, outside: &[&Name]) -> Vec<WorkWarning> {
    let few = |names: &mut dyn Iterator<Item = &Name>| {
        names.take(MAX_NAMES).map(Name::text).collect::<Vec<_>>()
    };
    let mut found = Vec::new();
    if others > 0 {
        found.push(WorkWarning::SharedFolder { agents: others });
    }
    if !listing.repos.is_empty() {
        let names = few(&mut listing.repos.iter());
        let names = names
            .iter()
            .map(|name| name.trim_end_matches('/').to_owned());
        found.push(WorkWarning::InnerRepos {
            count: count(listing.repos.len()),
            names: names.collect(),
        });
    }
    if !outside.is_empty() {
        found.push(WorkWarning::OutsideLinks {
            count: count(outside.len()),
            names: few(&mut outside.iter().copied()),
        });
    }
    if !listing.overlooked.is_empty() {
        found.push(WorkWarning::Overlooked {
            count: count(listing.overlooked.len()),
            names: few(&mut listing.overlooked.iter()),
        });
    }
    if listing.no_new {
        found.push(WorkWarning::NoNewFiles);
    }
    found
}

/// Which of the `ignored` files go along, each with its size.
pub(super) fn env_files(
    ignored: &[Name],
    root: &Path,
    kept: &ProjectWorktrees,
) -> Vec<(String, u64)> {
    ignored
        .iter()
        .filter_map(|name| {
            // Its name has to be text to be named at the other end.
            let path = std::str::from_utf8(&name.0).ok()?;
            match kind_of(&name.under(root)) {
                Kind::File { bytes, .. } if bytes <= MAX_COPIED && kept.copies(path) => {
                    Some((path.to_owned(), bytes))
                }
                _ => None,
            }
        })
        .take(MAX_ENV_FILES)
        .collect()
}

/// The first few names for the card, the ones that look like keys first,
/// since those are what an agent misses.
fn keys_first(names: &[&Name]) -> Vec<String> {
    let env = ProjectWorktrees::default();
    let mut names: Vec<String> = names.iter().map(|name| name.text()).collect();
    names.sort_by_key(|name| !env.copies(name));
    names.truncate(MAX_NAMES);
    names
}

/// How many bytes the objects of a range of commits take, or none when an
/// older git can't say.
fn size_of(checkout: &Checkout, range: &[&str], theirs: &[u8]) -> u64 {
    let git = &checkout.git;
    let args = ["rev-list", "--objects", "--disk-usage"];
    let command = git.command(args.iter().chain(range));
    git.must(command, Some(theirs.to_vec()))
        .ok()
        .and_then(|printed| String::from_utf8_lossy(&printed).trim().parse().ok())
        .unwrap_or(0)
}

/// Whether the link `name` to `target` leads out of the checkout, read as
/// text.
fn leads_out(name: &Name, target: &Path) -> bool {
    let mut parent: Vec<String> = name.text().split('/').map(str::to_owned).collect();
    parent.pop();
    !name::link_stays_inside(&parent, &target.to_string_lossy(), |_| false)
}

/// Two names that differ only in case, and a name Windows can't have.
pub(super) fn awkward<'a>(
    names: impl Iterator<Item = &'a Name>,
) -> (Option<(String, String)>, Option<String>) {
    let mut seen: HashMap<String, String> = HashMap::new();
    let mut twins = None;
    let mut odd = None;
    for path in names.map(Name::text) {
        if odd.is_none() && path.split('/').any(odd_on_windows) {
            odd = Some(path.clone());
        }
        if twins.is_none() {
            let folded: String = name::nfc(&path.to_lowercase());
            match seen.insert(folded, path.clone()) {
                Some(first) if first != path => twins = Some((first, path)),
                _ => {}
            }
        }
    }
    (twins, odd)
}

/// Whether Windows refuses a file by this name.
fn odd_on_windows(part: &str) -> bool {
    part.ends_with([' ', '.'])
        || part
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '\\' | '|' | '?' | '*'))
        || is_device_name(part)
}

/// The commits the work builds on, for the other device to say which it
/// has: where the branch left the remotes, then its own history from the
/// last commit back, ever further apart.
fn history(checkout: &Checkout) -> Result<Vec<String>, String> {
    let git = &checkout.git;
    let left = git.lines(["rev-list", "--boundary", "HEAD", "--not", "--remotes"])?;
    let mut found: Vec<String> = left
        .iter()
        .filter_map(|line| line.strip_prefix('-'))
        .take(MAX_LEFT)
        .map(str::to_owned)
        .collect();
    let line = git.lines(["rev-list", "--first-parent", "HEAD"])?;
    let mut at = 0;
    while at < line.len() && found.len() < MAX_HISTORY - 1 {
        found.push(line[at].clone());
        at = if at < NAMED_COMMITS {
            at + 1
        } else {
            at + at / 4
        };
    }
    found.extend(line.last().cloned());
    let mut seen = BTreeSet::new();
    found.retain(|id| seen.insert(id.clone()));
    Ok(found)
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}
