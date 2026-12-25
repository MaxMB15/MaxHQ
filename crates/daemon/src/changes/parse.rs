// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Reads what git printed: the changed files from `git diff -z --raw
//! --numstat`, each file's part of a patch, and a branch's commits.

use std::collections::HashMap;

use maxhq_protocol::changes::{ChangedFile, ChangedPath, ChangesCommit};
use maxhq_protocol::pulls::PullFileStatus;
use maxhq_protocol::time::Timestamp;

/// The commits in what `git rev-list --format=%H%x00%ct%x00%s` printed. Git
/// puts a line of its own before each, which has no NUL.
pub(super) fn commits(listed: &str) -> Vec<ChangesCommit> {
    listed
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\0');
            let (id, at, title) = (parts.next()?, parts.next()?, parts.next()?);
            Some(ChangesCommit {
                id: id.to_owned(),
                title: title.to_owned(),
                at: Timestamp(at.parse::<u64>().ok()?.saturating_mul(1_000)),
            })
        })
        .collect()
}

/// The changed files in what `git diff -z --raw --numstat` printed. The
/// raw records come first and say how each file changed, and the counts
/// follow in the same order. A path that isn't UTF-8 is left out, since
/// nothing could ask for it by name.
pub(super) fn files(stdout: &[u8]) -> Vec<ChangedFile> {
    let mut fields = stdout.split(|&byte| byte == 0);
    let mut files: Vec<ChangedFile> = Vec::new();
    let mut by_path: HashMap<String, usize> = HashMap::new();
    while let Some(field) = fields.next() {
        if let Some(raw) = field.strip_prefix(b":") {
            // ":100644 100644 4cb29ea 0000000 R100", then the path, or both
            // paths of a move.
            let letter = raw
                .rsplit(|&byte| byte == b' ')
                .next()
                .and_then(|status| status.first())
                .copied();
            let moved = matches!(letter, Some(b'R' | b'C'));
            let from = if moved { fields.next().map(text) } else { None };
            let Some(path) = fields.next().map(text) else {
                break;
            };
            let (Some(path), from) = (path, from.flatten()) else {
                continue;
            };
            let modes: Vec<&[u8]> = raw.split(|&byte| byte == b' ').take(2).collect();
            // A conflict can list a file twice, once for what's in the
            // folder.
            if by_path.contains_key(&path) {
                continue;
            }
            by_path.insert(path.clone(), files.len());
            files.push(ChangedFile {
                path,
                from,
                status: status(letter, &modes),
                additions: 0,
                deletions: 0,
                binary: false,
                untracked: false,
                conflict: false,
                secret: false,
                stamp: None,
            });
        } else if !field.is_empty() {
            // "1\t2\tpath", or "1\t2\t" and then both paths of a move. A
            // binary file has dashes.
            let mut parts = field.splitn(3, |&byte| byte == b'\t');
            let (Some(added), Some(deleted), Some(path)) =
                (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            let path = if path.is_empty() {
                fields.next();
                fields.next().and_then(text)
            } else {
                text(path)
            };
            let Some(file) = path
                .and_then(|path| by_path.get(&path))
                .and_then(|&at| files.get_mut(at))
            else {
                continue;
            };
            file.binary = added == b"-";
            file.additions = count(added);
            file.deletions = count(deleted);
            // Git calls a file whose mode alone changed modified too.
            if file.status == PullFileStatus::Changed
                && (file.binary || file.additions > 0 || file.deletions > 0)
            {
                file.status = PullFileStatus::Modified;
            }
        }
    }
    files
}

fn text(bytes: &[u8]) -> Option<String> {
    std::str::from_utf8(bytes).ok().map(str::to_owned)
}

fn count(bytes: &[u8]) -> u32 {
    std::str::from_utf8(bytes)
        .ok()
        .and_then(|digits| digits.parse().ok())
        .unwrap_or(0)
}

/// What git's letter means. A modified file whose mode differs may have
/// changed in nothing else, which its counts say.
fn status(letter: Option<u8>, modes: &[&[u8]]) -> PullFileStatus {
    match letter {
        Some(b'A') => PullFileStatus::Added,
        Some(b'D') => PullFileStatus::Removed,
        Some(b'R') => PullFileStatus::Renamed,
        Some(b'C') => PullFileStatus::Copied,
        Some(b'M') if matches!(modes, [before, after] if before != after) => {
            PullFileStatus::Changed
        }
        _ => PullFileStatus::Modified,
    }
}

/// Each file's part of a patch.
pub(super) struct Sections {
    /// The paths in the order their parts came.
    order: Vec<ChangedPath>,
    parts: HashMap<ChangedPath, String>,
}

impl Sections {
    /// A file's part, once.
    pub(super) fn take(&mut self, path: &ChangedPath) -> Option<String> {
        self.parts.remove(path)
    }

    /// Drops the part that came last.
    pub(super) fn remove_last(&mut self) {
        if let Some(last) = self.order.pop() {
            self.parts.remove(&last);
        }
    }
}

/// Splits a patch of `paths` into each file's part. Lines of a file's
/// content start with a space or a sign, so a line that starts with `diff
/// --git ` is a header, and the headers these paths make are known. A part
/// under any other header, such as a name git puts in quotes, is left out.
/// A file that became a link has two parts, which stay together.
pub(super) fn sections(patch: &str, paths: &[ChangedPath]) -> Sections {
    let known: HashMap<String, &ChangedPath> = paths
        .iter()
        .map(|one| {
            let from = one.from.as_ref().unwrap_or(&one.path);
            (format!("diff --git a/{from} b/{}", one.path), one)
        })
        .collect();
    let mut order: Vec<ChangedPath> = Vec::new();
    let mut parts: HashMap<ChangedPath, String> = HashMap::new();
    let mut current: Option<&ChangedPath> = None;
    for line in patch.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            current = known.get(line.trim_end_matches(['\n', '\r'])).copied();
            if let Some(path) = current
                && order.last() != Some(path)
            {
                order.push(path.clone());
            }
        }
        if let Some(path) = current {
            parts.entry(path.clone()).or_default().push_str(line);
        }
    }
    Sections { order, parts }
}

/// Whether a file's part says it's binary in place of showing lines.
pub(super) fn is_binary(part: &str) -> bool {
    part.lines()
        .take_while(|line| !line.starts_with("@@"))
        .any(|line| line.starts_with("Binary files ") && line.ends_with(" differ"))
}
