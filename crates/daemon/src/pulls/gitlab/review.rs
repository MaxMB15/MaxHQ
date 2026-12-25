// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Sending a review to GitLab, which has no one request for all of it.
//!
//! Each comment is a draft first, which only you see. Then comes the
//! verdict, which is what GitLab turns down most, and then one request
//! publishes the drafts. A refusal up to the verdict takes the drafts back
//! and leaves nothing. Past it, or where GitLab stops answering,
//! [`HALVES`] remembers what went out, so sending the same review again
//! sends only what's missing. That's gone once `maxd` restarts, and another
//! device never had it, which [`CANT_TELL`] says.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use maxhq_protocol::pulls::{PullSide, PullSpot, ReviewLine};

use super::*;

/// Why an approval GitLab turned down didn't happen.
const NO_APPROVE: &str = "GitLab didn't let you approve this MR. You may have approved it already, or the project doesn't let you.";
/// Why GitLab turned down a review.
pub(super) const NOT_A_REVIEWER: &str = "GitLab takes a request for changes only from a reviewer of the MR. Add yourself as one there first.";
const NO_REQUESTS: &str = "This GitLab is too old to ask for changes from here. Ask on its page.";
pub(super) const LINE_GONE: &str = "One of the lines you commented on isn't in the MR's diff anymore. Reload its files, then send your review again.";
/// Why a review with comments waits for drafts you wrote on GitLab: one
/// request publishes them all.
pub(super) const OTHER_DRAFTS: &str = "You have draft comments of your own on this MR, and GitLab would publish them with this review. Publish or delete them on GitLab first, then send it again.";
/// What's said when GitLab stopped answering and nobody can tell what went.
pub(super) const CANT_TELL: &str = "GitLab stopped answering, so MaxHQ can't tell whether your comments went out. Look on GitLab before you send the review again. This device remembers what it sent and leaves that out, but only until maxd restarts.";

/// Asks for changes on an MR.
const REQUEST_CHANGES: &str = "mutation($path: ID!, $iid: String!) { mergeRequestRequestChanges(input: {projectPath: $path, iid: $iid}) { errors } }";
/// The most pages of a diff read to place a review's comments.
const PLACED_PAGES: u32 = 20;
/// Drafts per page.
const DRAFTS_PAGE: usize = 100;

/// The review someone sends: the MR's repository and number, their login
/// and the commit.
type Key = (String, u64, String, String);

/// What became of a review that stopped halfway.
#[derive(Clone, Debug, Default, PartialEq)]
struct Half {
    /// The verdict GitLab took.
    verdict: Option<ReviewAsk>,
    /// The comments that are out.
    out: Vec<Value>,
    /// The drafts GitLab was asked to publish, with what each says. One
    /// that's gone since is out.
    asked: Vec<(u64, Value)>,
    /// Drafts that couldn't be taken back.
    stray: Vec<u64>,
}

/// The reviews that stopped halfway, until they went or `maxd` ends.
static HALVES: LazyLock<Mutex<HashMap<Key, Half>>> = LazyLock::new(Mutex::default);

fn halves() -> MutexGuard<'static, HashMap<Key, Half>> {
    HALVES.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<S> Gitlab<S>
