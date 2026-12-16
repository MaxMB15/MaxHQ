// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The app's PR requests: the list, the viewer's reads, and opening,
//! merging and approving as you. Reads go through the repository's forge's
//! [`PullSource`], so asking again soon costs nothing. A merge or an
//! approval drops what's cached for the PR before and after it, and a merge
//! is told as merged only once a reread says so.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::sync::LazyLock;

use maxhq_core::forge::RepoRef;
use maxhq_protocol::ids::{AgentId, ProjectId};
use maxhq_protocol::message::{ActionOutcome, ClientMessage};
use maxhq_protocol::pulls::{
    LinkSource, NewPull, PullAction, PullDetail, PullKey, PullLink, PullListState, PullSnapshot,
    PullState, PullSummary,
};
use maxhq_protocol::state::{Entity, EntityKey};

use super::open::Presses;
use super::source::{self, PullSource};
use crate::forge::{self, ForgeError};
use crate::hub::Hub;
use crate::secrets::UserToken;

/// The PRs opened here, by request.
static PRESSES: LazyLock<Presses> = LazyLock::new(Presses::default);

/// Answers one PR request from the app.
pub async fn handle(message: ClientMessage, hub: Hub) -> ActionOutcome {
    let Some(source) = source::here() else {
        return refused(&forge::no_reader());
    };
    let source = &*source;
    let links = links(&hub);
    let answered = match message {
        ClientMessage::ListPulls { project, state, .. } => {
            let Some(repo) = project_repo(&hub, project) else {
                return refused(&forge::not_a_repo());
            };
            list(source, &repo, state, &links)
                .await
                .map(|pulls| ActionOutcome::Pulls { pulls })
        }
        ClientMessage::ListBranches { project, .. } => match project_repo(&hub, project) {
            Some(repo) => branches(source, &repo).await,
            None => Err(forge::not_a_repo()),
        },
        ClientMessage::GetPull {
            repo, host, number, ..
        } => match RepoRef::at(host.as_deref(), &repo) {
            Some(repo) => {
                detail(source, &repo, number, &links)
                    .await
                    .map(|pull| ActionOutcome::Pull {
                        pull: Box::new(pull),
                    })
            }
            None => Err(forge::not_a_repo()),
        },
        ClientMessage::PullFiles {
            repo,
            host,
            number,
            page,
            ..
        } => match RepoRef::at(host.as_deref(), &repo) {
            Some(repo) => source
                .files(&repo, number, page)
                .await
                .map(|(files, more)| ActionOutcome::PullFiles { files, more }),
            None => Err(forge::not_a_repo()),
        },
        ClientMessage::PullComments {
            repo, host, number, ..
        } => match RepoRef::at(host.as_deref(), &repo) {
            Some(repo) => source
                .conversation(&repo, number)
                .await
                .map(|comments| ActionOutcome::PullComments { comments }),
            None => Err(forge::not_a_repo()),
        },
        ClientMessage::PullChecks {
            repo, host, number, ..
        } => match RepoRef::at(host.as_deref(), &repo) {
            Some(repo) => source
                .checks(&repo, number)
                .await
                .map(|(state, checks)| ActionOutcome::PullChecks { state, checks }),
            None => Err(forge::not_a_repo()),
        },
        ClientMessage::PullAction {
            repo,
            host,
            number,
            action,
            expect_sha,
            ..
        } => {
            let Some(repo) = RepoRef::at(host.as_deref(), &repo) else {
                return refused(&forge::not_a_repo());
            };
            let user = forge::you(&repo).await;
            return act(source, user, &repo, number, action, &expect_sha).await;
        }
        ClientMessage::OpenPull {
            key,
            repo,
            host,
            pull,
        } => {
            let Some(repo) = RepoRef::at(host.as_deref(), &repo) else {
                return refused(&forge::not_a_repo());
            };
            let opens = async {
                let user = forge::you_to_open(&repo).await;
                open(source, user, &repo, &pull).await
            };
            return PRESSES.answer(key, opens).await;
        }
        _ => return refused_in(crate::pulls::NOT_YET),
    };
    answered.unwrap_or_else(|err| refused(&err))
}

fn refused(err: &ForgeError) -> ActionOutcome {
    refused_in(&err.to_string())
}

fn refused_in(reason: &str) -> ActionOutcome {
    ActionOutcome::Refused {
        reason: reason.to_owned(),
    }
}

/// The repository of `project`, where it's on a forge.
fn project_repo(hub: &Hub, project: ProjectId) -> Option<RepoRef> {
    hub.get(&EntityKey::Project(project))
        .and_then(|entity| match entity {
            Entity::Project(project) => project.repo,
            _ => None,
        })
        .as_deref()
        .and_then(RepoRef::parse)
}

/// Every PR linked to an agent on this device, and the agent.
fn links(hub: &Hub) -> Vec<(AgentId, PullLink)> {
    hub.pick(|entity| match entity {
        Entity::Agent(agent) => Some((agent.id, agent.pulls.clone())),
        _ => None,
    })
    .into_iter()
    .flat_map(|(agent, pulls)| pulls.into_iter().map(move |link| (agent, link)))
    .filter(|(_, link)| link.source != LinkSource::Dismissed)
    .collect()
}

/// Whether `key` is PR `number` in `repo`.
fn is(key: &PullKey, repo: &RepoRef, number: u64) -> bool {
    key.number == number && maxhq_core::pulls::in_repo(key, repo)
}

