// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files of a checkout, for the editor in the app, since
//! [`crate::message::EDITOR_SINCE`]. A client sends one [`FilesAsk`] at a
//! time with [`crate::ClientMessage::Files`] and gets a [`FilesAnswer`]. The
//! same asks work for a folder on the device and for one in a container.
//! Only you ask, through the app or a phone that may: never an agent's tools
//! or a link from another device.
//!
//! **Places.** [`FilesAsk::Open`] says which folder the files are in: the top
//! of the checkout around the agent's folder, or that folder when it's in no
//! checkout. Every other path starts from there, with `/` between parts on
//! every system, and an empty one is the top itself. An absolute path, a
//! `..`, a link that leads out and anything in a `.git` are refused.
//!
//! That folder can become another one later: the agent moves, its worktree
//! goes, or a `git init` makes a checkout in between. So every other ask names
//! the one it's about, and once the files are elsewhere it answers
//! [`FilesWhy::Moved`]. Nothing meant for one checkout lands in another.
//!
//! **Versions.** A file's version stands for its bytes, so a file that was
//! only touched, or written again as it was, keeps its version. A write says
//! which version it started from and never lands on another one. So neither
//! your change nor an agent's is lost: the client reads the file again,
//! shows both, and writes from the newer version.
//!
//! **Lines.** A file's text comes with every line ending as `\n`. A line
//! ends at `\r\n`, `\n` or `\r`, and a file that ends in one has an empty
//! last line. A write sends only the lines that changed, by number, and
//! every other line keeps its bytes, whatever its ending or encoding. A new
//! line takes the ending of the line before it.
//!
//! **Waiting.** Nothing is pushed. [`FilesAsk::Watch`] says what the client
//! has, and answers once something differs, or after [`WATCH_WAIT_SECS`] with
//! nothing. So a lost answer costs nothing, and a device watches only what an
//! open editor shows. [`FilesAsk::Search`] hands over what it found so far
//! each time it's asked, and stops when nobody asks for more.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::find::PathMatch;
use crate::ids::{AgentId, FileDeleteId, FileSearchId, FileWatchId, WorkspaceId};
use crate::time::Timestamp;

/// The most bytes of a file the editor opens or writes, 8 MiB.
pub const MAX_EDITED_FILE: usize = 8 * 1024 * 1024;

/// The most bytes of text one [`FilePart`] holds, 512 KiB. It fits a
/// message from a container's guest however much of it JSON escapes.
pub const MAX_FILE_PART: usize = 512 * 1024;

/// The most folders one [`FilesAsk::List`] names.
pub const MAX_LISTED_FOLDERS: usize = 64;

/// The most entries of one folder. A longer one says it's cut short.
pub const MAX_FOLDER_ENTRIES: usize = 5_000;

/// The most entries of all folders in one answer.
pub const MAX_LISTED_ENTRIES: usize = 20_000;

/// The most paths one [`FilesAsk::Delete`] names.
pub const MAX_DELETED_PATHS: usize = 1_000;

/// The most files [`FilesAnswer::Marks`] marks.
pub const MAX_FILE_MARKS: usize = 5_000;

/// The most folders and the most files one [`FilesAsk::Watch`] names.
pub const MAX_WATCHED: usize = 256;

/// How long a [`FilesAsk::Watch`] waits for a change before it answers
/// without one, in seconds. Below what a client waits for any answer.
pub const WATCH_WAIT_SECS: u32 = 25;

/// The most lines one search finds.
pub const MAX_SEARCH_LINES: usize = 10_000;

/// The most UTF-16 units of a [`FoundLine::text`].
pub const MAX_FOUND_TEXT: usize = 256;

/// The most characters of a [`TextQuery::text`].
pub const MAX_TEXT_QUERY: usize = 1_000;

/// Whose files to open.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FilesAt {
    /// The folder an agent works in, its own worktree when it has one.
    Agent {
        /// The agent.
        agent: AgentId,
    },
    /// A workspace's folder.
    Workspace {
        /// The workspace.
        workspace: WorkspaceId,
    },
}

