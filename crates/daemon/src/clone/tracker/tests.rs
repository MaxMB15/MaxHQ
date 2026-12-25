// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem
// Portions copyright (c) 2026 T3 Tools Inc., see THIRD_PARTY_NOTICES

// Adapted from MIT-licensed code, see THIRD_PARTY_NOTICES: the redaction
// and discard fixtures. The clones with a fake git and a local bare repo
// are MaxHQ's.

//! The tracker, with a fake `git` that acts out a clone, and the real one
//! cloning a bare repo over file://.

use std::process::Command as StdCommand;
use std::time::Instant;

use super::*;
use crate::testing::TempDir;

/// How long a test waits for anything before failing.
const WAIT: Duration = crate::testing::PROGRAM_WITHIN;

/// What the sink heard.
#[derive(Clone, Debug, PartialEq)]
enum Heard {
    Show(CloneState),
    Done(PathBuf),
    Removed(PathBuf),
}

#[derive(Default)]
struct Recorder(Mutex<Vec<Heard>>);

impl Recorder {
    fn heard(&self) -> Vec<Heard> {
        self.0.lock().unwrap().clone()
    }

    #[cfg(unix)]
    fn last_state(&self) -> Option<CloneState> {
        self.heard()
            .into_iter()
            .rev()
            .find_map(|heard| match heard {
                Heard::Show(state) => Some(state),
                _ => None,
            })
    }

