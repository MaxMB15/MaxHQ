// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Taking an agent back to one of your messages, worked out from its
//! timeline: whether it can go back there and how, which items go, and
//! what it did since that going back doesn't undo.
//!
//! What it did comes from its own items. A commit is found by the command
//! that made it and what git printed, so one a script made is missed, and
//! what a command did to another service can't be told at all.

use std::collections::{HashMap, HashSet};

use maxhq_protocol::rewind::{
    RewindFilesStay, RewindList, RewindSession, RewindStays, RewindUnderWay,
};
use maxhq_protocol::timeline::{
    Delivery, FileOp, ItemBody, ItemId, ItemStatus, TimelineItem, TurnId,
};

use serde::{Deserialize, Serialize};

use crate::excerpt::one_line;
use crate::tools::{Tool, SERVER};
use crate::{handoff, pulls};

/// How the ID of the line where an agent went back starts.
pub const MARKER: &str = "maxhq-rewind-";

/// The most files the line that the agent reads names.
const MAX_NAMED: usize = 20;

/// The longest line that says what one thing was.
const MAX_LINE: usize = 200;

/// The refusal for a turn the timeline doesn't have.
const NO_TURN: &str = "MaxHQ doesn't have that message any more. Go back to a newer one.";

/// The refusal for a turn no message started, such as one that compacted
/// the conversation.
const NO_MESSAGE: &str = "No message started that turn. Go back to one of your messages.";

/// The refusal for a message that joined a running turn.
pub const STEERED: &str = "That message joined a turn that was already running. Go back to the \
                           message that started the turn.";

/// The refusal for a message still in the queue.
const NOT_SENT: &str = "That message hasn't gone to the agent yet.";

/// The refusal for a message from before a move to another vendor.
const BEFORE_MOVE: &str = "The agent moved to another vendor after that message, so it can't go \
                           back there. Fork it from a reply there instead, or go back to a newer \
                           message.";

/// The refusal for a message from before a fresh session.
const BEFORE_FRESH: &str = "A task started a fresh session after that message, so the agent \
                            can't go back there. Go back to a newer message.";

/// The refusal for undoing a rewind that's undone, or never was.
pub const NOTHING_TO_UNDO: &str = "There's nothing to undo. The agent wasn't taken back.";

/// The refusal for undoing a rewind after the agent went on from it.
pub const WROTE_SINCE: &str = "A message went to the agent since, so this can't be undone any \
                               more. Open what was here before as a new agent instead.";

/// A message an agent can go back to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Point {
    /// Where its turn starts in the timeline. Everything from here on goes.
    pub at: usize,
    /// Where the message is.
    pub message: usize,
    /// What the agent still has of the conversation before it.
    pub session: RewindSession,
    /// The last turn it keeps, when its session has one.
    pub last: Option<TurnId>,
}

/// The message that started `turn` in `items`, or why the agent can't go
/// back to it. `copies` says whether the agent's CLI can copy its session
/// up to a turn.
pub fn point(items: &[TimelineItem], turn: &TurnId, copies: bool) -> Result<Point, &'static str> {
    let of_turn = |item: &TimelineItem| item.parent.is_none() && item.turn.as_ref() == Some(turn);
    // An ACP agent's turns once had the same IDs in each of its sessions, so
    // the one it runs now comes first.
    let now = items
        .iter()
        .rposition(starts_session)
        .map_or(0, |found| found + 1);
    let at = (now..items.len())
        .chain(0..now)
        .find(|at| of_turn(&items[*at]))
        .ok_or(NO_TURN)?;
    let message = items[at..]
        .iter()
        .position(|item| of_turn(item) && matches!(item.body, ItemBody::UserMessage { .. }))
        .map(|found| at + found)
        .ok_or(NO_MESSAGE)?;
    match &items[message].body {
        ItemBody::UserMessage {
            delivery: Delivery::Sent,
            ..
        } if items[message].status != ItemStatus::Pending => {}
        ItemBody::UserMessage {
            delivery: Delivery::Steer,
            ..
        } => return Err(STEERED),
        _ => return Err(NOT_SENT),
    }
    if let Some(reason) = items[message..].iter().find_map(left_behind) {
        return Err(reason);
    }
    // The CLI's session holds only what came after it last started anew.
    let from = items[..at]
        .iter()
        .rposition(starts_anew)
        .map_or(0, |found| found + 1);
    let last = items[from..at]
        .iter()
        .rev()
        .filter(|item| item.parent.is_none())
        .find_map(|item| item.turn.clone());
    let session = if copies && last.is_some() {
        RewindSession::Copy
    } else if handoff::carries(&items[..at]) {
        RewindSession::Summary
    } else {
        RewindSession::Fresh
    };
    Ok(Point {
        at,
        message,
        session,
        last,
    })
}

