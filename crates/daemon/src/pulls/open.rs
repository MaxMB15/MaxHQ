// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Opening a PR as you. The steps are the same on every forge and live in
//! [`open`]: the branches have to be in the repository itself, a PR that's
//! open for the branch already is the answer rather than an error, and
//! each refusal says why in words. A forge's source gives the few requests
//! the steps are made of, as [`Opening`].
//!
//! The app sends a request again after a lost connection, so [`Presses`]
//! keeps what each one came to and opens one PR at a time.

use std::future::Future;
use std::sync::{Mutex, PoisonError};

use futures::future::BoxFuture;
use maxhq_core::forge::{Forge, RepoRef};
use maxhq_protocol::ids::IdempotencyKey;
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::pulls::{NewPull, MAX_PULL_BODY, MAX_PULL_TITLE};
use tokio::sync::oneshot;

use crate::forge::ForgeError;
use crate::session::idem::{Keys, Outcome, Seen};

#[cfg(test)]
mod tests;

/// An open PR as [`open`] needs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    /// Its number.
    pub number: u64,
    /// Its page.
    pub url: String,
    /// The branch it goes into.
    pub base: String,
}

/// What [`open`] came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Opened {
    /// The PR's number.
    pub number: u64,
    /// Its page.
    pub url: String,
    /// Whether it was open already.
    pub existing: bool,
}

/// What opening a PR asks of a forge, each as you. Nothing here comes from
/// a cache, since the branch was often pushed a moment ago.
pub trait Opening: Sync {
    /// Whether the repository is a fork of another.
    fn is_fork(&self) -> BoxFuture<'_, Result<bool, ForgeError>>;

    /// Whether the repository has a branch of that name.
    fn has_branch<'a>(&'a self, branch: &'a str) -> BoxFuture<'a, Result<bool, ForgeError>>;

    /// The open PRs whose head is that branch of the repository itself, not
    /// of a fork.
    fn open_from<'a>(&'a self, head: &'a str) -> BoxFuture<'a, Result<Vec<Found>, ForgeError>>;

    /// Whether `head` has a commit `base` doesn't. A forge that refuses to
    /// open a PR without one says yes here and lets
    /// [`Opening::no_commits`] read its refusal.
    fn has_commits<'a>(
        &'a self,
        base: &'a str,
        head: &'a str,
    ) -> BoxFuture<'a, Result<bool, ForgeError>>;

    /// Whether `err`, from [`Opening::create`], says the branches have no
    /// commits between them.
    fn no_commits(&self, err: &ForgeError) -> bool;

    /// Opens the PR.
    fn create<'a>(&'a self, pull: &'a NewPull) -> BoxFuture<'a, Result<Found, ForgeError>>;
}

/// Opens `pull` in `repo`, or finds the one that's open for its branch.
pub async fn open(
    forge: &impl Opening,
    repo: &RepoRef,
    pull: &NewPull,
) -> Result<Opened, ForgeError> {
    check(repo, pull)?;
    let (fork, open, head, base) = tokio::join!(
        forge.is_fork(),
        forge.open_from(&pull.head),
        forge.has_branch(&pull.head),
        forge.has_branch(&pull.base),
    );
    match fork {
        Ok(false) => {}
        Ok(true) => return Err(said(fork_refusal(repo))),
        Err(ForgeError::Refused {
            status: 403 | 404, ..
        }) => return Err(said(out_of_reach(repo))),
        Err(err) => return Err(err),
    }
    if let Some(found) = pick(open?, pull) {
        return Ok(found.opened(true));
    }
    if !head? {
        return Err(said(format!(
            "The branch {} isn't on {repo} yet. Push it first, then open the {}.",
            pull.head,
            noun(repo)
        )));
    }
    if !base? {
        return Err(said(format!("{repo} has no branch named {}.", pull.base)));
    }
    if !forge.has_commits(&pull.base, &pull.head).await? {
        return Err(said(nothing_between(pull)));
    }
    let err = match forge.create(pull).await {
        Ok(found) => return Ok(found.opened(false)),
        Err(err) => err,
    };
    let status = match &err {
        ForgeError::Refused { status, .. } => Some(*status),
        _ => None,
    };
    match status {
        Some(403 | 404) => return Err(said(no_write(repo))),
        _ if forge.no_commits(&err) => return Err(said(nothing_between(pull))),
        _ => {}
    }
    // The forge refuses a second PR for the branch, and an answer that got
    // lost may have opened one, so what's open now decides. One the forge
    // refused over was someone else's, and one found after a lost answer
    // is ours, since none was open a moment ago.
    let open = forge.open_from(&pull.head).await.unwrap_or_default();
    match pick(open, pull) {
        Some(found) => Ok(found.opened(status.is_some_and(|status| status < 500))),
        None => Err(err),
    }
}

impl Found {
    fn opened(self, existing: bool) -> Opened {
        Opened {
            number: self.number,
            url: self.url,
            existing,
        }
    }
}

/// The PR that stands for `pull` among those open for its branch: the one
/// into the same base first.
fn pick(open: Vec<Found>, pull: &NewPull) -> Option<Found> {
    open.into_iter()
        .min_by_key(|found| (found.base != pull.base, found.number))
}

