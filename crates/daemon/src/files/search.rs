// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Looks for text in the files, and for files by name. A search runs on its
//! own, on half the cores, and keeps what it found until it's asked for. It
//! stops when nobody asks for a few seconds, so one whose window closed ends
//! by itself. Each file is opened from the checkout's top down like any
//! other, whatever the walk that named it went through.
//!
//! The names of the files stay in memory while you go to one by name, since
//! each letter you type asks again. They're read anew behind your back once
//! they're a moment old.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::{WalkBuilder, WalkState};
use maxhq_core::find::PathRanker;
use maxhq_core::secret_names;
use maxhq_protocol::files::{
    FilesAnswer, FilesWhy, FoundFile, FoundLine, FoundSpan, TextQuery, MAX_EDITED_FILE,
    MAX_FOUND_TEXT, MAX_SEARCH_LINES, MAX_TEXT_QUERY,
};
use maxhq_protocol::find::{PathKind, PathMatch};
use maxhq_protocol::ids::FileSearchId;
use regex::{Regex, RegexBuilder};
use tokio::sync::Notify;

use super::place::Place;
use super::{text, No, ANSWER_IN, TOO_LONG, TURNS};
use crate::checkout::{Files, Kind, RelPath};
use crate::folders::in_turn;
use crate::guarded::guarded;

/// How long an ask waits for more before it answers with nothing.
const WAIT: Duration = Duration::from_secs(10);

/// How long what's found gathers before it goes out, so a search with many
/// results takes a few answers and not hundreds.
const GATHER: Duration = Duration::from_millis(60);

/// How long a search goes on with nobody asking.
const UNASKED: Duration = Duration::from_secs(5);

/// How many names go by between looks at whether to stop.
const STOP_EVERY: u32 = 32;

/// How many searches run at once. A newer one stops the oldest.
const AT_ONCE: usize = 2;

/// The most lines one answer hands over, which keeps it inside a message
/// from a container.
const MAX_BATCH: usize = 1_000;

/// The most patterns to include or exclude.
const MAX_PATTERNS: usize = 100;

/// How much of a long line shows before its first match, in UTF-16 units.
const LEAD: usize = 60;

/// The most memory a pattern may take once it's compiled.
const MAX_PATTERN: usize = 4 * 1024 * 1024;

/// How often a pattern may match nothing in a line before the rest of the line
/// is passed over.
const MAX_NOTHING: usize = 10_000;

/// The most files whose names are kept.
const MAX_NAMES: usize = 500_000;

/// How old the names may be before they're read again.
const FRESH: Duration = Duration::from_secs(2);

/// How long the names stay after the last ask.
const NAMES_KEPT: Duration = Duration::from_secs(60);

/// One search.
struct Search {
    found: Mutex<Buffer>,
    /// Wakes the ask that waits.
    news: Notify,
    stop: AtomicBool,
}

struct Buffer {
    files: Vec<FoundFile>,
    done: bool,
    truncated: bool,
    /// When it was last asked, or none while an ask waits.
    asked: Option<Instant>,
    began: Instant,
}

/// What the search's threads count together.
#[derive(Default)]
struct Counts {
    lines: AtomicUsize,
    secrets: AtomicU32,
}

type Searches = HashMap<FileSearchId, (Arc<Search>, Arc<Counts>)>;

static SEARCHES: Mutex<Option<Searches>> = Mutex::new(None);

fn searches() -> MutexGuard<'static, Option<Searches>> {
    SEARCHES.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Search {
    fn lock(&self) -> MutexGuard<'_, Buffer> {
        self.found.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stops(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
            || self.lock().asked.is_some_and(|at| at.elapsed() > UNASKED)
    }
}