/// Why an agent can't go back past `item`, if it can't: the session it ran
/// before there is another CLI's, or was left for a task.
fn left_behind(item: &TimelineItem) -> Option<&'static str> {
    match item.body {
        ItemBody::Handoff { .. } if item.status != ItemStatus::Canceled => Some(BEFORE_MOVE),
        ItemBody::NewSession => Some(BEFORE_FRESH),
        _ => None,
    }
}

/// Whether the agent's CLI started another session at `item`.
fn starts_session(item: &TimelineItem) -> bool {
    starts_anew(item)
        || matches!(item.body, ItemBody::Rewind { session, .. } if session != RewindSession::Copy)
}

/// Whether the agent's CLI started a session of its own at `item`, which
/// has nothing from before it.
fn starts_anew(item: &TimelineItem) -> bool {
    left_behind(item).is_some()
}

/// The timeline of an agent that goes back to `point`: the items it keeps,
/// and every item from the point on, as they were. It keeps what comes
/// before the point, with nothing in it still running, since what ran there
/// is the old session's. It also keeps two kinds of item from after it:
/// what an earlier turn said while the message waited in the queue, and
/// your own commands that still run, so you can stop them.
pub fn split(
    mut items: Vec<TimelineItem>,
    point: &Point,
) -> (Vec<TimelineItem>, Vec<TimelineItem>) {
    let gone = items.split_off(point.at);
    let mut turns: HashSet<TurnId> = items.iter().filter_map(|item| item.turn.clone()).collect();
    if let Some(turn) = gone.first().and_then(|item| item.turn.as_ref()) {
        // An older session of an ACP agent can have a turn by the same ID.
        turns.remove(turn);
    }
    let stays = |item: &&TimelineItem| {
        item.turn.as_ref().is_some_and(|turn| turns.contains(turn))
            || (is_yours(item) && is_open(item))
    };
    let late: Vec<TimelineItem> = gone.iter().filter(stays).cloned().collect();
    let kept = items.into_iter().chain(late).map(closed).collect();
    (kept, gone)
}

/// The conversation an agent left at `marker`, from `now`, its timeline
/// since, and `gone`, the items that went. An item it kept from after that
/// point goes back to its own place, as it is now.
pub fn joined(
    mut now: Vec<TimelineItem>,
    marker: &ItemId,
    gone: Vec<TimelineItem>,
) -> Vec<TimelineItem> {
    let at = now.iter().position(|item| item.id == *marker);
    now.truncate(at.unwrap_or(0));
    let went: HashSet<ItemId> = gone.iter().map(|item| item.id.clone()).collect();
    let (moved, mut whole): (Vec<_>, Vec<_>) =
        now.into_iter().partition(|item| went.contains(&item.id));
    let mut moved: HashMap<ItemId, TimelineItem> = moved
        .into_iter()
        .map(|item| (item.id.clone(), item))
        .collect();
    whole.extend(
        gone.into_iter()
            .map(|item| moved.remove(&item.id).unwrap_or(item)),
    );
    whole
}

/// What's on the timeline after `marker`, or why going back can't be undone
/// any more: a message went since, or a turn ran.
pub fn since(now: &[TimelineItem], marker: &ItemId) -> Result<Vec<TimelineItem>, &'static str> {
    let at = now
        .iter()
        .position(|item| item.id == *marker)
        .ok_or(NOTHING_TO_UNDO)?;
    let after = &now[at + 1..];
    let went = |item: &TimelineItem| {
        item.turn.is_some()
            || (matches!(item.body, ItemBody::UserMessage { .. })
                && item.status != ItemStatus::Canceled)
    };
    if after.iter().any(went) {
        return Err(WROTE_SINCE);
    }
    Ok(after.to_vec())
}

/// Whether an item runs or waits.
pub fn is_open(item: &TimelineItem) -> bool {
    matches!(
        item.status,
        ItemStatus::Pending | ItemStatus::Running | ItemStatus::Waiting
    )
}

/// Whether an item is a command you ran, which no session of the agent
/// holds.
fn is_yours(item: &TimelineItem) -> bool {
    matches!(
        item.body,
        ItemBody::UserRun { .. } | ItemBody::UserSession { .. }
    )
}

/// `item` with nothing in it still under way, for an agent whose session no
/// longer runs it. Your own commands go on.
pub fn closed(mut item: TimelineItem) -> TimelineItem {
    match &mut item.body {
        ItemBody::LimitWait { auto_resume, .. } => *auto_resume = false,
        ItemBody::AssistantMessage { streaming, .. }
        | ItemBody::Reasoning { streaming, .. }
        | ItemBody::Plan { streaming, .. } => *streaming = false,
        _ => {}
    }
    if is_open(&item) && !is_yours(&item) {
        item.status = ItemStatus::Interrupted;
    }
    item
}

/// Some files by name: the first few, and how many more.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Named {
    names: Vec<String>,
    more: usize,
}

