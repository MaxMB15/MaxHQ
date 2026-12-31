// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Checks what a container's guest answers, since the host trusts nothing
//! from it. An agent in the container could have made any of it up. That can
//! only fool you about the container's own files, so what counts here is that
//! an answer is one to the ask, that it's no larger than it may be, that its
//! paths are plain, and that a file which looks like it holds a secret
//! doesn't show before you say so, whatever the guest calls it.

use maxhq_core::secret_names;
use maxhq_protocol::files::{
    FileEntry, FileEntryKind, FileFacts, FilesAnswer, FilesAsk, FilesWhy, MAX_EDITED_FILE,
    MAX_FILE_MARKS, MAX_FILE_PART, MAX_FOLDER_ENTRIES, MAX_FOUND_TEXT, MAX_LISTED_ENTRIES,
    MAX_SEARCH_LINES,
};
use maxhq_protocol::find::MAX_PATH_MATCHES;

use super::No;
use crate::checkout::RelPath;

/// The most bytes of a stamp, a version or an undo's name.
const MAX_STAMP: usize = 200;

/// The most characters of a reason or a setting.
const MAX_WORDS: usize = 1_000;

/// The most settings to agree to that one answer lists.
const MAX_SETTINGS: usize = 50;

/// The most bytes a UTF-16 unit or a byte of an old encoding takes as UTF-8.
const WIDEST: usize = 3;

/// `answer` to `ask`, or a refusal of one that can't be right.
pub(super) fn checked(ask: &FilesAsk, answer: FilesAnswer) -> FilesAnswer {
    fits(ask, answer).unwrap_or_else(|| {
        No::new(
            FilesWhy::Failed,
            "The container answered with something that can't be right.",
        )
        .into()
    })
}