/// Answers a search with what it found since the last ask, starting it at the
/// first.
pub(super) async fn search(
    at: (PathBuf, Option<String>),
    id: FileSearchId,
    query: TextQuery,
) -> Result<FilesAnswer, No> {
    let there = searches().get_or_insert_default().get(&id).cloned();
    let (search, counts) = match there {
        Some(there) => there,
        None => start(at, id, query).await?,
    };
    let until = tokio::time::Instant::now() + WAIT;
    search.lock().asked = None;
    // However this ends, the search hears that nobody waits.
    let _asked = Asked(&search);
    loop {
        let ready = {
            let found = search.lock();
            found.done || !found.files.is_empty()
        };
        if ready {
            break;
        }
        if tokio::time::timeout_at(until, search.news.notified())
            .await
            .is_err()
        {
            break;
        }
    }
    if !search.lock().done {
        tokio::time::sleep(GATHER).await;
    }
    let mut found = search.lock();
    let mut lines = 0;
    let fits = (found.files.iter())
        .take_while(|file| {
            let first = lines == 0;
            lines += file.lines.len();
            first || lines <= MAX_BATCH
        })
        .count();
    let files: Vec<FoundFile> = found.files.drain(..fits).collect();
    let done = found.done && found.files.is_empty();
    let truncated = found.truncated;
    drop(found);
    if done {
        forget(id);
    }
    Ok(FilesAnswer::Found {
        files,
        done,
        truncated,
        secrets: counts.secrets.load(Ordering::Relaxed),
    })
}

struct Asked<'a>(&'a Search);

impl Drop for Asked<'_> {
    fn drop(&mut self) {
        self.0.lock().asked = Some(Instant::now());
    }
}

/// Stops a search.
pub(super) fn stop(id: FileSearchId) {
    if let Some((search, _)) = forget(id) {
        search.stop.store(true, Ordering::Relaxed);
    }
}

fn forget(id: FileSearchId) -> Option<(Arc<Search>, Arc<Counts>)> {
    searches().as_mut()?.remove(&id)
}

async fn start(
    (cwd, top): (PathBuf, Option<String>),
    id: FileSearchId,
    query: TextQuery,
) -> Result<(Arc<Search>, Arc<Counts>), No> {
    let open = move || Ok(Place::open(&cwd, top.as_deref()));
    let place = in_turn(&TURNS, ANSWER_IN, TOO_LONG, open)
        .await
        .map_err(|reason| No::new(FilesWhy::Unreachable, reason))??;
    let pattern = pattern(&query)?;
    let include = globs(&query.include)?;
    let exclude = globs(&query.exclude)?;
    let search = Arc::new(Search {
        found: Mutex::new(Buffer {
            files: Vec::new(),
            done: query.text.is_empty(),
            truncated: false,
            asked: None,
            began: Instant::now(),
        }),
        news: Notify::new(),
        stop: AtomicBool::new(false),
    });
    let counts = Arc::new(Counts::default());
    {
        let mut all = searches();
        let all = all.get_or_insert_default();
        // What ended with nobody asking goes too.
        all.retain(|_, (one, _)| !one.stops());
        while all.len() >= AT_ONCE {
            let oldest = all.iter().min_by_key(|(_, (one, _))| one.lock().began);
            let Some(oldest) = oldest.map(|(id, _)| *id) else {
                break;
            };
            if let Some((one, _)) = all.remove(&oldest) {
                one.stop.store(true, Ordering::Relaxed);
            }
        }
        all.insert(id, (Arc::clone(&search), Arc::clone(&counts)));
    }
    let look = Look {
        pattern,
        include,
        exclude,
        ignored: query.ignored,
        search: Arc::clone(&search),
        counts: Arc::clone(&counts),
    };
    tokio::spawn(async move {
        let search = Arc::clone(&look.search);
        let _ = tokio::task::spawn_blocking(move || look.run(&place)).await;
        search.lock().done = true;
        search.news.notify_one();
        // What nobody comes for goes.
        while !search.stops() && searches().as_ref().is_some_and(|all| all.contains_key(&id)) {
            tokio::time::sleep(UNASKED).await;
        }
        let mut all = searches();
        if let Some(all) = &mut *all
            && all
                .get(&id)
                .is_some_and(|(one, _)| Arc::ptr_eq(one, &search))
        {
            all.remove(&id);
        }
    });
    Ok((search, counts))
}