impl Named {
    /// Adds a file.
    pub fn add(&mut self, path: &str) {
        if self.names.len() < MAX_NAMED {
            self.names.push(one_line(path, MAX_LINE));
        } else {
            self.more += 1;
        }
    }

    /// Adds those of `other` after these.
    pub fn join(&mut self, other: &Self) {
        other.names.iter().for_each(|name| self.add(name));
        self.more += other.more;
    }

    fn is_empty(&self) -> bool {
        self.names.is_empty()
    }
}

impl std::fmt::Display for Named {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.names.join(", "))?;
        match self.more {
            0 => Ok(()),
            more => write!(f, " and {more} more"),
        }
    }
}

/// What became of the files when an agent went back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FilesNote {
    /// None went back.
    Stay,
    /// This many are as they were then, and these have what changed since.
    Back(u32, Named),
    /// `maxd` stopped while they went back.
    CutShort,
}

/// What the agent reads with your next message after it went back, with how
/// many commits it made since that message that are still there.
pub fn note(commits: u32, files: &FilesNote) -> String {
    let there = match commits {
        0 => None,
        1 => Some("the commit you made after it is still there".to_owned()),
        count => Some(format!(
            "the {count} commits you made after it are still there"
        )),
    };
    let and = |said: &str| {
        let there = there.as_ref().map(|there| format!(", and {there}"));
        format!("{said}{}.", there.unwrap_or_default())
    };
    let files = match files {
        FilesNote::Stay => and(", but the files weren't put back"),
        FilesNote::CutShort => and(
            ". MaxHQ stopped while it put the files back, so some are as they were then and \
             others aren't",
        ),
        FilesNote::Back(0, left) if left.is_empty() => and(". The files are as they were then"),
        FilesNote::Back(0, left) => and(&format!(
            ", but the files weren't put back. These have what changed since: {left}"
        )),
        FilesNote::Back(put, left) => {
            let put = match put {
                1 => "The file that changed since is as it was then".to_owned(),
                put => format!("The {put} files that changed since are as they were then"),
            };
            // Git compares them with the last commit.
            let shown = there.as_ref().map_or_else(String::new, |there| {
                format!(", and {there}, so git shows them as changed")
            });
            let left = if left.is_empty() {
                String::new()
            } else {
                format!(" These still have what changed since: {left}.")
            };
            format!(". {put}{shown}.{left}")
        }
    };
    format!(
        "The user took this conversation back to this point. What came after it isn't in the \
         conversation any more{files} Check how things are now before you rely on what the \
         conversation says."
    )
}

/// What the agent reads with your next message after you undid going back
/// and `left` didn't come along.
pub fn undone_note(left: &Named) -> String {
    format!(
        "The user took this conversation back to an earlier point with its files, and then undid \
         that. These files aren't as the conversation left them: {left}. Look at them again \
         before you rely on what the conversation says."
    )
}

/// Why none of an agent's files can go back, in a sentence.
pub fn files_stay(why: &RewindFilesStay) -> String {
    match why {
        RewindFilesStay::Container => {
            "The agent works in a container, whose files MaxHQ doesn't save yet.".to_owned()
        }
        RewindFilesStay::NoCheckout => "The agent's folder isn't in a git checkout.".to_owned(),
        RewindFilesStay::Off => "Saving files is off on this device.".to_owned(),
        RewindFilesStay::NeedsYes => {
            "The repository's git settings wait for your yes. Open the agent's changes to answer."
                .to_owned()
        }
        RewindFilesStay::NoSave => {
            "MaxHQ has no save of the files from just before that message.".to_owned()
        }
        RewindFilesStay::Saving => "MaxHQ is still saving the files.".to_owned(),
        RewindFilesStay::TooMany { .. } => {
            "The checkout has more files than MaxHQ saves.".to_owned()
        }
        RewindFilesStay::NoRoom => {
            "The checkout's files take more room than MaxHQ may use.".to_owned()
        }
        RewindFilesStay::DiskFull => {
            "The disk is almost full, so MaxHQ can't save the files as they are now first."
                .to_owned()
        }
        RewindFilesStay::Damaged => "Part of the saved files is missing or was changed.".to_owned(),
        RewindFilesStay::Working { agents } => match &agents[..] {
            [one] => {
                let title = one.title.as_deref().unwrap_or("Another agent");
                format!("{title} works in the same checkout. Wait for it or stop it first.")
            }
            [] => "Another agent is about to work in the same checkout.".to_owned(),
            many => format!(
                "{} other agents work in the same checkout. Wait for them or stop them first.",
                many.len()
            ),
        },
        RewindFilesStay::UnderWay { what } => {
            let what = match what {
                RewindUnderWay::Merge => "A merge",
                RewindUnderWay::Rebase => "A rebase",
                RewindUnderWay::CherryPick => "A cherry-pick",
                RewindUnderWay::Revert => "A revert",
                RewindUnderWay::Conflict => {
                    return "Files in the checkout are in conflict. Resolve them first.".to_owned();
                }
            };
            format!("{what} is under way in the checkout. Finish or abort it first.")
        }
        RewindFilesStay::Branch { then, now } => {
            let name = |branch: &Option<String>| match branch {
                Some(branch) => format!("on {branch}"),
                None => "on no branch".to_owned(),
            };
            format!("The checkout was {} and is {} now.", name(then), name(now))
        }
        RewindFilesStay::Elsewhere { folder } => {
            format!("The agent worked in another checkout then, {folder}.")
        }
        RewindFilesStay::Failed { reason } => {
            format!("MaxHQ couldn't look at the files: {reason}.")
        }
    }
}