where
    S: std::ops::Deref + Send + Sync,
    S::Target: GitlabReads,
{
    /// Sends `review` of MR `number` at `sha` as `user`, or what's missing
    /// of it after a try that stopped halfway. `approved` says that `user`
    /// approves the MR already, which GitLab doesn't take twice.
    pub(super) async fn send_review(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        review: ReviewOf<'_>,
        sha: &str,
        approved: bool,
    ) -> Result<(), ForgeError> {
        let places = self.places(user, repo, number, review.lines).await?;
        let mut notes: Vec<Value> = review
            .lines
            .iter()
            .zip(places)
            .map(|(line, place)| json!({ "note": line.body, "position": place }))
            .collect();
        if !review.body.trim().is_empty() {
            notes.push(json!({ "note": review.body }));
        }
        let login = user.login.to_ascii_lowercase();
        let key = (repo.id(), number, login, sha.to_owned());
        let mut half = halves().remove(&key).unwrap_or_default();
        if approved && !notes.is_empty() {
            half.verdict.get_or_insert(ReviewAsk::Approve);
        }
        let sent = self
            .send_missing(user, repo, number, review.verdict, sha, notes, &mut half)
            .await;
        if sent.is_err() && half != Half::default() {
            halves().insert(key, half);
        }
        sent
    }

    /// Sends the `verdict` and those of `notes` that `half` doesn't say are
    /// out, and keeps up `half` on the way.
    #[allow(clippy::too_many_arguments)]
    async fn send_missing(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        verdict: ReviewAsk,
        sha: &str,
        mut notes: Vec<Value>,
        half: &mut Half,
    ) -> Result<(), ForgeError> {
        if !notes.is_empty() || *half != Half::default() {
            let mut waiting = self.drafts(user, repo, number).await?;
            for (id, note) in std::mem::take(&mut half.asked) {
                if waiting.contains(&id) {
                    half.stray.push(id);
                } else {
                    half.out.push(note);
                }
            }
            let stray = std::mem::take(&mut half.stray);
            waiting.retain(|id| !stray.contains(id));
            self.take_back(user, repo, number, stray, half).await;
            notes.retain(|note| !half.out.contains(note));
            let settled = waiting.is_empty() && half.stray.is_empty();
            if !(notes.is_empty() || settled) {
                return Err(said(OTHER_DRAFTS));
            }
        }

        let mut drafts = Vec::new();
        for note in notes {
            let made = self
                .on_mr(
                    user,
                    repo,
                    number,
                    Method::POST,
                    "/draft_notes",
                    note.clone(),
                )
                .await
                .and_then(|draft| draft["id"].as_u64().ok_or(GitlabError::BadReply));
            match made {
                Ok(id) => drafts.push((id, note)),
                Err(err) => {
                    self.take_back(user, repo, number, ids(&drafts), half).await;
                    return Err(err.into());
                }
            }
        }
        if half.verdict != Some(verdict) {
            if let Err(err) = self.give_verdict(user, repo, number, verdict, sha).await {
                self.take_back(user, repo, number, ids(&drafts), half).await;
                return Err(err);
            }
            half.verdict = (verdict != ReviewAsk::Comment).then_some(verdict);
        }
        if drafts.is_empty() {
            return Ok(());
        }

        let mine = ids(&drafts);
        half.asked = drafts;
        // Only a GitLab from 19.7 on reads which ones, and any other
        // publishes every draft, so none of yours may be among them.
        let body = json!({ "ids": mine });
        let path = "/draft_notes/bulk_publish";
        let Err(err) = self
            .on_mr(user, repo, number, Method::POST, path, body)
            .await
        else {
            return Ok(());
        };
        // It may have published them all the same, as when only its answer
        // got lost.
        let Ok(waiting) = self.drafts(user, repo, number).await else {
            return Err(said(CANT_TELL));
        };
        if !mine.iter().any(|id| waiting.contains(id)) {
            return Ok(());
        }
        Err(said(&match half.verdict {
            Some(ReviewAsk::Approve) => format!(
                "GitLab took your approval, but not your comments: {err}. Send the review again, and only the comments go."
            ),
            Some(_) => format!(
                "GitLab took your request for changes, but not your comments: {err}. Send the review again, and only the comments go."
            ),
            None => format!("GitLab didn't publish your comments: {err}. Send them again."),
        }))
    }

    /// The IDs of `user`'s drafts on an MR. GitLab shows nobody else's.
    async fn drafts(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
    ) -> Result<Vec<u64>, ForgeError> {
        let mut drafts = Vec::new();
        for page in 1.. {
            let path = format!("/draft_notes?page={page}&per_page={DRAFTS_PAGE}");
            let read = self
                .on_mr(user, repo, number, Method::GET, &path, Value::Null)
                .await?;
            let read = list(&read);
            drafts.extend(read.iter().filter_map(|draft| draft["id"].as_u64()));
            if read.len() < DRAFTS_PAGE {
                break;
            }
        }
        Ok(drafts)
    }

    /// Takes back drafts nobody saw. `half` remembers the ones that stay,
    /// for the next try.
    async fn take_back(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        drafts: Vec<u64>,
        half: &mut Half,
    ) {
        for id in drafts {
            let path = format!("/draft_notes/{id}");
            let gone = self
                .on_mr(user, repo, number, Method::DELETE, &path, Value::Null)
                .await;
            if !matches!(gone, Ok(_) | Err(GitlabError::Refused { status: 404, .. })) {
                half.stray.push(id);
            }
        }
    }

    /// Where each of `lines` sits in the MR's diff, as GitLab names a place.
    async fn places(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        lines: &[ReviewLine],
    ) -> Result<Vec<Value>, ForgeError> {
        if lines.is_empty() {
            return Ok(Vec::new());
        }
        let mr = self
            .on_mr(user, repo, number, Method::GET, "", Value::Null)
            .await?;
        let mut files: Vec<Value> = Vec::new();
        for page in 1..=PLACED_PAGES {
            let path = diffs_path(repo, number, page);
            let read = self.0.get(repo, path, DETAIL_FRESH).await?;
            files.extend(list(&read).iter().cloned());
            let found = |line: &ReviewLine| files.iter().any(|file| is_file(file, &line.path));
            if list(&read).len() < FILES_PAGE || lines.iter().all(found) {
                break;
            }
        }
        let place = |line: &ReviewLine| {
            let file = files.iter().find(|file| is_file(file, &line.path))?;
            let (old, new) = line_numbers(file["diff"].as_str()?, line.end)?;
            let mut place = json!({
                "position_type": "text",
                "base_sha": mr["diff_refs"]["base_sha"],
                "start_sha": mr["diff_refs"]["start_sha"],
                "head_sha": mr["diff_refs"]["head_sha"],
                "old_path": file["old_path"],
                "new_path": file["new_path"],
            });
            if let Some(old) = old {
                place["old_line"] = json!(old);
            }
            if let Some(new) = new {
                place["new_line"] = json!(new);
            }
            Some(place)
        };
        lines
            .iter()
            .map(|line| place(line).ok_or_else(|| said(LINE_GONE)))
            .collect()
    }

    /// Says what a review says of the MR itself.
    async fn give_verdict(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        verdict: ReviewAsk,
        sha: &str,
    ) -> Result<(), ForgeError> {
        match verdict {
            ReviewAsk::Comment => Ok(()),
            ReviewAsk::Approve => {
                let body = json!({ "sha": sha });
                match self
                    .on_mr(user, repo, number, Method::POST, "/approve", body)
                    .await
                {
                    Err(GitlabError::Refused { status: 409, .. }) => Err(said(MOVED_APPROVE)),
                    Err(GitlabError::Refused {
                        status: 401 | 403, ..
                    }) => Err(said(NO_APPROVE)),
                    done => Ok(done.map(drop)?),
                }
            }
            ReviewAsk::RequestChanges => {
                let variables = json!({ "path": repo.path(), "iid": number.to_string() });
                let asked = self.0.mutate(user, repo, REQUEST_CHANGES, variables).await;
                let reply = match asked {
                    Err(GitlabError::Refused { message, .. })
                        if message.contains("doesn't exist") =>
                    {
                        return Err(said(NO_REQUESTS));
                    }
                    asked => asked?,
                };
                match reply["mergeRequestRequestChanges"]["errors"][0].as_str() {
                    Some(why) if why.contains("eviewer") => Err(said(NOT_A_REVIEWER)),
                    Some(why) => Err(said(&format!("GitLab refused: {why}"))),
                    None => Ok(()),
                }
            }
        }
    }
}