/// What to look for.
struct Pattern {
    /// In one line.
    line: Regex,
    /// In a whole text, where it matches at least what it does in a line. None
    /// for a pattern that names the text's own ends, which a line's aren't.
    anywhere: Option<Regex>,
}

fn pattern(query: &TextQuery) -> Result<Pattern, No> {
    if query.text.chars().count() > MAX_TEXT_QUERY {
        return Err(No::new(
            FilesWhy::Invalid,
            format!("Look for at most {MAX_TEXT_QUERY} characters."),
        ));
    }
    let mut text = if query.regex {
        format!("(?:{})", query.text)
    } else {
        regex::escape(&query.text)
    };
    if query.word {
        text = format!(r"\b{{start-half}}{text}\b{{end-half}}");
    }
    let build = |lines: bool| {
        RegexBuilder::new(&text)
            .case_insensitive(!query.case)
            .multi_line(lines)
            .size_limit(MAX_PATTERN)
            .dfa_size_limit(MAX_PATTERN)
            .build()
            .map_err(|_| {
                No::new(
                    FilesWhy::Invalid,
                    "That pattern doesn't read as a regular expression.",
                )
            })
    };
    let ends = query.regex && (query.text.contains(r"\A") || query.text.contains(r"\z"));
    Ok(Pattern {
        line: build(false)?,
        anywhere: if ends { None } else { Some(build(true)?) },
    })
}

/// Patterns as `.gitignore` writes them, or none without any.
fn globs(patterns: &[String]) -> Result<Option<Gitignore>, No> {
    let bad = |pattern: &str| No::new(FilesWhy::Invalid, format!("{pattern} isn't a pattern."));
    if patterns.len() > MAX_PATTERNS {
        return Err(No::new(FilesWhy::Invalid, "There are too many patterns."));
    }
    let mut builder = GitignoreBuilder::new("/");
    let mut any = false;
    for pattern in patterns {
        let pattern = pattern.trim();
        if pattern.is_empty() {
            continue;
        }
        any = true;
        // As people write one for a folder here, which git takes for a file's
        // name.
        let pattern = pattern.strip_prefix("./").unwrap_or(pattern);
        builder.add_line(None, pattern).map_err(|_| bad(pattern))?;
    }
    if !any {
        return Ok(None);
    }
    builder
        .build()
        .map(Some)
        .map_err(|err| bad(&err.to_string()))
}

/// A search as its threads see it.
struct Look {
    pattern: Pattern,
    include: Option<Gitignore>,
    exclude: Option<Gitignore>,
    ignored: bool,
    search: Arc<Search>,
    counts: Arc<Counts>,
}

impl Look {
    fn run(&self, place: &Place) {
        if self.search.lock().done {
            return;
        }
        let root = place.path().to_owned();
        walk(place, self.ignored, || {
            // Each thread keeps the folders on the way to its last file open.
            let mut files = Files::open(&root).ok();
            let mut seen = 0u32;
            Box::new(move |path, folder| {
                seen = seen.wrapping_add(1);
                if seen.is_multiple_of(STOP_EVERY) && self.search.stops() {
                    return WalkState::Quit;
                }
                if (self.exclude.as_ref()).is_some_and(|it| it.matched(path, folder).is_ignore()) {
                    return WalkState::Skip;
                }
                if folder {
                    return WalkState::Continue;
                }
                let wanted =
                    |it: &Gitignore| it.matched_path_or_any_parents(path, false).is_ignore();
                if !self.include.as_ref().is_none_or(wanted) {
                    return WalkState::Continue;
                }
                if let Some(files) = &mut files {
                    self.look(files, path);
                }
                if self.counts.lines.load(Ordering::Relaxed) >= MAX_SEARCH_LINES {
                    self.search.lock().truncated = true;
                    return WalkState::Quit;
                }
                WalkState::Continue
            })
        });
    }