/// How many of the agent's replies are in `gone`, the items that go, one
/// for each turn it answered, and how many messages of yours.
pub fn counts(gone: &[TimelineItem]) -> (u32, u32) {
    let mut replies: HashSet<Option<&TurnId>> = HashSet::new();
    let mut messages = 0;
    for item in gone.iter().filter(|item| item.parent.is_none()) {
        match &item.body {
            ItemBody::AssistantMessage { text, .. } if !text.trim().is_empty() => {
                replies.insert(item.turn.as_ref());
            }
            ItemBody::UserMessage {
                delivery: Delivery::Sent | Delivery::Steer,
                ..
            } => messages += 1,
            _ => {}
        }
    }
    (u32::try_from(replies.len()).unwrap_or(u32::MAX), messages)
}

/// Where a file an agent edited is.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Edited {
    /// In the agent's folder, at this path below it.
    Inside(String),
    /// Anywhere else, at this path.
    Outside(String),
}

/// A file the agent's edit tools changed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EditedFile {
    /// The first edit that names it.
    pub item: ItemId,
    /// Where it is.
    pub place: Edited,
    /// Whether that edit made it, so it wasn't there before.
    pub made: bool,
}

/// The files the agent's edit tools changed in `gone`, each once, in the
/// order they were first edited.
pub fn edited(gone: &[TimelineItem], place: impl Fn(&str) -> Edited) -> Vec<EditedFile> {
    let mut seen: HashSet<Edited> = HashSet::new();
    let mut files = Vec::new();
    for item in gone {
        let ItemBody::FileChange { changes } = &item.body else {
            continue;
        };
        if item.status != ItemStatus::Completed {
            continue;
        }
        for change in changes {
            let old = change.old_path.iter().map(|path| (path, false));
            let made = matches!(change.op, FileOp::Add | FileOp::Rename);
            for (path, made) in old.chain([(&change.path, made)]) {
                if path.is_empty() {
                    continue;
                }
                let place = place(path);
                if seen.insert(place.clone()) {
                    files.push(EditedFile {
                        item: item.id.clone(),
                        place,
                        made,
                    });
                }
            }
        }
    }
    files
}

/// What the agent did in `gone`, the items that go, that stays as it is.
/// `place` says where a file is by the path an edit names. What still runs
/// isn't in the timeline, so that's left for the caller.
pub fn stays(gone: &[TimelineItem], place: impl Fn(&str) -> Edited) -> RewindStays {
    let mut stays = RewindStays::default();
    for file in edited(gone, place) {
        add_edited(&mut stays, file);
    }
    for item in gone.iter().filter(|item| ran(item)) {
        match &item.body {
            // What stayed the last time it went back is still there, though
            // the items that show it went then.
            ItemBody::Rewind { stays: before, .. } => stays.recount(before),
            ItemBody::Command {
                command,
                exit_code,
                output,
                ..
            } => {
                stays.commands.add(&item.id, one_line(command, MAX_LINE));
                git(&mut stays, item, command, *exit_code, output);
            }
            ItemBody::Subagent { description, .. } => {
                stays
                    .subagents
                    .add(&item.id, one_line(description, MAX_LINE));
            }
            ItemBody::ToolCall {
                server,
                name,
                title,
                input,
                artifact,
                ..
            } if item.status == ItemStatus::Completed => {
                let input = input.as_deref();
                match Tool::from_codex(server.as_deref(), name) {
                    Some(tool @ (Tool::StartAgent | Tool::SendAgent)) => {
                        let said = said(input).unwrap_or_else(|| tool.title().to_owned());
                        stays.messages.add(&item.id, said);
                    }
                    // MaxHQ's other tools show what they did in the app.
                    Some(_) => {}
                    None => match server.as_deref() {
                        Some(SERVER) => {}
                        Some(server) => {
                            let line = format!("{server}: {name}");
                            stays.tools.add(&item.id, one_line(&line, MAX_LINE));
                        }
                        // Claude Code's own tools that change a page on
                        // claude.ai.
                        None if artifact.is_some() => {
                            let line = title.as_deref().unwrap_or(name);
                            stays.tools.add(&item.id, one_line(line, MAX_LINE));
                        }
                        None => {}
                    },
                }
            }
            _ => {}
        }
    }
    stays
}