/// One request about the files.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FilesAsk {
    /// Where the files are. Answers [`FilesAnswer::Opened`].
    Open,
    /// What some folders hold. Answers [`FilesAnswer::Listed`].
    List {
        /// The folders, at most [`MAX_LISTED_FOLDERS`].
        folders: Vec<String>,
    },
    /// The files whose names match, best first, for going to one by name.
    /// Answers [`FilesAnswer::Matches`].
    Find {
        /// What you typed.
        query: String,
    },
    /// Reads a file's text, a part at a time. Parts can be asked for side by
    /// side: each starts at a multiple of [`MAX_FILE_PART`]. Answers
    /// [`FilesAnswer::Read`].
    Read {
        /// The file.
        path: String,
        /// Which of its texts.
        #[serde(default)]
        side: FileSide,
        /// Where the part starts, in bytes of the text as UTF-8.
        from: u32,
        /// The version the parts before came from. Another one answers
        /// [`FilesWhy::Changed`]. None for the first part.
        version: Option<String>,
        /// Whether you said to show a file that looks like it holds a
        /// secret. Without it, one answers [`FilesWhy::Secret`].
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[specta(optional)]
        secret: bool,
    },
    /// Changes some lines of a file, or makes one. It keeps the file's mode,
    /// and nothing ever sees it half written. Answers
    /// [`FilesAnswer::Written`].
    Write {
        /// The file.
        path: String,
        /// The version the edits start from. None makes a new file, along
        /// with the folders it's in, and answers [`FilesWhy::Exists`] when
        /// there's one already.
        base: Option<String>,
        /// The lines that changed, from the top down and apart from each
        /// other. A new file starts as one empty line.
        edits: Vec<LineEdit>,
    },
    /// Makes a folder, along with the ones it's in. Answers
    /// [`FilesAnswer::Done`].
    MakeFolder {
        /// The folder.
        path: String,
    },
    /// Renames or moves a file or folder. It never replaces one. Answers
    /// [`FilesAnswer::Done`].
    Rename {
        /// Where it is.
        from: String,
        /// Where it goes, in a folder that's there.
        to: String,
    },
    /// Deletes files and folders. The device keeps them a while, so it can
    /// be undone. Asked again with the same `undo`, it goes on with the same
    /// delete, so one that took too long to answer isn't lost. Answers
    /// [`FilesAnswer::Done`].
    Delete {
        /// What to delete, at most [`MAX_DELETED_PATHS`].
        paths: Vec<String>,
        /// Names this delete, for [`FilesAsk::Undelete`].
        undo: FileDeleteId,
    },
    /// Puts back what a [`FilesAsk::Delete`] took. What has a new file in its
    /// place stays deleted, and the answer says so. Answers
    /// [`FilesAnswer::Done`].
    Undelete {
        /// The delete's `undo`.
        undo: FileDeleteId,
    },
    /// Which files differ from the last commit. Answers
    /// [`FilesAnswer::Marks`], or [`FilesAnswer::NeedsTrust`].
    Marks {
        /// The token of the settings you agreed to, as
        /// [`crate::changes::ChangesAsk::trusted`] takes it.
        trusted: Option<String>,
    },
    /// Waits until something differs from what the client has. Answers
    /// [`FilesAnswer::Changed`], at once when something does already.
    /// Another one with the same `watch` answers the one before, and one
    /// that names nothing ends the watch.
    Watch {
        /// Names the open editor.
        watch: FileWatchId,
        /// The folders it shows, at most [`MAX_WATCHED`].
        folders: Vec<HeldFolder>,
        /// The files it has open, at most [`MAX_WATCHED`].
        files: Vec<HeldFile>,
        /// The [`FilesAnswer::Marks`]' stamp, or none to leave git out.
        marks: Option<String>,
    },
    /// Looks for text in the files. Asked again with the same `search`, it
    /// waits for more. It stops when nobody asked for a few seconds. Answers
    /// [`FilesAnswer::Found`].
    Search {
        /// Names the search. A new query takes a new one.
        search: FileSearchId,
        /// What to look for. Only the first ask reads it.
        query: TextQuery,
    },
    /// Stops a search. Answers [`FilesAnswer::Done`].
    StopSearch {
        /// The search.
        search: FileSearchId,
    },
}

impl FilesAsk {
    /// Whether it changes files. A resend of one that does gets the first
    /// answer.
    #[must_use]
    pub fn changes(&self) -> bool {
        matches!(
            self,
            Self::Write { .. }
                | Self::MakeFolder { .. }
                | Self::Rename { .. }
                | Self::Delete { .. }
                | Self::Undelete { .. }
        )
    }
}

/// Which text of a file to read.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FileSide {
    /// As it is on disk.
    #[default]
    Disk,
    /// As the last commit has it.
    Committed,
}