    /// Looks in one file.
    fn look(&self, files: &mut Files, path: &str) {
        let Some(rel) = RelPath::new(path.as_bytes()) else {
            return;
        };
        if secret_names::looks_secret(path) {
            self.counts.secrets.fetch_add(1, Ordering::Relaxed);
            return;
        }
        let bytes = match files.read(&rel, MAX_EDITED_FILE as u64) {
            Ok(Some(contents)) if contents.kind != Kind::Link => contents.bytes,
            Err(crate::checkout::Why::Secret) => {
                self.counts.secrets.fetch_add(1, Ordering::Relaxed);
                return;
            }
            _ => return,
        };
        let lines = self.lines(&bytes);
        if lines.is_empty() {
            return;
        }
        let before = self.counts.lines.fetch_add(lines.len(), Ordering::Relaxed);
        let mut lines = lines;
        lines.truncate(MAX_SEARCH_LINES.saturating_sub(before));
        if lines.is_empty() {
            return;
        }
        self.search.lock().files.push(FoundFile {
            path: path.to_owned(),
            lines,
        });
        self.search.news.notify_one();
    }

    /// The lines of a file that match.
    fn lines(&self, bytes: &[u8]) -> Vec<FoundLine> {
        // Most files are plain text and most hold no match, so that's found
        // out without taking their lines apart. A pattern may match across
        // lines here, and then the lines say no.
        if let Ok(text) = std::str::from_utf8(bytes)
            && !text.contains('\r')
            && !text.starts_with('\u{feff}')
        {
            let none = (self.pattern.anywhere.as_ref()).is_some_and(|it| !it.is_match(text));
            if none || text::is_binary(bytes) {
                return Vec::new();
            }
            return self.in_text(text);
        }
        text::read(bytes).map_or_else(Vec::new, |text| self.in_text(&text.text))
    }

    fn in_text(&self, text: &str) -> Vec<FoundLine> {
        let mut found = Vec::new();
        for (n, line) in text.split('\n').enumerate() {
            // A pattern can look at the whole line at each character only to
            // match nothing there, so it ends when the search does.
            let (mut looks, mut nothing) = (0u32, 0);
            let mut matches = (self.pattern.line.find_iter(line))
                .take_while(|it| {
                    looks = looks.wrapping_add(1);
                    nothing += usize::from(it.is_empty());
                    let looks_up = it.is_empty() || looks.is_multiple_of(STOP_EVERY);
                    nothing < MAX_NOTHING && !(looks_up && self.search.stops())
                })
                .filter(|it| !it.is_empty())
                .map(|it| it.range())
                .peekable();
            if matches.peek().is_some() {
                found.push(line_of(n, line, matches));
                if found.len() >= MAX_SEARCH_LINES {
                    break;
                }
            }
        }
        found
    }
}