fn ids(drafts: &[(u64, Value)]) -> Vec<u64> {
    drafts.iter().map(|(id, _)| *id).collect()
}

/// Whether a changed file is at `path`, which one that's gone had before.
fn is_file(file: &Value, path: &str) -> bool {
    file["new_path"] == path || file["old_path"] == path
}

/// The numbers the line at `spot` has in the file before and after, as
/// GitLab names a line of a diff: a line that's in both by both.
pub(super) fn line_numbers(patch: &str, spot: PullSpot) -> Option<(Option<u32>, Option<u32>)> {
    let start = |part: &str| part.split([',', ' ']).next()?.parse::<u32>().ok();
    let mut at: Option<(u32, u32)> = None;
    for text in patch.lines() {
        if let Some(hunk) = text.strip_prefix("@@ -") {
            let (before, after) = hunk.split_once(" +")?;
            at = Some((start(before)?, start(after)?));
            continue;
        }
        let Some((old, new)) = at.as_mut() else {
            continue;
        };
        let here = match text.as_bytes().first() {
            Some(b'\\') => continue,
            Some(b'+') => (None, Some(*new)),
            Some(b'-') => (Some(*old), None),
            _ => (Some(*old), Some(*new)),
        };
        let found = match spot.side {
            PullSide::Old => here.0,
            PullSide::New => here.1,
        };
        if found == Some(spot.line) {
            return Some(here);
        }
        *old += u32::from(here.0.is_some());
        *new += u32::from(here.1.is_some());
    }
    None
}