/// Lines that take the place of others.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct LineEdit {
    /// The first line that goes, counted from 0 in the version the write
    /// starts from.
    pub from: u32,
    /// The line after the last one that goes. The same as `from` only puts
    /// lines in before it.
    pub to: u32,
    /// The new lines, without their endings.
    pub lines: Vec<String>,
}

/// A folder as the client has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct HeldFolder {
    /// The folder.
    pub path: String,
    /// The [`FolderFiles::stamp`] it has, or none when the folder wasn't
    /// there.
    pub stamp: Option<String>,
}

/// A file as the client has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct HeldFile {
    /// The file.
    pub path: String,
    /// The version it has, or none when the file wasn't there.
    pub version: Option<String>,
}

/// What to look for in the files.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct TextQuery {
    /// The text or pattern, at most [`MAX_TEXT_QUERY`] characters.
    pub text: String,
    /// Whether `text` is a regular expression.
    pub regex: bool,
    /// Whether capitals count.
    pub case: bool,
    /// Whether it has to be a whole word.
    pub word: bool,
    /// Looks only in files these match, as `.gitignore` writes patterns.
    /// Empty for all.
    pub include: Vec<String>,
    /// Leaves out the files these match.
    pub exclude: Vec<String>,
    /// Whether it looks in the files git ignores too.
    pub ignored: bool,
}

/// What came of a [`FilesAsk`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FilesAnswer {
    /// Where the files are.
    Opened {
        /// The place.
        root: FilesRoot,
    },
    /// What the folders hold, in the order asked. The ones that didn't fit in
    /// [`MAX_LISTED_ENTRIES`] are left out from the end, and at least one is
    /// always here, so asking again for the rest gets there.
    Listed {
        /// One for each folder read.
        folders: Vec<FolderFiles>,
    },
    /// The files that match, from the top folder, at most
    /// [`crate::find::MAX_PATH_MATCHES`].
    Matches {
        /// The best first.
        matches: Vec<PathMatch>,
    },
    /// Part of a file.
    Read {
        /// The part.
        part: FilePart,
    },
    /// The file holds the edits.
    Written {
        /// The file as it is now.
        facts: FileFacts,
    },
    /// It's done.
    Done,
    /// The files that differ from the last commit.
    Marks {
        /// The files, by path, at most [`MAX_FILE_MARKS`]. None for a folder
        /// in no checkout.
        marks: Vec<FileMark>,
        /// Whether there are more.
        truncated: bool,
        /// Stands for the marks. While it stays the same, so do they.
        stamp: String,
    },
    /// The repository's config names programs or places git would use, so
    /// nothing was read. The same question, and the same token, as
    /// [`crate::changes::ChangesRead::NeedsTrust`].
    NeedsTrust {
        /// The settings, as `name = value`, for the user to read.
        settings: Vec<String>,
        /// What [`FilesAsk::Marks`] takes.
        token: String,
    },
    /// What differs from what the client has. All empty when the wait ended
    /// without a change.
    Changed {
        /// The folders to list again.
        folders: Vec<String>,
        /// The files that changed.
        files: Vec<ChangedOnDisk>,
        /// Whether to ask for the marks again.
        marks: bool,
    },
    /// What a search found since it was last asked.
    Found {
        /// The files, in no order. A file never comes twice.
        files: Vec<FoundFile>,
        /// Whether it looked everywhere, or found [`MAX_SEARCH_LINES`].
        done: bool,
        /// Whether it stopped at [`MAX_SEARCH_LINES`].
        truncated: bool,
        /// How many files it left out so far because they look like they
        /// hold a secret.
        secrets: u32,
    },
    /// It can't, and nothing changed unless `reason` says so.
    Refused {
        /// Why, for code to act on. One from a newer `maxd` reads as failed.
        #[serde(deserialize_with = "why_or_failed")]
        #[specta(type = FilesWhy)]
        why: FilesWhy,
        /// Why, for a person to read.
        reason: String,
    },
}

/// Reads a reason this build doesn't know as [`FilesWhy::Failed`].
fn why_or_failed<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<FilesWhy, D::Error> {
    let why = serde_json::Value::deserialize(deserializer)?;
    Ok(FilesWhy::deserialize(why).unwrap_or(FilesWhy::Failed))
}