/// A line with where it matches, cut to the part around the first match when
/// it's long. Everything counts in UTF-16 units, as the app does.
fn line_of(
    n: usize,
    line: &str,
    matches: impl Iterator<Item = std::ops::Range<usize>>,
) -> FoundLine {
    let mut spans = Vec::new();
    // Units up to a byte, counted on from the last one asked for.
    let (mut at, mut units) = (0, 0);
    let mut count = |to: usize| {
        units += line[at..to].encode_utf16().count();
        at = to;
        units
    };
    for one in matches.take(MAX_FOUND_TEXT) {
        let from = count(one.start);
        spans.push((from, count(one.end)));
    }
    let first = spans.first().map_or(0, |(from, _)| *from);
    let start = first.saturating_sub(LEAD);
    let mut text = String::new();
    let (mut before, mut taken) = (0, 0);
    // Short lines stay whole.
    let whole = line.len() <= MAX_FOUND_TEXT;
    for c in line.chars() {
        let width = c.len_utf16();
        if !whole && taken == 0 && before < start {
            before += width;
            continue;
        }
        if taken + width > MAX_FOUND_TEXT {
            break;
        }
        text.push(c);
        taken += width;
    }
    let small = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
    FoundLine {
        line: small(n + 1),
        text,
        before: small(before),
        spans: (spans.into_iter())
            .map(|(from, to)| {
                (
                    from.max(before) - before,
                    to.saturating_sub(before).min(taken),
                )
            })
            .filter(|(from, to)| from < to)
            .map(|(from, to)| FoundSpan {
                from: small(from),
                to: small(to),
            })
            .collect(),
    }
}

/// What a walk says of each name: its path from the top, and whether it's a
/// folder.
type Visit<'s> = Box<dyn FnMut(&str, bool) -> WalkState + Send + 's>;

/// Goes through the names in the files on half the cores, with a visitor of
/// each thread's own. It follows no link and goes into no `.git`, and with
/// `ignored` off leaves out what git ignores.
fn walk<'s>(place: &Place, ignored: bool, visitor: impl Fn() -> Visit<'s> + Sync) {
    let root = place.path();
    let home = std::env::home_dir();
    let picked = guarded(root, home.as_deref());
    let ignores = place.ignores();
    let threads = std::thread::available_parallelism().map_or(1, |all| (all.get() / 2).max(1));
    let walk = WalkBuilder::new(root)
        // [`Ignores`] says what's ignored, since the walk itself would open
        // anything called `.gitignore`.
        .standard_filters(false)
        .follow_links(false)
        .threads(threads)
        // The folders macOS asks about are passed over unless you picked one.
        .filter_entry(move |entry| {
            entry.file_name() != ".git"
                && (picked || entry.depth() == 0 || !guarded(entry.path(), home.as_deref()))
        })
        .build_parallel();
    walk.run(|| {
        let mut visit = visitor();
        let mut ignores = (!ignored).then(|| ignores.another());
        Box::new(move |entry| {
            let Ok(entry) = entry else {
                return WalkState::Continue;
            };
            let Some(kind) = entry.file_type() else {
                return WalkState::Continue;
            };
            if entry.depth() == 0 || !(kind.is_file() || kind.is_dir()) {
                return WalkState::Continue;
            }
            let path = entry
                .path()
                .strip_prefix(root)
                .ok()
                .and_then(super::place::slashed);
            let Some(path) = path else {
                return WalkState::Continue;
            };
            if (ignores.as_mut()).is_some_and(|it| it.ignored(&path, kind.is_dir())) {
                return WalkState::Skip;
            }
            visit(&path, kind.is_dir())
        })
    });
}

/// The names of the files in one checkout.
struct Names {
    root: PathBuf,
    all: Arc<Vec<String>>,
    read: Instant,
    asked: Instant,
    /// Whether they're being read again.
    reading: bool,
}

static NAMES: Mutex<Option<Names>> = Mutex::new(None);

fn names() -> MutexGuard<'static, Option<Names>> {
    NAMES.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The files whose names match `query`, best first.
pub(super) fn find(place: &Place, query: &str) -> Vec<PathMatch> {
    let kept = names()
        .as_mut()
        .filter(|it| it.root == place.path())
        .map(|it| {
            it.asked = Instant::now();
            let again = it.read.elapsed() > FRESH && !it.reading;
            it.reading |= again;
            (Arc::clone(&it.all), again)
        });
    let all = match kept {
        Some((all, again)) => {
            if again {
                let root = place.path().to_owned();
                std::thread::spawn(move || {
                    if let Ok(place) = Place::open(&root, root.to_str()) {
                        read_names(&place);
                    }
                });
            }
            all
        }
        None => read_names(place),
    };
    let query: String = query.chars().take(MAX_TEXT_QUERY).collect();
    let mut ranker = PathRanker::new(&query);
    for path in all.iter() {
        ranker.offer(path, PathKind::File);
    }
    ranker.finish()
}