    /// Waits until what was heard passes `check`.
    async fn until(&self, what: &str, check: impl Fn(&[Heard]) -> bool) {
        let start = Instant::now();
        while !check(&self.heard()) {
            assert!(
                start.elapsed() < WAIT,
                "never heard {what}: {:?}",
                self.heard()
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

impl Sink for Recorder {
    fn show(&self, _clone: &Spec, progress: CloneProgress) {
        self.0.lock().unwrap().push(Heard::Show(progress.state));
    }

    fn done(&self, clone: &Spec) {
        self.0
            .lock()
            .unwrap()
            .push(Heard::Done(clone.folder.clone()));
    }

    fn removed(&self, clone: &Spec) {
        self.0
            .lock()
            .unwrap()
            .push(Heard::Removed(clone.folder.clone()));
    }
}

/// A tracker whose git runs `body` as a shell script, where `$into` is the
/// folder's name. Windows can't start a script by itself, so this and the
/// tests that use it are Unix only.
#[cfg(unix)]
fn fake(dir: &Path, body: &str) -> (Arc<Tracker>, Arc<Recorder>) {
    let program = dir.join("git");
    let into = r#"for into in "$@"; do :; done"#;
    fs::write(&program, format!("#!/bin/sh\n{into}\n{body}\n")).unwrap();
    maxhq_os::fsmode::set_mode(&program, 0o755).unwrap();
    tracker(program.into_os_string())
}

fn tracker(git: OsString) -> (Arc<Tracker>, Arc<Recorder>) {
    let sink = Arc::new(Recorder::default());
    let tracker = Tracker::stalling_after(
        DeviceId::derive("device"),
        git,
        sink.clone(),
        Duration::from_millis(200),
    );
    (tracker, sink)
}

fn project() -> ProjectId {
    ProjectId::derive("project")
}

/// A parent folder for clones, as the tracker names it.
fn parent(root: &TempDir) -> (String, PathBuf) {
    let parent = root.path().join("src");
    fs::create_dir(&parent).unwrap();
    let parent = maxhq_core::fs_ext::canonicalize(&parent).unwrap();
    (parent.to_str().unwrap().to_owned(), parent)
}

async fn start(tracker: &Arc<Tracker>, parent: &str, url: &str) -> Result<WorkspaceId, String> {
    tracker
        .start(
            project(),
            url.to_owned(),
            parent.to_owned(),
            "name".to_owned(),
            For::Project,
        )
        .await
}

/// [`start`], for an address nobody here has seen.
#[cfg(unix)]
async fn start_from_address(
    tracker: &Arc<Tracker>,
    parent: &str,
    url: &str,
) -> Result<WorkspaceId, String> {
    let (url, parent) = (url.to_owned(), parent.to_owned());
    tracker
        .start(project(), url, parent, "name".to_owned(), For::Address)
        .await
}

const URL: &str = "https://example.com/owner/name.git";

/// A fake clone that makes the checkout, says how far it got and waits.
#[cfg(unix)]
const HANGS: &str = r#"mkdir -p "$into/.git" && touch "$into/README.md"
printf 'Receiving objects:  42%% (42/100)\r' >&2
exec sleep 30"#;

#[test]
fn credentials_go_from_urls() {
    for (text, want) in [
        (
            "https://user:s3cret@github.com/octocat/hello-world.git",
            "https://github.com/octocat/hello-world.git",
        ),
        (
            "https://github.com/octocat/hello-world.git?access_token=s3cret",
            "https://github.com/octocat/hello-world.git",
        ),
        (
            "https://user:pa@rt@github.com/octocat/hello-world.git",
            "https://github.com/octocat/hello-world.git",
        ),
        (
            "fatal: repository 'https://example.com/owner/name.git/?token=a'b' not found",
            "fatal: repository 'https://example.com/owner/name.git/' not found",
        ),
        (
            "fatal: unable to access \"https://tok@example.com/x?y=1\": denied",
            "fatal: unable to access \"https://example.com/x\": denied",
        ),
        (
            "fatal: could not read Username for 'https://example.com': terminal prompts disabled",
            "fatal: could not read Username for 'https://example.com': terminal prompts disabled",
        ),
        (
            "me@example.com wrote a_https://u@h",
            "me@example.com wrote a_https://u@h",
        ),
    ] {
        assert_eq!(redact(text), want, "{text}");
    }
}

#[test]
fn a_query_after_the_host_gets_a_slash() {
    assert_eq!(
        normalize_url("https://example.com?token=a@b"),
        "https://example.com/?token=a@b"
    );
    assert_eq!(normalize_url(URL), URL);
    assert_eq!(
        normalize_url("git@example.com:owner/name"),
        "git@example.com:owner/name"
    );
}

#[test]
fn a_long_reason_is_cut_with_an_ellipsis() {
    assert_eq!(clamp("short", 10), "short");
    assert_eq!(clamp("abcdef", 4), "abc…");
    assert_eq!(clamp(&"é".repeat(5), 5), "ééééé");
}

#[test]
fn the_tail_keeps_the_last_lines_without_credentials() {
    let mut tail = Tail::default();
    assert_eq!((tail.reason().as_str(), tail.why), (NOT_CLONED, None));
    for line in [
        "Cloning into 'name'...",
        "  ",
        "one: No space left on device",
        "two\u{1b}[31m",
        "three",
        "fatal: unable to access 'https://user:tok@example.com/owner/name.git/': denied",
        "five",
    ] {
        tail.push(line);
    }
    assert_eq!(
        tail.reason(),
        "two[31m three fatal: unable to access 'https://example.com/owner/name.git/': denied five"
    );
    assert_eq!(tail.why, Some(CloneProblem::Space));
}

#[test]
fn a_destination_must_be_a_new_or_empty_folder() {
    let root = TempDir::new();
    let (parent, parent_path) = parent(&root);
    let folder = destination(&parent, "name").unwrap();
    assert_eq!(folder, parent_path.join("name"));
    assert_eq!(check_destination(&folder), Ok(false));
    fs::create_dir(&folder).unwrap();
    assert_eq!(check_destination(&folder), Ok(true));
    fs::write(folder.join("notes.txt"), "mine").unwrap();
    assert_eq!(
        check_destination(&folder),
        Err("Destination path already exists and is not empty.".to_owned())
    );
    let file = parent_path.join("file");
    fs::write(&file, "x").unwrap();
    assert_eq!(
        check_destination(&file),
        Err("Destination path already exists and is not a directory.".to_owned())
    );
    let made = destination(&format!("{parent}/new/deeper"), "name").unwrap();
    assert!(made.parent().unwrap().is_dir());
    for (parent, name) in [
        ("relative", "name"),
        (&format!("{parent}/../src") as &str, "name"),
        (&parent, ".."),
        (&parent, "a/b"),
        (&parent, ""),
        // Git's own folder of a repository around it.
        (&parent, ".git"),
        (&parent, ".GIT"),
        (&format!("{parent}/.git/hooks") as &str, "name"),
    ] {
        assert!(destination(parent, name).is_err(), "{parent} {name}");
    }
}

#[test]
fn only_what_the_clone_made_is_discarded() {
    let root = TempDir::new();
    let mut spec = Spec::testing(
        WorkspaceId::derive("name"),
        project(),
        root.path().join("new/deeper/name"),
    );
    spec.above = missing(&root.path().join("new/deeper"));
    assert_eq!(
        spec.above,
        [root.path().join("new/deeper"), root.path().join("new")]
    );
    let partial = || {
        fs::create_dir_all(spec.staged().join(".git")).unwrap();
        fs::write(spec.staged().join("README.md"), "# hello-world").unwrap();
    };
    partial();
    assert_eq!(discard(&spec), Ok(()));
    assert!(!root.path().join("new").exists());
    assert_eq!(discard(&spec), Ok(()), "there's nothing left to discard");

    // What came to the place, or beside it, stays.
    partial();
    fs::create_dir(&spec.folder).unwrap();
    fs::write(spec.folder.join("notes.txt"), "keep me").unwrap();
    assert_eq!(discard(&spec), Ok(()));
    assert!(!spec.staged().exists());
    assert!(spec.folder.join("notes.txt").exists());
}

#[test]
fn a_finished_clone_never_replaces_what_came_to_its_place() {
    let root = TempDir::new();
    let cloned = root.path().join("cloned");
    let folder = root.path().join("name");
    fs::create_dir(&cloned).unwrap();
    fs::write(cloned.join("README.md"), "# name").unwrap();

    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("notes.txt"), "keep me").unwrap();
    assert!(place(&cloned, &folder).is_err());
    assert_eq!(
        fs::read_to_string(folder.join("notes.txt")).unwrap(),
        "keep me"
    );
    fs::remove_dir_all(&folder).unwrap();
    fs::write(&folder, "a file").unwrap();
    assert!(place(&cloned, &folder).is_err());
    fs::remove_file(&folder).unwrap();

    // An empty folder is as good as none.
    fs::create_dir(&folder).unwrap();
    assert_eq!(place(&cloned, &folder), Ok(()));
    assert!(folder.join("README.md").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_clone_shows_its_progress_until_it_stalls_and_cancel_takes_it_away() {
    let root = TempDir::new();
    let (parent, parent_path) = parent(&root);
    let (tracker, sink) = fake(root.path(), HANGS);
    let workspace = start(&tracker, &parent, URL).await.unwrap();
    assert_eq!(sink.heard()[0], Heard::Show(connecting()));
    sink.until("the stall", |heard| {
        heard.contains(&Heard::Show(CloneState::Cloning {
            stage: CloneStage::Receiving,
            percent: Some(42),
            stalled: true,
        }))
    })
    .await;
    assert!(sink.heard().contains(&Heard::Show(CloneState::Cloning {
        stage: CloneStage::Receiving,
        percent: Some(42),
        stalled: false,
    })));
    assert_eq!(
        start(&tracker, &parent, URL).await,
        Err("A clone into this destination is already in progress.".to_owned())
    );

    tracker.cancel(workspace).await.unwrap();
    assert_eq!(sink.last_state(), Some(CloneState::Canceled));
    assert_eq!(fs::read_dir(&parent_path).unwrap().count(), 0);
    assert_eq!(
        tracker.cancel(workspace).await,
        Err("That clone isn't running.".to_owned())
    );

    tracker.remove(workspace).await.unwrap();
    assert_eq!(
        sink.heard().last(),
        Some(&Heard::Removed(parent_path.join("name")))
    );
    assert_eq!(tracker.retry(workspace).await, Err(UNKNOWN.to_owned()));
}

#[cfg(unix)]
#[tokio::test]
async fn a_url_cant_start_a_program_git_finds_by_its_name() {
    let root = TempDir::new();
    let (parent, _) = parent(&root);
    let helpers = root.path().join("helpers");
    fs::create_dir(&helpers).unwrap();
    let ran = root.path().join("ran");
    let helper = helpers.join("git-remote-evil");
    let text = format!("#!/bin/sh\ntouch '{}'\nexit 1\n", ran.display());
    fs::write(&helper, text).unwrap();
    maxhq_os::fsmode::set_mode(&helper, 0o755).unwrap();
    let body = format!(
        "PATH='{}':\"$PATH\"\nexport PATH\nexec git \"$@\"",
        helpers.display()
    );
    let (tracker, sink) = fake(root.path(), &body);
    start(&tracker, &parent, "evil::x").await.unwrap();
    sink.until("the failure", |heard| {
        matches!(heard.last(), Some(Heard::Show(CloneState::Failed { .. })))
    })
    .await;
    assert!(!ran.exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_failed_clone_says_why_and_a_retry_starts_it_again() {
    let root = TempDir::new();
    let (parent, parent_path) = parent(&root);
    let marker = root.path().join("tried");
    let body = format!(
        r#"if [ -e '{marker}' ]; then mkdir -p "$into/.git"; exit 0; fi
touch '{marker}'
mkdir -p "$into/.git"
echo "Cloning into '$into'..." >&2
echo "fatal: unable to access 'https://user:tok@example.com/owner/name.git/': denied" >&2
exit 128"#,
        marker = marker.display()
    );
    let (tracker, sink) = fake(root.path(), &body);
    let workspace = start(&tracker, &parent, URL).await.unwrap();
    sink.until("the failure", |heard| {
        matches!(heard.last(), Some(Heard::Show(CloneState::Failed { .. })))
    })
    .await;
    assert_eq!(
        sink.last_state(),
        Some(CloneState::Failed {
            reason: "fatal: unable to access 'https://example.com/owner/name.git/': denied"
                .to_owned(),
            why: None,
        })
    );
    assert_eq!(fs::read_dir(&parent_path).unwrap().count(), 0);
    assert_eq!(
        tracker.cancel(workspace).await,
        Err("That clone isn't running.".to_owned())
    );

    tracker.retry(workspace).await.unwrap();
    let folder = parent_path.join("name");
    sink.until("the clone", |heard| {
        heard.contains(&Heard::Done(folder.clone()))
    })
    .await;
    assert!(folder.join(".git").is_dir());
    assert_eq!(tracker.remove(workspace).await, Err(UNKNOWN.to_owned()));
}

#[cfg(unix)]
#[tokio::test]
async fn removing_a_running_clone_stops_it() {
    let root = TempDir::new();
    let (parent, parent_path) = parent(&root);
    let (tracker, sink) = fake(root.path(), HANGS);
    let workspace = start(&tracker, &parent, URL).await.unwrap();
    let folder = parent_path.join("name");
    sink.until("the progress", |heard| heard.len() > 1).await;
    tracker.remove(workspace).await.unwrap();
    assert_eq!(sink.heard().last(), Some(&Heard::Removed(folder.clone())));
    assert!(!folder.exists());
    // The folder is free for another clone.
    start(&tracker, &parent, URL).await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn an_empty_folder_that_was_there_stays_after_a_cancel() {
    let root = TempDir::new();
    let (parent, parent_path) = parent(&root);
    let folder = parent_path.join("name");
    fs::create_dir(&folder).unwrap();
    let (tracker, sink) = fake(root.path(), HANGS);
    let workspace = start(&tracker, &parent, URL).await.unwrap();
    sink.until("the progress", |heard| heard.len() > 1).await;
    tracker.cancel(workspace).await.unwrap();
    assert!(folder.is_dir());
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
}

/// Runs git in `dir` without the user's config.
fn git(dir: &Path, args: &[&str]) {
    let status = StdCommand::new("git")
        .current_dir(dir)
        .args(["-c", "user.name=Dev", "-c", "user.email=dev@example.com"])
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env_remove("GIT_DIR")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_WORK_TREE")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

#[tokio::test]
async fn git_clones_a_local_bare_repo() {
    let root = TempDir::new();
    let (parent, parent_path) = parent(&root);
    let source = root.path().join("source");
    fs::create_dir(&source).unwrap();
    git(&source, &["init", "-q"]);
    fs::write(source.join("README.md"), "# name\n").unwrap();
    git(&source, &["add", "README.md"]);
    git(&source, &["commit", "-q", "-m", "first"]);
    git(
        root.path(),
        &["clone", "-q", "--bare", "source", "bare.git"],
    );
    // `file:///C:/...` on Windows, as `file:///tmp/...` on Unix.
    let bare = maxhq_core::skills::path_text(&root.path().join("bare.git"));
    let url = if bare.starts_with('/') {
        format!("file://{bare}")
    } else {
        format!("file:///{bare}")
    };

    let (tracker, sink) = tracker(OsString::from("git"));
    start(&tracker, &parent, &url).await.unwrap();
    let folder = parent_path.join("name");
    sink.until("the clone", |heard| {
        heard.contains(&Heard::Done(folder.clone()))
    })
    .await;
    assert_eq!(
        fs::read_to_string(folder.join("README.md")).unwrap(),
        "# name\n"
    );
    assert!(matches!(
        sink.heard().first(),
        Some(Heard::Show(CloneState::Cloning { .. }))
    ));
}

/// A repository on a server, which only [`Remote::git`] reaches.
#[cfg(unix)]
struct Remote {
    root: TempDir,
}

#[cfg(unix)]
impl Remote {
    /// One whose `.gitattributes` sends every `.bin` file through the filter
    /// `x` and every `.big` one through Git LFS's.
    fn new() -> Self {
        let root = TempDir::new();
        let source = root.path().join("source");
        fs::create_dir(&source).unwrap();
        git(&source, &["init", "-q"]);
        fs::write(
            source.join(".gitattributes"),
            "*.bin filter=x\n*.big filter=lfs\n",
        )
        .unwrap();
        fs::write(source.join("a.bin"), "as it's kept\n").unwrap();
        fs::write(source.join("b.big"), "a pointer\n").unwrap();
        git(&source, &["add", "."]);
        git(&source, &["commit", "-q", "-m", "first"]);
        Self { root }
    }

    fn source(&self) -> PathBuf {
        self.root.path().join("source")
    }

    /// A tracker with the real git, which reaches this repository at
    /// [`URL`]. `before` runs first, with the arguments git gets, and `after`
    /// once git is done, so either can plant what your own settings hold.
    fn git(&self, before: &str, after: &str) -> (Arc<Tracker>, Arc<Recorder>) {
        let source = self.source();
        let body = format!(
            r#"{before}
export GIT_ALLOW_PROTOCOL=file
git -c "url.file://{source}.insteadOf={URL}" "$@" || exit $?
{after}"#,
            source = source.display()
        );
        fake(self.root.path(), &body)
    }
}

/// The tracker's last word on a clone into `folder`.
#[cfg(unix)]
async fn ends(sink: &Recorder) -> Heard {
    let over = |heard: &Heard| match heard {
        Heard::Show(state) => !matches!(state, CloneState::Cloning { .. }),
        Heard::Done(_) | Heard::Removed(_) => true,
    };
    sink.until("the end", |heard| heard.last().is_some_and(over))
        .await;
    sink.heard().pop().unwrap()
}

#[cfg(unix)]
#[tokio::test]
async fn an_address_clones_with_no_hook_and_no_filter_but_large_files() {
    let remote = Remote::new();
    let (parent, parent_path) = parent(&remote.root);
    let ran = remote.root.path().join("ran");
    let template = remote.root.path().join("template");
    fs::create_dir_all(template.join("hooks")).unwrap();
    let hook = template.join("hooks/post-checkout");
    fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", ran.display())).unwrap();
    maxhq_os::fsmode::set_mode(&hook, 0o755).unwrap();
    // Your own settings: a template with a hook, a filter that has to run,
    // and Git LFS's.
    let before = format!("export GIT_TEMPLATE_DIR='{}'", template.display());
    let after = format!(
        r#"set_() {{ git -C "$into" config "$1" "$2"; }}
set_ filter.x.smudge "touch '{ran}'; cat"
set_ filter.x.process "touch '{ran}'"
set_ filter.x.required true
set_ filter.lfs.smudge "sed s/pointer/large\ file/""#,
        ran = ran.display()
    );
    let (tracker, sink) = remote.git(&before, &after);
    start_from_address(&tracker, &parent, URL).await.unwrap();
    let folder = parent_path.join("name");
    assert_eq!(ends(&sink).await, Heard::Done(folder.clone()));
    let read = |name: &str| fs::read_to_string(folder.join(name)).unwrap();
    assert_eq!(read("a.bin"), "as it's kept\n");
    assert_eq!(read("b.big"), "a large file\n");
    assert!(folder.join(".git/hooks/post-checkout").exists());
    assert!(!ran.exists());
}

#[cfg(unix)]
#[tokio::test]
async fn an_addresss_submodules_stay_empty() {
    let remote = Remote::new();
    let (parent, parent_path) = parent(&remote.root);
    let source = remote.source();
    let other = remote.root.path().join("other");
    fs::create_dir(&other).unwrap();
    git(&other, &["init", "-q"]);
    git(&other, &["commit", "-q", "--allow-empty", "-m", "first"]);
    let from = other.to_str().unwrap().to_owned();
    git(
        &source,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            "-q",
            &from,
            "vendor",
        ],
    );
    git(&source, &["commit", "-q", "-m", "vendor"]);
    // Your own settings ask for submodules.
    let before =
        r#"export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=submodule.recurse GIT_CONFIG_VALUE_0=true"#;
    let (tracker, sink) = remote.git(before, "");
    start_from_address(&tracker, &parent, URL).await.unwrap();
    let folder = parent_path.join("name");
    assert_eq!(ends(&sink).await, Heard::Done(folder.clone()));
    assert!(folder.join(".gitmodules").exists());
    assert_eq!(fs::read_dir(folder.join("vendor")).unwrap().count(), 0);
    assert!(!folder.join(".git/modules").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn an_address_may_only_use_https_and_ssh() {
    let root = TempDir::new();
    let (parent, parent_path) = parent(&root);
    let seen = root.path().join("seen");
    let body = format!(
        "env > '{seen}'\necho \"$@\" >> '{seen}'\nexit 1",
        seen = seen.display()
    );
    let (tracker, sink) = fake(root.path(), &body);
    start_from_address(&tracker, &parent, URL).await.unwrap();
    assert!(matches!(
        ends(&sink).await,
        Heard::Show(CloneState::Failed { .. })
    ));
    let seen = fs::read_to_string(&seen).unwrap();
    assert!(seen.contains("GIT_ALLOW_PROTOCOL=https:ssh\n"), "{seen}");
    assert!(seen.contains("GIT_TERMINAL_PROMPT=0\n"), "{seen}");
    // The address comes after `--`, so it can't be an option either way.
    assert!(seen.contains(&format!("--no-checkout -- {URL} ")), "{seen}");
    assert_eq!(fs::read_dir(&parent_path).unwrap().count(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn an_empty_repository_clones_from_its_address() {
    let remote = Remote::new();
    let (parent, parent_path) = parent(&remote.root);
    fs::remove_dir_all(remote.source()).unwrap();
    fs::create_dir(remote.source()).unwrap();
    git(&remote.source(), &["init", "-q", "--bare"]);
    let (tracker, sink) = remote.git("", "");
    start_from_address(&tracker, &parent, URL).await.unwrap();
    let folder = parent_path.join("name");
    assert_eq!(ends(&sink).await, Heard::Done(folder.clone()));
    assert!(folder.join(".git").is_dir());
}

#[cfg(unix)]
#[tokio::test]
async fn a_clone_that_comes_to_nothing_leaves_no_folder_behind() {
    let root = TempDir::new();
    let (parent, parent_path) = parent(&root);
    let into = format!("{parent}/new/deeper");
    let body = r#"mkdir -p "$into/.git"
echo "fatal: could not read Username for 'https://example.com': terminal prompts disabled" >&2
exit 128"#;
    let (tracker, sink) = fake(root.path(), body);
    let workspace = start_from_address(&tracker, &into, URL).await.unwrap();
    let failed = |heard: Heard| match heard {
        Heard::Show(CloneState::Failed { why, .. }) => why,
        other => panic!("it did something else: {other:?}"),
    };
    assert_eq!(failed(ends(&sink).await), Some(CloneProblem::SignIn));
    assert_eq!(fs::read_dir(&parent_path).unwrap().count(), 0);

    // A retry makes them again, and removing it takes nothing else away.
    tracker.retry(workspace).await.unwrap();
    assert_eq!(failed(ends(&sink).await), Some(CloneProblem::SignIn));
    fs::write(parent_path.join("notes.txt"), "keep me").unwrap();
    tracker.remove(workspace).await.unwrap();
    assert!(parent_path.join("notes.txt").exists());
    assert!(!parent_path.join("new").exists());
}

#[tokio::test]
async fn what_a_stopped_maxd_left_goes_and_an_address_can_start_again() {
    let root = TempDir::new();
    let (_, parent_path) = parent(&root);
    let (tracker, sink) = tracker(OsString::from("no-such-git"));
    let left = |name: &str, address: Option<&str>| Left {
        project: project(),
        folder: parent_path.join(name),
        address: address.map(str::to_owned),
        above: Vec::new(),
    };
    let half = |name: &str| {
        let mut spec = Spec::testing(
            names::workspace(
                DeviceId::derive("device"),
                &WorkspaceLocation::Folder {
                    path: parent_path.join(name).to_string_lossy().into_owned(),
                },
            ),
            project(),
            parent_path.join(name),
        );
        spec.what = For::Address;
        fs::create_dir_all(spec.staged().join(".git")).unwrap();
        spec.workspace
    };
    half("own");
    tracker.cut_off(left("own", None)).await;
    assert_eq!(sink.heard(), []);

    let workspace = half("theirs");
    tracker.cut_off(left("theirs", Some(URL))).await;
    assert_eq!(fs::read_dir(&parent_path).unwrap().count(), 0);
    let cut_off = CloneState::Failed {
        reason: CUT_OFF.to_owned(),
        why: None,
    };
    assert_eq!(sink.heard(), [Heard::Show(cut_off)]);
    tracker.retry(workspace).await.unwrap();
    assert_eq!(sink.heard()[1], Heard::Show(connecting()));

    // One that was done but for the note is as good as any.
    let done = parent_path.join("done");
    fs::create_dir_all(done.join(".git")).unwrap();
    tracker.cut_off(left("done", Some(URL))).await;
    assert!(sink.heard().contains(&Heard::Done(done)));
}