/// Why an ask was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FilesWhy {
    /// There's nothing at the path.
    Missing,
    /// There's something at the path already.
    Exists,
    /// The file has another version than the ask names, or it's gone.
    Changed,
    /// The files are in another folder now than the ask names.
    Moved,
    /// The path isn't in the files, leads out of them through a link, or is
    /// in a `.git`.
    Outside,
    /// It's a folder, or no plain file.
    NotAFile,
    /// It isn't text.
    Binary,
    /// It's over [`MAX_EDITED_FILE`], or another limit.
    TooLarge,
    /// It looks like it holds a secret, and the ask didn't say to show it.
    Secret,
    /// The device's file rights don't allow it.
    Denied,
    /// The disk is full.
    NoSpace,
    /// The new text has a character the file's encoding doesn't.
    Encoding,
    /// The ask makes no sense, such as a pattern that doesn't parse or edits
    /// past the file's end.
    Invalid,
    /// The files can't be reached now, such as in a stopped container.
    Unreachable,
    /// Something else, which the reason says.
    Failed,
}

/// Where the files are.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FilesRoot {
    /// The top folder, as its device writes paths.
    pub path: String,
    /// The agent's or workspace's own folder, from the top. Empty when it is
    /// the top.
    pub folder: String,
    /// Whether it's a git checkout.
    pub git: bool,
    /// Whether two names that differ only in capitals are one file here.
    pub ignores_case: bool,
}

/// What a folder holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FolderFiles {
    /// The folder, as asked.
    pub path: String,
    /// What it holds, folders first, each group by name ignoring case and
    /// with numbers by value. A `.git` isn't listed.
    pub entries: Vec<FileEntry>,
    /// Whether it holds more than [`MAX_FOLDER_ENTRIES`].
    pub truncated: bool,
    /// Stands for the entries, for [`HeldFolder::stamp`].
    pub stamp: String,
    /// Why it couldn't be read. `entries` is empty then.
    pub refused: Option<FilesWhy>,
}

/// A file or folder in a [`FolderFiles`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FileEntry {
    /// Its name.
    pub name: String,
    /// What it is, or what a link leads to.
    pub kind: FileEntryKind,
    /// Whether it's a link.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub link: bool,
    /// Whether git ignores it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub ignored: bool,
    /// Whether it looks like it holds a secret, by its name or a folder's.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub secret: bool,
}

/// What a [`FileEntry`] is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FileEntryKind {
    /// A file.
    File,
    /// A folder.
    Folder,
    /// Something that doesn't open: a socket, or a link that leads nowhere
    /// or out of the files.
    Other,
}

/// What a file is, apart from its text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FileFacts {
    /// Where it is, from the top folder. Another path than asked when that
    /// one went through a link.
    pub path: String,
    /// Stands for its bytes.
    pub version: String,
    /// Its size in bytes.
    pub bytes: u32,
    /// When it last changed.
    pub changed_at: Timestamp,
    /// How many lines it has, counting the empty one after a last ending.
    pub lines: u32,
    /// How its text is written.
    pub encoding: FileEncoding,
    /// How its lines end.
    pub endings: LineEndings,
    /// Whether the device's file rights keep you from writing it.
    pub read_only: bool,
    /// Whether it looks like it holds a secret.
    pub secret: bool,
}

/// Part of a file's text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FilePart {
    /// The file.
    pub facts: FileFacts,
    /// The text, with every line ending as `\n`. A character over the edge
    /// belongs to the part it starts in.
    pub text: String,
    /// Where the next part starts, or none after the last one.
    pub next: Option<u32>,
    /// How many bytes the whole text takes as UTF-8.
    pub total: u32,
}

/// How a file's text is written. A write keeps it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FileEncoding {
    /// UTF-8.
    Utf8,
    /// UTF-8 that starts with a byte order mark.
    Utf8Bom,
    /// UTF-16, low byte first, with its mark.
    Utf16Le,
    /// UTF-16, high byte first, with its mark.
    Utf16Be,
    /// Anything else, read as Windows-1252, which has a character for every
    /// byte, so no line you leave alone changes.
    Windows1252,
}

/// How a file's lines end.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum LineEndings {
    /// `\n`, also for a file of one line.
    Lf,
    /// `\r\n`.
    Crlf,
    /// `\r`.
    Cr,
    /// More than one kind. Each line keeps its own.
    Mixed,
}

/// A file that differs from the last commit.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FileMark {
    /// The file, or a folder git tracks nothing in, which ends in `/`.
    pub path: String,
    /// How it differs.
    pub mark: MarkKind,
}