fn fits(ask: &FilesAsk, mut answer: FilesAnswer) -> Option<FilesAnswer> {
    let fine = match (ask, &mut answer) {
        (_, FilesAnswer::Refused { reason, .. }) => {
            *reason = words(reason);
            true
        }
        (FilesAsk::Open, FilesAnswer::Opened { root }) => {
            root.path.starts_with('/')
                && root.path.len() <= maxhq_transfer::name::MAX_PATH
                && !root.path.chars().any(char::is_control)
                && (root.folder.is_empty() || plain(&root.folder))
        }
        (FilesAsk::List { folders }, FilesAnswer::Listed { folders: listed }) => {
            let mut all = 0;
            for one in listed.iter_mut() {
                all += one.entries.len();
                let path = one.path.clone();
                one.entries.iter_mut().for_each(|entry| mark(&path, entry));
            }
            !listed.is_empty()
                && listed.len() <= folders.len()
                && (listed.len() == 1 || all <= MAX_LISTED_ENTRIES)
                && listed.iter().zip(folders).all(|(one, asked)| {
                    one.path == *asked
                        && one.stamp.len() <= MAX_STAMP
                        && one.entries.len() <= MAX_FOLDER_ENTRIES
                        && one.entries.iter().all(|entry| {
                            !entry.name.contains('/')
                                && (entry.kind == FileEntryKind::Other || plain(&entry.name))
                        })
                })
        }
        (FilesAsk::Find { .. }, FilesAnswer::Matches { matches }) => {
            matches.len() <= MAX_PATH_MATCHES && matches.iter().all(|one| plain(&one.path))
        }
        (
            FilesAsk::Read {
                path, from, secret, ..
            },
            FilesAnswer::Read { part },
        ) => {
            let hidden = secret_names::looks_secret(path)
                || secret_names::looks_secret(&part.facts.path)
                || (*from == 0 && secret_names::is_private_key(part.text.as_bytes()));
            part.facts.secret |= hidden;
            if part.facts.secret && !secret {
                return Some(
                    No::new(
                        FilesWhy::Secret,
                        format!("{path} looks like it holds a secret."),
                    )
                    .into(),
                );
            }
            let next = u32::try_from(MAX_FILE_PART)
                .ok()
                .and_then(|part| from.checked_add(part));
            about(&part.facts)
                && part.text.len() <= MAX_FILE_PART + char::MAX.len_utf8()
                && part.total as usize <= MAX_EDITED_FILE * WIDEST
                && part
                    .next
                    .is_none_or(|at| Some(at) == next && at < part.total)
        }
        (FilesAsk::Write { .. }, FilesAnswer::Written { facts }) => about(facts),
        (
            FilesAsk::MakeFolder { .. }
            | FilesAsk::Rename { .. }
            | FilesAsk::Undelete { .. }
            | FilesAsk::StopSearch { .. },
            FilesAnswer::Done,
        ) => true,
        (FilesAsk::Delete { .. }, FilesAnswer::Deleted { undo }) => undo.len() <= MAX_STAMP,
        (FilesAsk::Marks { .. }, FilesAnswer::Marks { marks, stamp, .. }) => {
            marks.len() <= MAX_FILE_MARKS
                && stamp.len() <= MAX_STAMP
                && marks
                    .iter()
                    .all(|one| plain(one.path.strip_suffix('/').unwrap_or(&one.path)))
        }
        // Nothing asks in a container, but an answer that does harms nobody.
        (FilesAsk::Marks { .. }, FilesAnswer::NeedsTrust { settings, token }) => {
            settings.iter_mut().for_each(|one| *one = words(one));
            settings.len() <= MAX_SETTINGS && token.len() <= MAX_STAMP
        }
        (
            FilesAsk::Watch {
                folders: asked,
                files: held,
                ..
            },
            FilesAnswer::Changed { folders, files, .. },
        ) => {
            // Which agent it was is the host's to say.
            files.iter_mut().for_each(|one| one.by = None);
            folders.len() <= asked.len()
                && files.len() <= held.len()
                && folders
                    .iter()
                    .all(|one| asked.iter().any(|it| it.path == *one))
                && files.iter().all(|one| {
                    held.iter().any(|it| it.path == one.path)
                        && one.version.as_ref().is_none_or(|it| it.len() <= MAX_STAMP)
                })
        }
        (FilesAsk::Search { .. }, FilesAnswer::Found { files, .. }) => {
            files.retain(|file| !secret_names::looks_secret(&file.path));
            files.iter().map(|file| file.lines.len()).sum::<usize>() <= MAX_SEARCH_LINES
                && files.iter().all(|file| {
                    plain(&file.path)
                        && file.lines.iter().all(|line| {
                            let units = line.text.encode_utf16().count();
                            units <= MAX_FOUND_TEXT
                                && (line.spans.iter())
                                    .all(|at| at.from <= at.to && at.to as usize <= units)
                        })
                })
        }
        _ => false,
    };
    fine.then_some(answer)
}

/// Marks what looks like it holds a secret, whether or not the guest did.
fn mark(folder: &str, entry: &mut FileEntry) {
    let path = format!("{folder}/{}", entry.name);
    entry.secret |= entry.kind != FileEntryKind::Folder
        && secret_names::looks_secret(path.trim_start_matches('/'));
}

fn about(facts: &FileFacts) -> bool {
    plain(&facts.path)
        && facts.version.len() <= MAX_STAMP
        && facts.bytes as usize <= MAX_EDITED_FILE
}

/// Whether `path` stays in the files and out of a `.git`.
fn plain(path: &str) -> bool {
    RelPath::new(path.as_bytes()).is_some()
}

