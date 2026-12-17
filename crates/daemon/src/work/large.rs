// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The contents Git LFS keeps beside a repository. A commit holds only a
//! short pointer to them, so a move takes the ones its commits and changes
//! point at along, when they're here. Nothing asks an LFS server for one.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::checkout::{files_in, Checkout};
use crate::changes::git::Git;
use crate::changes::snapshot::{Name, Snapshot};

/// The first line of a pointer, and the most bytes one has.
const POINTER: &str = "version https://git-lfs.github.com/spec/";
const MAX_POINTER: u64 = 1024;

/// The folder Git LFS keeps a checkout's contents in, which `lfs.storage`
/// may name. With `writes` one that the repository's own config names
/// doesn't count, since an agent can write that, and nothing is to land
/// outside the repository on its word.
pub(super) fn storage(checkout: &Checkout, writes: bool) -> Result<PathBuf, String> {
    let get = |scope: &[&str]| {
        let args = [&["config"], scope, &["--get", "lfs.storage"]].concat();
        checkout.git.maybe(args)
    };
    let own = writes && get(&["--local"])?.is_some();
    let named = if own { None } else { get(&[])? };
    // `join` keeps an absolute one as it is.
    let common = &checkout.tree.common;
    Ok(common.join(named.as_deref().unwrap_or("lfs")))
}

/// Where the content named `oid` is in a `storage` folder.
pub(super) fn place(storage: &Path, oid: &str) -> PathBuf {
    storage
        .join("objects")
        .join(&oid[..2])
        .join(&oid[2..4])
        .join(oid)
}

/// How many bytes the contents the commits in `range` point at have here.
pub(super) fn bytes(checkout: &Checkout, range: &[&str], theirs: &[u8]) -> Result<u64, String> {
    let storage = storage(checkout, false)?;
    if !storage.is_dir() {
        return Ok(0);
    }
    let found = pointed(checkout, None, range, theirs)?;
    Ok(found
        .iter()
        .filter(|(oid, _)| place(&storage, oid).is_file())
        .fold(0, |sum, (_, size)| sum.saturating_add(*size)))
}

/// The contents that the files in `range` point at, by their SHA-256, with
/// their sizes. `taken` holds objects the repository doesn't.
pub(super) fn pointed(
    checkout: &Checkout,
    taken: Option<&Snapshot>,
    range: &[&str],
    theirs: &[u8],
) -> Result<BTreeMap<String, u64>, String> {
    let git = &checkout.git;
    let run = |args: &[&str], input: Vec<u8>| {
        let mut command = git.command(args);
        if let Some(taken) = taken {
            taken.hand_to(&mut command);
        }
        git.must(command, Some(input))
    };
    let mut args = vec![
        "rev-list",
        "--objects",
        "--no-object-names",
        "--missing=allow-any",
    ];
    args.extend(range);
    let ids = run(&args, theirs.to_vec())?;
    let check = [
        "cat-file",
        "--batch-check=%(objectname) %(objecttype) %(objectsize)",
    ];
    let listed = run(&check, ids)?;
    let mut small = Vec::new();
    for line in String::from_utf8_lossy(&listed).lines() {
        let mut parts = line.split(' ');
        let (Some(id), Some("blob"), Some(size)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        if size.parse().is_ok_and(|size: u64| size <= MAX_POINTER) {
            small.extend_from_slice(id.as_bytes());
            small.push(b'\n');
        }
    }
    let printed = run(&["cat-file", "--batch"], small)?;
    Ok(contents(&printed).filter_map(pointer).collect())
}

/// The files in the tree `files` that are pointers, each with what it
/// points at.
pub(super) fn pointers_in(git: &Git<'_>, files: &str) -> Result<Vec<(Name, String)>, String> {
    let mut small = files_in(git, None, files)?;
    small.retain(|file| file.mode.starts_with("100") && file.bytes <= MAX_POINTER);
    if small.is_empty() {
        return Ok(Vec::new());
    }
    let mut ids = Vec::new();
    for file in &small {
        ids.extend_from_slice(file.id.as_bytes());
        ids.push(b'\n');
    }
    let printed = git.must(git.command(["cat-file", "--batch"]), Some(ids))?;
    let found = small.into_iter().zip(contents(&printed));
    Ok(found
        .filter_map(|(file, content)| Some((file.name, pointer(content)?.0)))
        .collect())
}

/// The contents in what `cat-file --batch` printed: a line with each one's
/// name, type and size, then its bytes and a line break.
fn contents(printed: &[u8]) -> impl Iterator<Item = &[u8]> {
    let mut rest = printed;
    std::iter::from_fn(move || {
        let end = rest.iter().position(|&byte| byte == b'\n')?;
        let size: usize = std::str::from_utf8(&rest[..end])
            .ok()?
            .rsplit(' ')
            .next()?
            .parse()
            .ok()?;
        let body = rest.get(end + 1..end + 1 + size)?;
        rest = rest.get(end + 2 + size..).unwrap_or_default();
        Some(body)
    })
}

/// What a pointer points at, or none for a file that isn't one.
fn pointer(content: &[u8]) -> Option<(String, u64)> {
    let text = std::str::from_utf8(content).ok()?;
    if !text.starts_with(POINTER) {
        return None;
    }
    let value = |key: &str| text.lines().find_map(|line| line.strip_prefix(key));
    let oid = value("oid sha256:").filter(|oid| is_oid(oid))?;
    let size = value("size ")?.trim().parse().ok()?;
    Some((oid.to_owned(), size))
}

/// Whether `text` is a SHA-256 in hex, as these contents are named.
pub(super) fn is_oid(text: &str) -> bool {
    text.len() == 64 && super::checkout::is_object(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pointer_names_what_it_points_at_and_nothing_else_does() {
        let oid = "4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393";
        let text =
            format!("version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize 12\n");
        assert_eq!(pointer(text.as_bytes()), Some((oid.to_owned(), 12)));
        for bad in [
            "hello".to_owned(),
            text.replace(oid, "../../etc/passwd"),
            text.replace("size 12", "size many"),
            format!("x{text}"),
        ] {
            assert_eq!(pointer(bad.as_bytes()), None, "{bad}");
        }
    }

    #[test]
    fn a_batch_gives_each_content_whole() {
        let printed = b"aa blob 3\na\nb\nbb blob 0\n\ncc missing\n";
        let found: Vec<&[u8]> = contents(printed).collect();
        assert_eq!(found, [&b"a\nb"[..], &b""[..]]);
    }
}