/// How a file differs from the last commit.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MarkKind {
    /// Its text or mode.
    Modified,
    /// It's new, and git was told of it.
    Added,
    /// It's new, and git wasn't.
    Untracked,
    /// It's gone.
    Deleted,
    /// It had another name.
    Renamed,
    /// A merge left it in conflict.
    Conflict,
}

/// A file that isn't what the client has.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ChangedOnDisk {
    /// The file.
    pub path: String,
    /// Its version now, or none when it's gone.
    pub version: Option<String>,
    /// The agent that changed it, when an edit of its own named the file
    /// just now. None for a command's change, and for yours.
    pub by: Option<AgentId>,
}

/// A file a search found something in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FoundFile {
    /// The file.
    pub path: String,
    /// Its lines that match, from the top.
    pub lines: Vec<FoundLine>,
}

/// A line that matches.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FoundLine {
    /// Its number, from 1.
    pub line: u32,
    /// Its text, or the part around the first match of a long one, at most
    /// [`MAX_FOUND_TEXT`] UTF-16 units.
    pub text: String,
    /// How many UTF-16 units of the line come before `text`.
    pub before: u32,
    /// Where it matches in `text`.
    pub spans: Vec<FoundSpan>,
}

/// Where in a [`FoundLine::text`] a match is, in UTF-16 units.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct FoundSpan {
    /// Its first unit.
    pub from: u32,
    /// The unit after its last.
    pub to: u32,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::ids::IdempotencyKey;
    use crate::message::{ActionOutcome, EDITOR_SINCE};
    use crate::ClientMessage;

    fn sent(ask: FilesAsk) -> ClientMessage {
        ClientMessage::Files {
            key: IdempotencyKey::derive("key"),
            at: FilesAt::Agent {
                agent: AgentId::derive("a"),
            },
            top: Some("/home/me/work".into()),
            ask,
        }
    }

    #[test]
    fn an_ask_waits_for_its_version_and_reads_back() {
        let write = sent(FilesAsk::Write {
            path: "src/menu.ts".into(),
            base: Some("v1".into()),
            edits: vec![LineEdit {
                from: 3,
                to: 4,
                lines: vec!["const open = true;".into()],
            }],
        });
        assert_eq!(write.since(), EDITOR_SINCE);
        assert!(!write.reaches(Some(EDITOR_SINCE - 1)));
        const { assert!(EDITOR_SINCE <= crate::PROTOCOL_VERSION) };
        assert_eq!(write.action_key(), Some(IdempotencyKey::derive("key")));
        let wire = serde_json::to_value(&write).unwrap();
        assert_eq!(wire["type"], "files");
        assert_eq!(wire["at"]["kind"], "agent");
        assert_eq!(wire["top"], "/home/me/work");
        assert_eq!(
            wire["ask"],
            json!({
                "kind": "write",
                "path": "src/menu.ts",
                "base": "v1",
                "edits": [{ "from": 3, "to": 4, "lines": ["const open = true;"] }],
            })
        );
        assert_eq!(
            serde_json::from_value::<ClientMessage>(wire).unwrap(),
            write
        );
    }

    #[test]
    fn a_read_hides_secrets_unless_it_says_otherwise() {
        let read: FilesAsk = serde_json::from_value(json!({
            "kind": "read", "path": ".env", "from": 0, "version": null,
        }))
        .unwrap();
        assert_eq!(
            read,
            FilesAsk::Read {
                path: ".env".into(),
                side: FileSide::Disk,
                from: 0,
                version: None,
                secret: false,
            }
        );
        assert!(!read.changes());
    }

    #[test]
    fn a_reason_from_a_newer_maxd_still_reads() {
        let outcome: ActionOutcome = serde_json::from_value(json!({
            "status": "files",
            "answer": { "kind": "refused", "why": "on_strike", "reason": "Not today." },
        }))
        .unwrap();
        assert_eq!(
            outcome,
            ActionOutcome::Files {
                answer: Box::new(FilesAnswer::Refused {
                    why: FilesWhy::Failed,
                    reason: "Not today.".into(),
                }),
            }
        );
    }

    #[test]
    fn a_part_fits_a_containers_message() {
        // JSON writes a control character in six bytes.
        const { assert!(MAX_FILE_PART * 6 < crate::guest::MAX_MESSAGE_LEN) };
        const { assert!(MAX_EDITED_FILE < u32::MAX as usize) };
    }
}