/// Words from a guest, on one line and not too long.
fn words(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_WORDS)
        .collect()
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::files::{
        ChangedOnDisk, FileEncoding, FilePart, FileSide, FilesRoot, FolderFiles, HeldFile,
        LineEndings,
    };
    use maxhq_protocol::ids::{AgentId, FileWatchId};
    use maxhq_protocol::time::Timestamp;

    use super::*;

    fn why(ask: &FilesAsk, answer: FilesAnswer) -> Option<FilesWhy> {
        match checked(ask, answer) {
            FilesAnswer::Refused { why, .. } => Some(why),
            _ => None,
        }
    }

    fn part(path: &str, text: &str) -> FilesAnswer {
        let total = u32::try_from(text.len()).unwrap();
        FilesAnswer::Read {
            part: FilePart {
                facts: FileFacts {
                    path: path.into(),
                    version: "v".into(),
                    bytes: total,
                    changed_at: Timestamp(1),
                    lines: 1,
                    encoding: FileEncoding::Utf8,
                    endings: LineEndings::Lf,
                    read_only: false,
                    secret: false,
                },
                text: text.into(),
                next: None,
                total,
            },
        }
    }

    fn reads(path: &str, secret: bool) -> FilesAsk {
        FilesAsk::Read {
            path: path.into(),
            side: FileSide::Disk,
            from: 0,
            version: None,
            secret,
        }
    }

    #[test]
    fn a_guest_cant_answer_something_else_or_too_much() {
        let read = reads("a", false);
        assert_eq!(why(&read, part("a", "x")), None);
        assert_eq!(why(&read, FilesAnswer::Done), Some(FilesWhy::Failed));
        for path in ["../a", "/etc/passwd", ".git/config", ""] {
            assert_eq!(
                why(&read, part(path, "x")),
                Some(FilesWhy::Failed),
                "{path}"
            );
        }
        let long = "x".repeat(MAX_FILE_PART + 5);
        assert_eq!(why(&read, part("a", &long)), Some(FilesWhy::Failed));
        for path in ["relative", "/a\u{1b}[2J"] {
            let root = FilesRoot {
                path: path.into(),
                folder: String::new(),
                git: true,
                ignores_case: false,
            };
            let answer = FilesAnswer::Opened { root };
            assert_eq!(why(&FilesAsk::Open, answer), Some(FilesWhy::Failed));
        }
    }

    #[test]
    fn a_secret_stays_hidden_whatever_the_guest_calls_it() {
        assert_eq!(
            why(&reads(".env", false), part(".env", "x")),
            Some(FilesWhy::Secret)
        );
        assert_eq!(
            why(&reads("a", false), part("id_rsa", "x")),
            Some(FilesWhy::Secret)
        );
        let key = "-----BEGIN PRIVATE KEY-----\n";
        assert_eq!(
            why(&reads("a", false), part("a", key)),
            Some(FilesWhy::Secret)
        );
        let FilesAnswer::Read { part } = checked(&reads(".env", true), part(".env", "x")) else {
            panic!("you said so");
        };
        assert!(part.facts.secret);

        let ask = FilesAsk::List {
            folders: vec!["app".into()],
        };
        let entry = |name: &str| FileEntry {
            name: name.into(),
            kind: FileEntryKind::File,
            link: false,
            ignored: false,
            secret: false,
        };
        let listed = |path: &str, name: &str| FilesAnswer::Listed {
            folders: vec![FolderFiles {
                path: path.into(),
                entries: vec![entry(name)],
                truncated: false,
                stamp: "s".into(),
                refused: None,
            }],
        };
        let FilesAnswer::Listed { folders } = checked(&ask, listed("app", ".env")) else {
            panic!("it's a list");
        };
        assert!(folders[0].entries[0].secret);
        assert_eq!(why(&ask, listed("other", "a")), Some(FilesWhy::Failed));
        assert_eq!(why(&ask, listed("app", "a/b")), Some(FilesWhy::Failed));
        assert_eq!(why(&ask, listed("app", "..")), Some(FilesWhy::Failed));
    }

    #[test]
    fn a_guest_says_only_what_was_asked_of_a_watch_and_never_who() {
        let ask = FilesAsk::Watch {
            watch: FileWatchId::derive("w"),
            folders: Vec::new(),
            files: vec![HeldFile {
                path: "a".into(),
                version: None,
            }],
            marks: None,
        };
        let changed = |path: &str| FilesAnswer::Changed {
            folders: Vec::new(),
            files: vec![ChangedOnDisk {
                path: path.into(),
                version: Some("v".into()),
                by: Some(AgentId::derive("someone")),
            }],
            marks: false,
        };
        let FilesAnswer::Changed { files, .. } = checked(&ask, changed("a")) else {
            panic!("it changed");
        };
        assert_eq!(files[0].by, None);
        assert_eq!(why(&ask, changed("b")), Some(FilesWhy::Failed));
    }
}