fn read_names(place: &Place) -> Arc<Vec<String>> {
    let found = Mutex::new(Vec::new());
    walk(place, false, || {
        let mut own = Own {
            paths: Vec::new(),
            into: &found,
        };
        Box::new(move |path, folder| {
            if !folder {
                own.paths.push(path.to_owned());
            }
            if own.paths.len() >= MAX_NAMES {
                return WalkState::Quit;
            }
            WalkState::Continue
        })
    });
    let mut all = found.into_inner().unwrap_or_else(PoisonError::into_inner);
    all.sort_unstable();
    all.truncate(MAX_NAMES);
    let all = Arc::new(all);
    let now = Instant::now();
    *names() = Some(Names {
        root: place.path().to_owned(),
        all: Arc::clone(&all),
        read: now,
        asked: now,
        reading: false,
    });
    all
}

/// One thread's names, handed over when it ends.
struct Own<'a> {
    paths: Vec<String>,
    into: &'a Mutex<Vec<String>>,
}

impl Drop for Own<'_> {
    fn drop(&mut self) {
        let mut into = self.into.lock().unwrap_or_else(PoisonError::into_inner);
        into.append(&mut self.paths);
    }
}

/// Lets go of the names once nobody asked for a while, and says when to look
/// again, or none when they're gone.
pub(super) fn forget_names() -> Option<Duration> {
    let mut names = names();
    let left = NAMES_KEPT.checked_sub(names.as_ref()?.asked.elapsed());
    if left.is_none() {
        *names = None;
    }
    left
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(line: &FoundLine) -> Vec<(u32, u32)> {
        line.spans.iter().map(|one| (one.from, one.to)).collect()
    }

    #[tokio::test]
    async fn a_stopped_search_ends_in_the_middle_of_a_line() {
        let dir = crate::testing::TempDir::new();
        // It matches nothing at each character, after a look at all the rest.
        std::fs::write(dir.path().join("long"), "a".repeat(400_000)).unwrap();
        let query = TextQuery {
            text: "(a.*!)?".into(),
            regex: true,
            case: true,
            word: false,
            include: Vec::new(),
            exclude: Vec::new(),
            ignored: true,
        };
        let id = FileSearchId::derive("long line");
        let root = maxhq_core::fs_ext::canonicalize(dir.path()).unwrap();
        let top = root.to_str().map(str::to_owned);
        let (search, _) = start((root, top), id, query).await.unwrap();
        let left = Arc::downgrade(&search);
        drop(search);
        tokio::time::sleep(Duration::from_millis(300)).await;
        stop(id);
        let until = Instant::now() + Duration::from_secs(8);
        while left.upgrade().is_some() {
            assert!(Instant::now() < until, "it goes on");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    #[test]
    fn a_match_is_counted_as_the_app_counts() {
        let line = line_of(4, "\u{1f600} caf\u{e9} x", std::iter::once(5..10));
        assert_eq!((line.line, line.before, spans(&line)), (5, 0, vec![(3, 7)]));
        let long = format!("{}needle{}", "\u{1f600}".repeat(300), "y".repeat(300));
        let line = line_of(0, &long, std::iter::once(1200..1206));
        assert_eq!(line.before, 540);
        assert_eq!(line.text.encode_utf16().count(), MAX_FOUND_TEXT);
        assert_eq!(spans(&line), [(60, 66)]);
        // One past what shows is left out, and one over its end is cut.
        let ends = line_of(0, &"x".repeat(400), [0..1, 250..300, 350..360].into_iter());
        assert_eq!(spans(&ends), [(0, 1), (250, 256)]);
    }
}