/// Refuses what no forge would open, before anything is asked.
fn check(repo: &RepoRef, pull: &NewPull) -> Result<(), ForgeError> {
    for branch in [&pull.head, &pull.base] {
        if !names_a_branch(branch) {
            return Err(said(format!("\"{branch}\" isn't the name of a branch.")));
        }
    }
    if pull.head == pull.base {
        return Err(said(format!(
            "A {} goes from one branch into another, and both are {} here.",
            noun(repo),
            pull.head
        )));
    }
    if pull.title.trim().is_empty() {
        return Err(said(format!("The {} needs a title.", noun(repo))));
    }
    // The room a title has shrinks by what the forge's title gains.
    let gains = sent_title(repo.forge(), pull).chars().count() - pull.title.chars().count();
    if pull.title.chars().count() + gains > MAX_PULL_TITLE {
        return Err(said(format!(
            "The title is too long. It may have {} characters.",
            MAX_PULL_TITLE - gains
        )));
    }
    if pull.body.chars().count() > MAX_PULL_BODY {
        return Err(said(format!(
            "The description is too long. It may have {MAX_PULL_BODY} characters."
        )));
    }
    Ok(())
}

/// Whether git would take `name` as a branch's. It goes into a request's
/// path, and GitHub reads `owner:branch` as a branch of someone's fork.
fn names_a_branch(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with(['-', '/'])
        && !name.ends_with(['/', '.'])
        && !name.contains("..")
        && !name.contains("//")
        && !name.contains("@{")
        && !name
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "~^:?*[\\".contains(c))
        && !name
            .split('/')
            .any(|part| part.starts_with('.') || part.ends_with(".lock"))
}

/// The title as `forge` gets it. GitLab has no field for a draft: an MR is
/// one while its title says so.
pub fn sent_title(forge: Forge, pull: &NewPull) -> String {
    let title = &pull.title;
    let start = title.trim_start().to_ascii_lowercase();
    let says = ["draft:", "[draft]", "(draft)"]
        .iter()
        .any(|mark| start.starts_with(mark));
    if forge == Forge::Gitlab && pull.draft && !says {
        format!("Draft: {title}")
    } else {
        title.clone()
    }
}

/// `text` as part of a path under a forge's API.
pub fn encoded(text: &str) -> String {
    url::form_urlencoded::byte_serialize(text.as_bytes()).collect()
}

/// What `repo`'s forge calls a PR.
fn noun(repo: &RepoRef) -> &'static str {
    match repo.forge() {
        Forge::Github => "pull request",
        Forge::Gitlab => "merge request",
    }
}

fn nothing_between(pull: &NewPull) -> String {
    format!(
        "{} has no commits that {} doesn't have, so there's nothing to open.",
        pull.head, pull.base
    )
}

fn fork_refusal(repo: &RepoRef) -> String {
    format!(
        "{repo} is a fork, and MaxHQ can't open a {} from a fork yet. Open it on {}.",
        noun(repo),
        repo.forge().name()
    )
}

fn out_of_reach(repo: &RepoRef) -> String {
    match repo.forge() {
        Forge::Github => format!(
            "Your GitHub sign-in can't reach {repo}. The GitHub App has to be installed on it."
        ),
        Forge::Gitlab => format!("Your sign-in to {} can't reach {repo}.", repo.host()),
    }
}

fn no_write(repo: &RepoRef) -> String {
    match repo.forge() {
        Forge::Github => {
            "You need write access on this repository to open a pull request.".to_owned()
        }
        Forge::Gitlab => {
            "You need the Developer role or more on this project to open a merge request."
                .to_owned()
        }
    }
}

/// A refusal in words.
fn said(reason: String) -> ForgeError {
    ForgeError::Failed(reason)
}

/// The requests to open a PR, by key.
pub struct Presses {
    keys: Mutex<Keys<oneshot::Sender<ActionOutcome>>>,
    /// Held while one opens, so two for a branch into different bases,
    /// which a forge would take, still find each other.
    one: tokio::sync::Mutex<()>,
}

impl Default for Presses {
    fn default() -> Self {
        Self {
            keys: Mutex::new(Keys::new()),
            one: tokio::sync::Mutex::new(()),
        }
    }
}

impl Presses {
    /// Runs `open` the first time `key` comes. A repeat waits for what that
    /// came to, or gets it at once when it's done.
    pub async fn answer(
        &self,
        key: IdempotencyKey,
        open: impl Future<Output = ActionOutcome>,
    ) -> ActionOutcome {
        let (told, wait) = oneshot::channel();
        let seen = self.keys().begin(key, told);
        match seen {
            Seen::New => {}
            Seen::Done(Outcome::Action(outcome)) => return outcome,
            Seen::Done(Outcome::Answer(_)) | Seen::Running => {
                return wait.await.unwrap_or_else(|_| ActionOutcome::Refused {
                    reason: "maxd stopped before it could say what came of that.".to_owned(),
                })
            }
        }
        let outcome = {
            let _one = self.one.lock().await;
            open.await
        };
        let waiting = self.keys().finish(key, Outcome::Action(outcome.clone()));
        for waiter in waiting {
            // The first of them is this call's own.
            let _ = waiter.send(outcome.clone());
        }
        outcome
    }

    fn keys(&self) -> std::sync::MutexGuard<'_, Keys<oneshot::Sender<ActionOutcome>>> {
        self.keys.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