/// Adds a file the agent edited.
pub fn add_edited(stays: &mut RewindStays, file: EditedFile) {
    match file.place {
        Edited::Inside(path) => stays.files.add(&file.item, path),
        Edited::Outside(path) => stays.outside.add(&file.item, path),
    }
}

/// Adds what a command did with git, and the pull requests it opened.
fn git(
    stays: &mut RewindStays,
    item: &TimelineItem,
    command: &str,
    exit_code: Option<i32>,
    output: &str,
) {
    let runs = pulls::git_runs(command);
    let worked = exit_code.is_none_or(|code| code == 0) && item.status != ItemStatus::Failed;
    if runs.commits {
        let made: Vec<String> = output.lines().filter_map(committed).collect();
        // One that only rewrote the last commit leaves as many as before,
        // unless that one is from before the message.
        if runs.amends && !made.is_empty() {
            drop_last(&mut stays.commits);
        }
        if made.is_empty() && worked && !runs.amends {
            // A quiet commit prints nothing.
            stays.commits.add(&item.id, one_line(command, MAX_LINE));
        }
        for line in made {
            stays.commits.add(&item.id, one_line(&line, MAX_LINE));
        }
    }
    // A push that worked may be one step of a command that failed later.
    if runs.pushes && (worked || output.contains(" -> ")) {
        stays.pushes.add(&item.id, one_line(command, MAX_LINE));
    }
    for pull in pulls::created_by(command, output) {
        let link = pulls::repo_of(&pull).map_or_else(
            || format!("{}#{}", pull.repo, pull.number),
            |repo| repo.pull_url(pull.number),
        );
        stays.pulls.add(&item.id, link);
    }
}

/// Takes back the last thing a list added.
fn drop_last(list: &mut RewindList) {
    if list.items.len() == list.count as usize {
        list.items.pop();
    }
    list.count = list.count.saturating_sub(1);
}

/// The short hash and the subject in the line git prints for a commit,
/// such as `[main 1a2b3c4] Fix the login` or `[main (root-commit) 1a2b3c4]
/// Start`.
fn committed(line: &str) -> Option<String> {
    let (place, subject) = line.strip_prefix('[')?.split_once("] ")?;
    let (_, hash) = place.rsplit_once(' ')?;
    let hex = (7..=40).contains(&hash.len()) && hash.chars().all(|c| c.is_ascii_hexdigit());
    hex.then(|| format!("{hash} {subject}"))
}

/// Whether an item did something, rather than being turned down, taken
/// back or never started.
fn ran(item: &TimelineItem) -> bool {
    !matches!(
        item.status,
        ItemStatus::Pending | ItemStatus::Waiting | ItemStatus::Declined | ItemStatus::Canceled
    )
}