/// The agents PR `number` in `repo` is linked to, and the snapshot the
/// watcher read of it last.
fn linked<'a>(
    links: &'a [(AgentId, PullLink)],
    repo: &RepoRef,
    number: u64,
) -> (Vec<AgentId>, Option<&'a PullSnapshot>) {
    let mut agents = Vec::new();
    let mut snapshot = None;
    for (agent, link) in links.iter().filter(|(_, link)| is(&link.key, repo, number)) {
        if !agents.contains(agent) {
            agents.push(*agent);
        }
        snapshot = snapshot.or(link.snapshot.as_ref());
    }
    (agents, snapshot)
}

/// The repository's open PRs, newest change first, each with its checks
/// and reviews, or the closed and merged ones linked to agents here.
pub async fn list(
    source: &dyn PullSource,
    repo: &RepoRef,
    state: PullListState,
    links: &[(AgentId, PullLink)],
) -> Result<Vec<PullSummary>, ForgeError> {
    if state == PullListState::Closed {
        // The open list is all the forge is read for. Closed PRs are the
        // ones the watcher saw close.
        let mut seen: HashMap<u64, PullSummary> = HashMap::new();
        for (_, link) in links {
            let Some(snapshot) = &link.snapshot else {
                continue;
            };
            if snapshot.state == PullState::Open
                || !is(&link.key, repo, link.key.number)
                || seen.contains_key(&link.key.number)
            {
                continue;
            }
            let (agents, _) = linked(links, repo, link.key.number);
            let summary = PullSummary {
                key: link.key.clone(),
                pull: snapshot.clone(),
                agents,
            };
            seen.insert(link.key.number, summary);
        }
        let mut closed: Vec<PullSummary> = seen.into_values().collect();
        closed.sort_by_key(|summary| Reverse(summary.pull.updated_at));
        return Ok(closed);
    }
    let rows = source.summaries(repo).await?;
    Ok(rows
        .into_iter()
        .map(|(number, mut snapshot)| {
            // A list leaves out what merges and the line counts, so they
            // come from what the watcher read, where it read the PR.
            let (agents, seen) = linked(links, repo, number);
            if let Some(seen) = seen.filter(|seen| seen.head_sha == snapshot.head_sha) {
                snapshot.mergeable = seen.mergeable;
                snapshot.additions = seen.additions;
                snapshot.deletions = seen.deletions;
            }
            PullSummary {
                key: maxhq_core::pulls::key_in(repo, number),
                pull: snapshot,
                agents,
            }
        })
        .collect())
}

/// A PR for the viewer, with the agents here it's linked to.
pub async fn detail(
    source: &dyn PullSource,
    repo: &RepoRef,
    number: u64,
    links: &[(AgentId, PullLink)],
) -> Result<PullDetail, ForgeError> {
    let (agents, seen) = linked(links, repo, number);
    let mut detail = source.detail(repo, number, seen).await?;
    detail.summary.agents = agents;
    Ok(detail)
}

/// The repository's branches, for the new-agent form, and its default
/// branch where its settings can be read.
pub async fn branches(
    source: &dyn PullSource,
    repo: &RepoRef,
) -> Result<ActionOutcome, ForgeError> {
    let (branches, default_branch) = source.branches(repo).await?;
    Ok(ActionOutcome::Branches {
        branches,
        default_branch,
    })
}

/// Merges or approves a PR as `user`, with what's cached for it dropped
/// before and after, whatever came of it.
pub async fn act(
    source: &dyn PullSource,
    user: Result<UserToken, ForgeError>,
    repo: &RepoRef,
    number: u64,
    action: PullAction,
    expect_sha: &str,
) -> ActionOutcome {
    let user = match user {
        Ok(user) => user,
        Err(err) => return refused(&err),
    };
    source.forget(repo, Some(number));
    let acted = match action {
        PullAction::Merge { method } => source
            .merge(&user, repo, number, method, expect_sha)
            .await
            .map(|()| Acted::Merged),
        PullAction::Approve => source
            .approve(&user, repo, number, expect_sha)
            .await
            .map(|()| Acted::Approved),
    };
    source.forget(repo, Some(number));
    match acted {
        Ok(Acted::Merged) => {
            // A merge the forge took can still wait in a merge queue, so
            // only a reread that says merged tells it as merged.
            let merged = source.merged(repo, number).await;
            ActionOutcome::PullMerged { queued: !merged }
        }
        Ok(Acted::Approved) => ActionOutcome::Done,
        Err(err) => refused(&err),
    }
}

/// Opens a PR as `user`, with what's cached of the repository's list
/// dropped before it's answered.
pub async fn open(
    source: &dyn PullSource,
    user: Result<UserToken, ForgeError>,
    repo: &RepoRef,
    pull: &NewPull,
) -> ActionOutcome {
    let user = match user {
        Ok(user) => user,
        Err(err) => return refused(&err),
    };
    let opened = source.open(&user, repo, pull).await;
    source.forget(repo, opened.as_ref().ok().map(|opened| opened.number));
    match opened {
        Ok(opened) => ActionOutcome::PullOpened {
            pull: maxhq_core::pulls::key_in(repo, opened.number),
            url: opened.url,
            existing: opened.existing,
        },
        Err(err) => refused(&err),
    }
}

/// What a merge or an approval came to.
enum Acted {
    Merged,
    Approved,
}

#[cfg(test)]
mod tests;