/// What a call to start or write to an agent said: the new agent's title,
/// or the message.
fn said(input: Option<&str>) -> Option<String> {
    let input: serde_json::Value = serde_json::from_str(input?).ok()?;
    let said = ["title", "text", "task"]
        .iter()
        .find_map(|key| input.get(key)?.as_str())?;
    Some(one_line(said, MAX_LINE)).filter(|said| !said.is_empty())
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::ids::AgentId;
    use maxhq_protocol::model::Vendor;
    use maxhq_protocol::rewind::RewindCounts;
    use maxhq_protocol::timeline::{FileEdit, FileOp};

    use super::*;

    fn item(id: &str, turn: Option<&str>, body: ItemBody) -> TimelineItem {
        TimelineItem {
            id: ItemId(id.into()),
            agent: AgentId::derive("a"),
            turn: turn.map(|turn| TurnId(turn.into())),
            parent: None,
            ordinal: 0,
            status: ItemStatus::Completed,
            started_at: None,
            completed_at: None,
            body,
        }
    }

    fn message(turn: &str, delivery: Delivery) -> TimelineItem {
        let body = ItemBody::UserMessage {
            text: format!("do {turn}"),
            attachments: Vec::new(),
            refs: Vec::new(),
            delivery,
        };
        item(&format!("m-{turn}"), Some(turn), body)
    }

    fn reply(turn: &str) -> TimelineItem {
        let body = ItemBody::AssistantMessage {
            text: "done".into(),
            streaming: false,
        };
        item(&format!("r-{turn}"), Some(turn), body)
    }

    fn ran_command(id: &str, command: &str, exit_code: Option<i32>, output: &str) -> TimelineItem {
        let body = ItemBody::Command {
            command: command.into(),
            cwd: None,
            exit_code,
            output: output.into(),
            output_truncated: false,
            background: false,
        };
        item(id, Some("t"), body)
    }

    fn called(id: &str, server: Option<&str>, name: &str, input: &str) -> TimelineItem {
        let body = ItemBody::ToolCall {
            server: server.map(str::to_owned),
            name: name.into(),
            title: None,
            input: Some(input.into()),
            output: None,
            images: Vec::new(),
            artifact: None,
        };
        item(id, Some("t"), body)
    }

    fn moved() -> TimelineItem {
        let body = ItemBody::Handoff {
            from_vendor: Vendor::Codex,
            from_model: None,
            to_vendor: Vendor::Claude,
            to_model: None,
            from_local: false,
            to_local: false,
        };
        item("moved", None, body)
    }

    fn at(items: &[TimelineItem], turn: &str) -> Result<Point, &'static str> {
        point(items, &TurnId(turn.into()), true)
    }

    fn texts(list: &RewindList) -> Vec<&str> {
        list.items.iter().map(|item| item.text.as_str()).collect()
    }

    #[test]
    fn the_session_is_copied_up_to_the_turn_before() {
        let items = [
            message("1", Delivery::Sent),
            reply("1"),
            message("2", Delivery::Sent),
            reply("2"),
        ];
        let found = at(&items, "2").unwrap();
        assert_eq!((found.at, found.message), (2, 2));
        assert_eq!(found.session, RewindSession::Copy);
        assert_eq!(found.last, Some(TurnId("1".into())));

        let first = at(&items, "1").unwrap();
        assert_eq!((first.session, first.last), (RewindSession::Fresh, None));

        // A CLI that can't copy starts anew with what fits.
        let turn = TurnId("2".into());
        let found = point(&items, &turn, false).unwrap();
        assert_eq!(found.session, RewindSession::Summary);
    }

    #[test]
    fn only_a_message_that_started_a_turn_is_a_point() {
        let compacted = ItemBody::Compaction {
            before_tokens: None,
            after_tokens: None,
        };
        let items = [
            message("1", Delivery::Sent),
            message("s", Delivery::Steer),
            reply("1"),
            item("c", Some("compact"), compacted),
            message("q", Delivery::Queued),
        ];
        assert_eq!(at(&items, "s"), Err(STEERED));
        assert_eq!(at(&items, "compact"), Err(NO_MESSAGE));
        assert_eq!(at(&items, "q"), Err(NOT_SENT));
        assert_eq!(at(&items, "gone"), Err(NO_TURN));
    }

    #[test]
    fn a_move_or_a_fresh_session_is_as_far_back_as_it_goes() {
        let mut items = vec![
            message("1", Delivery::Sent),
            reply("1"),
            moved(),
            message("2", Delivery::Sent),
            reply("2"),
            message("3", Delivery::Sent),
        ];
        assert_eq!(at(&items, "1"), Err(BEFORE_MOVE));
        let after = at(&items, "2").unwrap();
        // The session it moved to began with the conversation as text.
        assert_eq!((after.session, after.last), (RewindSession::Summary, None));
        assert_eq!(at(&items, "3").unwrap().session, RewindSession::Copy);

        // A move it called off again changed nothing.
        items[2].status = ItemStatus::Canceled;
        assert_eq!(at(&items, "2").unwrap().session, RewindSession::Copy);

        items[2] = item("new", None, ItemBody::NewSession);
        assert_eq!(at(&items, "1"), Err(BEFORE_FRESH));
        assert_eq!(at(&items, "2").unwrap().session, RewindSession::Fresh);
    }

    #[test]
    fn a_turn_two_sessions_share_is_the_newer_ones() {
        let back = ItemBody::Rewind {
            replies: 1,
            messages: 1,
            session: RewindSession::Summary,
            stays: RewindCounts::default(),
            files: None,
            undo: false,
            open: false,
        };
        let items = [
            message("t1", Delivery::Sent),
            reply("t1"),
            item("back", None, back),
            message("t1", Delivery::Sent),
            reply("t1"),
        ];
        let found = point(&items, &TurnId("t1".into()), false).unwrap();
        assert_eq!((found.at, found.message), (3, 3));
        assert_eq!(found.session, RewindSession::Summary);
        let (kept, gone) = split(items.to_vec(), &found);
        assert_eq!((kept.len(), gone.len()), (3, 2));
    }

    #[test]
    fn a_split_keeps_what_comes_before_and_your_commands_that_run() {
        let run = |id: &str, status| {
            let body = ItemBody::UserRun {
                terminal: maxhq_protocol::ids::TerminalId::derive(id),
                command: "make".into(),
                cwd: "/w".into(),
                device: maxhq_protocol::ids::DeviceId::derive("d"),
                private: false,
                process: maxhq_protocol::terminal::TerminalStatus::Running,
                duration_ms: None,
                lines: 0,
                output: String::new(),
                output_truncated: false,
                moved: false,
                fresh: None,
                sent: false,
                awaited: false,
            };
            let mut item = item(id, None, body);
            item.status = status;
            item
        };
        let mut left = ran_command("server", "npm run dev", None, "");
        left.turn = Some(TurnId("1".into()));
        left.status = ItemStatus::Running;
        let mut late = reply("1");
        late.id = ItemId("late".into());
        let items = vec![
            message("1", Delivery::Sent),
            left,
            message("2", Delivery::Sent),
            // The first turn said this while the second message waited.
            late,
            reply("2"),
            run("ended", ItemStatus::Completed),
            run("runs", ItemStatus::Running),
        ];
        let point = at(&items, "2").unwrap();
        let (kept, gone) = split(items.clone(), &point);
        let ids = |items: &[TimelineItem]| -> Vec<String> {
            items.iter().map(|item| item.id.0.clone()).collect()
        };
        assert_eq!(ids(&kept), ["m-1", "server", "late", "runs"]);
        assert_eq!(kept[1].status, ItemStatus::Interrupted);
        assert_eq!(kept[3].status, ItemStatus::Running);
        assert_eq!(gone, items[2..]);

        // Joined again, each is where it was, as it is now.
        let mut now = kept;
        now[3].status = ItemStatus::Completed;
        now.push(item("marker", None, ItemBody::Interrupted));
        let marker = ItemId("marker".into());
        assert_eq!(since(&now, &marker), Ok(Vec::new()));
        let whole = joined(now.clone(), &marker, gone);
        assert_eq!(
            ids(&whole),
            ["m-1", "server", "m-2", "late", "r-2", "ended", "runs"]
        );
        assert_eq!(whole[6].status, ItemStatus::Completed);

        now.push(run("later", ItemStatus::Running));
        assert_eq!(since(&now, &marker).unwrap().len(), 1);
        now.push(message("3", Delivery::Sent));
        assert_eq!(since(&now, &marker), Err(WROTE_SINCE));
        assert_eq!(since(&now, &ItemId("no".into())), Err(NOTHING_TO_UNDO));
    }

    #[test]
    fn the_note_counts_the_commits_that_stayed() {
        let stay = |commits| note(commits, &FilesNote::Stay);
        assert!(!stay(0).contains("commit"));
        assert!(stay(1).contains("the commit you made"));
        assert!(stay(2).contains("the 2 commits you made"));
        assert!(stay(1).contains("weren't put back, and"), "{}", stay(1));
    }

    #[test]
    fn the_note_says_which_files_went_back() {
        let left = |names: &[&str]| {
            let mut left = Named::default();
            names.iter().for_each(|name| left.add(name));
            left
        };
        let said = |put, names: &[&str]| note(1, &FilesNote::Back(put, left(names)));
        let all = said(6, &[]);
        assert!(all.contains("The 6 files that changed since are as they were then"));
        assert!(all.contains("so git shows them as changed"));
        assert!(!all.contains("These"));
        let some = said(1, &["a.rs", "b\nc.rs"]);
        assert!(some.contains("The file that changed since is as it was then"));
        assert!(some.contains("still have what changed since: a.rs, b c.rs."));
        let none = said(0, &["a.rs"]);
        assert!(none.contains("weren't put back. These have what changed since: a.rs, and the"));
        assert!(said(0, &[]).contains("The files are as they were then, and the commit"));
        assert!(note(0, &FilesNote::CutShort).contains("stopped while it put the files back"));

        let many: Vec<String> = (0..25).map(|n| format!("{n}.rs")).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        assert!(said(0, &many).contains("19.rs and 5 more"));
        assert!(undone_note(&left(&["a.rs"])).contains("left them: a.rs."));
    }

    #[test]
    fn the_reason_files_stay_names_who_works_there() {
        use maxhq_protocol::rewind::RewindAgentName;

        let name = |title: Option<&str>| RewindAgentName {
            agent: AgentId::derive("a"),
            title: title.map(str::to_owned),
        };
        let working = |agents| files_stay(&RewindFilesStay::Working { agents });
        assert!(working(vec![name(Some("Docs"))]).starts_with("Docs works"));
        assert!(working(vec![name(None)]).starts_with("Another agent works"));
        assert!(working(vec![name(None), name(None)]).starts_with("2 other agents"));
        assert!(working(Vec::new()).contains("about to work"));
        let branch = RewindFilesStay::Branch {
            then: Some("main".into()),
            now: None,
        };
        assert_eq!(
            files_stay(&branch),
            "The checkout was on main and is on no branch now."
        );
    }

    #[test]
    fn replies_count_once_a_turn() {
        let items = [
            message("1", Delivery::Sent),
            reply("1"),
            reply("1"),
            message("s", Delivery::Steer),
            message("2", Delivery::Sent),
            message("3", Delivery::Sent),
            reply("3"),
            message("q", Delivery::Queued),
        ];
        assert_eq!(counts(&items), (2, 4));
        assert_eq!(counts(&[]), (0, 0));
    }

    #[test]
    fn commits_and_pushes_are_read_from_the_commands_that_made_them() {
        let items = [
            ran_command("ls", "ls", Some(0), "src"),
            ran_command(
                "one",
                "git add . && git commit -m 'Fix git push'",
                Some(0),
                "[main 1a2b3c4] Fix git push\n 1 file changed",
            ),
            ran_command(
                "amend",
                "git commit --amend --no-edit",
                Some(0),
                "[main 5d6e7f8] Fix git push\n",
            ),
            ran_command("quiet", "git -C sub commit -qm more", Some(0), ""),
            ran_command("failed", "git commit -m x", Some(1), "nothing to commit"),
            ran_command(
                "root",
                "git commit -m s",
                Some(0),
                "[a (root-commit) 1234567] s",
            ),
            ran_command("push", "git push origin main", Some(0), ""),
            ran_command(
                "late",
                "git push; npm test",
                Some(1),
                "   1a2b3c4..5d6e7f8  main -> main\n1 failing",
            ),
            ran_command("no", "git push", Some(1), "rejected"),
            ran_command("dry", "git push --dry-run", Some(0), ""),
            ran_command("says", "echo 'git push'", Some(0), "git push"),
        ];
        let stays = stays(&items, |path| Edited::Inside(path.into()));
        assert_eq!(stays.commands.count as usize, items.len());
        assert_eq!(
            texts(&stays.commits),
            [
                "5d6e7f8 Fix git push",
                "git -C sub commit -qm more",
                "1234567 s"
            ]
        );
        assert_eq!(stays.commits.count, 3);
        let pushed: Vec<&str> = (stays.pushes.items.iter())
            .map(|item| item.item.0.as_str())
            .collect();
        assert_eq!(pushed, ["push", "late"]);
    }

    #[test]
    fn a_pull_request_it_opened_is_named_by_its_link() {
        let link = "https://github.com/owner/repo/pull/12";
        let items = [ran_command("pr", "gh pr create --fill", Some(0), link)];
        let stays = stays(&items, |path| Edited::Inside(path.into()));
        assert_eq!(texts(&stays.pulls), [link]);
    }

    #[test]
    fn edits_are_told_apart_by_folder_and_count_once_a_file() {
        let edit = |path: &str, old_path: Option<&str>| FileEdit {
            path: path.into(),
            old_path: old_path.map(str::to_owned),
            op: FileOp::Modify,
            additions: 1,
            deletions: 0,
            patch: None,
        };
        let change = |id: &str, changes| item(id, Some("t"), ItemBody::FileChange { changes });
        let mut refused = change("no", vec![edit("in/never", None)]);
        refused.status = ItemStatus::Declined;
        let items = [
            change("a", vec![edit("in/x", None), edit("/etc/hosts", None)]),
            change(
                "b",
                vec![edit("in/x", None), edit("in/new", Some("in/old"))],
            ),
            refused,
        ];
        let stays = stays(&items, |path| match path.strip_prefix("in/") {
            Some(path) => Edited::Inside(path.into()),
            None => Edited::Outside(path.into()),
        });
        assert_eq!(texts(&stays.files), ["x", "old", "new"]);
        assert_eq!(texts(&stays.outside), ["/etc/hosts"]);

        let mut added = edit("in/y", None);
        added.op = FileOp::Add;
        let items = [
            change("add", vec![added, edit("in/x", None)]),
            change("again", vec![edit("in/y", None)]),
        ];
        let made: Vec<bool> = edited(&items, |path| Edited::Inside(path.into()))
            .into_iter()
            .map(|file| file.made)
            .collect();
        assert_eq!(made, [true, false], "the first edit tells");
    }

    #[test]
    fn calls_that_reach_others_are_listed() {
        let mut turned_down = called("no", Some("chat"), "post", "{}");
        turned_down.status = ItemStatus::Declined;
        let items = [
            called(
                "send",
                Some("maxhq"),
                "send_agent",
                r#"{"agent":"x","text":"Go\non"}"#,
            ),
            called(
                "start",
                Some("maxhq"),
                "start_agent",
                r#"{"title":"Docs","task":"t"}"#,
            ),
            called("read", Some("maxhq"), "read_agent", "{}"),
            called("chat", Some("chat"), "post", "{}"),
            called("own", None, "Skill", "{}"),
            turned_down,
            item(
                "sub",
                Some("t"),
                ItemBody::Subagent {
                    subagent: None,
                    agent_type: None,
                    description: "Look around".into(),
                    result: None,
                },
            ),
        ];
        let stays = stays(&items, |path| Edited::Inside(path.into()));
        assert_eq!(texts(&stays.messages), ["Go on", "Docs"]);
        assert_eq!(texts(&stays.tools), ["chat: post"]);
        assert_eq!(texts(&stays.subagents), ["Look around"]);
    }
}
