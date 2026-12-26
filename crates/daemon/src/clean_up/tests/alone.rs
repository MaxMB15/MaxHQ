// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What goes with nobody asking: only what nothing used for days, only what
//! you weren't told would stay, a few a day, and each is named in the bell.

use super::*;

/// A pass of the clean-up as it runs by itself.
async fn pass(bench: &Bench) {
    bench.look().await;
    bench.clean_up.by_itself().await;
    bench.clean_up.tell_went().await;
}

/// Lets a day go by since worktrees last went.
fn next_day(bench: &Bench) {
    let rows = &bench.clean_up.inner.rows;
    let mut state = rows.state();
    state.went_at = state.went_at.map(|at| Timestamp(at.0 - DAY * 1_000));
    rows.set_state(state).unwrap();
}

#[tokio::test]
async fn build_folders_are_never_cleared_by_themselves() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    build_in(&tree);
    package_in(&tree);
    // One file that's only here, so it waits for you.
    fs::write(tree.join(".env"), "MINE=1\n").unwrap();
    rested(&tree, 30);
    bench.confirm();
    pass(&bench).await;
    let row = bench.shown(&tree).unwrap();
    assert!(row.standing == CleanUpStanding::Suggested && row.clear_builds);
    assert!(tree.join("target/debug/app").exists());
    assert!(tree.join("node_modules/pkg/index.js").exists());
    assert!(bench.notices().is_empty());
}

#[tokio::test]
async fn files_git_doesnt_have_say_when_it_was_used() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    fs::write(bench.repo.root.join(".git/info/exclude"), "__pycache__/\n").unwrap();
    build_in(&tree);
    package_in(&tree);
    fs::create_dir_all(tree.join("node_modules/.cache")).unwrap();
    fs::create_dir_all(tree.join("notes")).unwrap();
    fs::create_dir_all(tree.join("__pycache__")).unwrap();
    for (name, why) in [
        ("target/debug/.fingerprint/app-1", "a build"),
        ("node_modules/.cache/state.json", "a dev server"),
        ("__pycache__/a.cpython-314.pyc", "a test run"),
        ("notes/log.txt", "a program"),
    ] {
        rest(&tree);
        fs::write(tree.join(name), "new").unwrap();
        // Its folder is as old as it was, so only the file says so.
        let folder = tree.join(name);
        let then = SystemTime::now() - Duration::from_secs(5 * DAY);
        set_modified(folder.parent().unwrap(), then).unwrap();
        let row = bench.row(&tree).await;
        assert_eq!(row.standing, CleanUpStanding::InUse, "{why}");
        assert!(row.reasons.contains(&Reason::Recent), "{why}");
        fs::remove_file(tree.join(name)).unwrap();
    }
    rest(&tree);
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
}

#[cfg(unix)]
#[tokio::test]
async fn a_program_that_ran_at_the_last_look_counts_from_then() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let mut serving = Command::new("sleep")
        .arg("60")
        .current_dir(&tree)
        .spawn()
        .unwrap();
    let row = bench.row(&tree).await;
    assert!(matches!(row.reasons[0], Reason::Process { .. }));
    serving.kill().unwrap();
    serving.wait().unwrap();
    // It read files and changed none.
    let reasons = bench.stays(&tree, CleanUpStanding::InUse).await;
    assert_eq!(reasons, [Reason::Recent]);
    let days = |days: u64| Timestamp(Timestamp::now().0 - days * DAY * 1_000);
    bench.clean_up.inner.rows.used(&tree, days(4));
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    assert!(
        row.changed_at > days(5),
        "it was used after it last changed"
    );
    // Nothing of that is left for another worktree in its place.
    assert_eq!(bench.remove(&tree).await, None);
    assert!(bench.clean_up.inner.rows.all_used().unwrap().is_empty());
}

#[tokio::test]
async fn one_you_brought_back_is_yours_to_say() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    // Its record stays while its agent can come back to it.
    settled_agent(&bench, &tree);
    bench.confirm();
    pass(&bench).await;
    let id = bench.removed()[0].id.clone();
    bench.clean_up.bring_back(&id, false).await.unwrap();
    rest(&tree);
    next_day(&bench);
    pass(&bench).await;
    let row = bench.shown(&tree).unwrap();
    assert!(tree.exists() && row.kept);
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    // Until you stop keeping it.
    let path = tree.display().to_string();
    let me = bench.clean_up.inner.hub.device().id;
    let call = CleanUpCall::Keep { path, keep: false };
    bench.clean_up.answer(me, call).await;
    pass(&bench).await;
    assert!(!tree.exists());
}

#[tokio::test]
async fn one_whose_agent_was_deleted_without_it_waits_for_you() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    leave(bench.db(), &tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::AgentDeleted]);
    assert!(is_yours(bench.db(), &bench.repo.root, &tree));
    // It counts as something to clean up, unlike one you keep.
    assert_eq!(waiting(bench.clean_up.seen().found.iter()).worktrees, 1);
    assert_eq!(bench.remove(&tree).await, None);
    // Nothing of that is left for another worktree in its place.
    assert!(!is_yours(bench.db(), &bench.repo.root, &tree));
}

#[tokio::test]
async fn a_few_go_a_day_and_the_bell_names_each_at_once() {
    let bench = Bench::new();
    let trees: Vec<PathBuf> = (0..=CLEAN_UP_A_DAY)
        .map(|n| {
            let tree = bench.finished(&format!("fix-{n}"));
            // The last is the one that was left alone the longest.
            rested(&tree, 5 + n as u64);
            tree
        })
        .collect();
    let there = || trees.iter().filter(|tree| tree.exists()).count();
    pass(&bench).await;
    assert!(there() == trees.len() && bench.notices().is_empty());
    bench.confirm();
    pass(&bench).await;
    assert!(there() == 1 && trees[0].exists());
    let [line] = &bench.notices()[..] else {
        panic!("one line says it");
    };
    let words = "Removed 5 finished worktrees: fix-5, fix-4, fix-3, fix-2, fix-1. MaxHQ keeps \
                 them whole for 14 days";
    assert!(line.starts_with(words), "{line}");
    let back = "Bring one back in this device's settings, under Finished work.";
    assert!(line.ends_with(back), "{line}");
    let told = |id: &str| {
        bench
            .clean_up
            .inner
            .rows
            .removal(id)
            .unwrap()
            .shown
            .counts_from
    };
    assert!(bench.removed().iter().all(|one| told(&one.id).is_some()));

    // Nothing more that day, also after a restart.
    pass(&bench).await;
    assert!(there() == 1 && bench.notices().len() == 1);
    next_day(&bench);
    pass(&bench).await;
    assert_eq!(there(), 0);
    let line = &bench.notices()[1];
    let words = "Removed 1 finished worktree: fix-0. MaxHQ keeps it whole for 14 days";
    assert!(
        line.starts_with(words) && line.contains("Bring it back"),
        "{line}"
    );
}

#[tokio::test]
async fn a_round_that_was_stopped_doesnt_start_over() {
    let bench = Bench::new();
    let trees = ["one", "two", "three"].map(|name| bench.finished(name));
    bench.confirm();
    // Three went, and then maxd stopped.
    let rows = &bench.clean_up.inner.rows;
    let mut state = rows.state();
    (state.went_at, state.went) = (Some(Timestamp::now()), 3);
    rows.set_state(state).unwrap();
    pass(&bench).await;
    let there = || trees.iter().filter(|tree| tree.exists()).count();
    assert_eq!(there(), 1);
    pass(&bench).await;
    assert_eq!(there(), 1);
    next_day(&bench);
    pass(&bench).await;
    assert_eq!(there(), 0);
}

/// Notes how many of the day's were used up whenever a worktree goes.
struct Counting {
    rows: Rows,
    counts: Mutex<Vec<usize>>,
    /// The worktree that something starts to use in that moment.
    busy: PathBuf,
}

impl Folders for Counting {
    fn take(&self, path: &Path) -> BoxFuture<Result<(), String>> {
        self.counts.lock().unwrap().push(self.rows.state().went);
        let free = (path != self.busy).then_some(());
        Box::pin(async move { free.ok_or("An agent starts in it.".to_owned()) })
    }

    fn give(&self, _path: &Path) {}
}

#[tokio::test]
async fn each_counts_before_it_moves_so_a_stop_never_adds_one() {
    let bench = Bench::new();
    for (name, days) in [("one", 9), ("busy", 8), ("two", 7)] {
        rested(&bench.finished(name), days);
    }
    bench.confirm();
    let trees = bench.repo.root.with_file_name("trees");
    let counting = Arc::new(Counting {
        rows: bench.clean_up.inner.rows.clone(),
        counts: Mutex::default(),
        busy: trees.join("busy"),
    });
    let bench = bench.with(counting.clone(), processes);
    pass(&bench).await;
    // The one that stayed was taken back.
    assert_eq!(*counting.counts.lock().unwrap(), [1, 2, 2]);
    assert_eq!(bench.removed().len(), 2);
    let went = bench.clean_up.inner.rows.state().went;
    assert_eq!(went, CLEAN_UP_A_DAY, "the round is over");
}

#[tokio::test]
async fn a_round_in_which_nothing_went_uses_no_day_up() {
    let bench = Bench::new();
    let tree = bench.finished("busy");
    bench.confirm();
    let counting = Arc::new(Counting {
        rows: bench.clean_up.inner.rows.clone(),
        counts: Mutex::default(),
        busy: tree.clone(),
    });
    let bench = bench.with(counting, processes);
    pass(&bench).await;
    assert!(tree.exists() && bench.clean_up.inner.rows.state().went == 0);
    let bench = bench.with(Arc::new(Free), processes);
    pass(&bench).await;
    assert!(!tree.exists());
}

#[tokio::test]
async fn the_bell_names_what_an_agent_took_along_with_the_clean_up_off() {
    let bench = Bench::new();
    bench.set(|settings| settings.mode = CleanUpMode::Off);
    bench.hold(&bench.finished("fix")).await.unwrap();
    bench.clean_up.tell_went().await;
    let line = &bench.notices()[0];
    let words = "Removed 1 finished worktree: fix. MaxHQ keeps it whole";
    assert!(line.starts_with(words) && !line.contains("days"), "{line}");
}

#[tokio::test]
async fn a_file_from_the_future_doesnt_keep_it_in_use() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    package_in(&tree);
    rest(&tree);
    let later = SystemTime::now() + Duration::from_secs(400 * DAY);
    set_modified(&tree.join("node_modules/pkg/index.js"), later).unwrap();
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);

    // When all of its times are, its days count from the first look.
    let git = PathBuf::from(git_in(&tree, &["rev-parse", "--absolute-git-dir"]));
    let own = ["HEAD", "index", "logs/HEAD", "ORIG_HEAD"].map(|name| git.join(name));
    for place in own.iter().filter(|place| place.exists()).chain([&tree]) {
        set_modified(place, later).unwrap();
    }
    assert_eq!(bench.row(&tree).await.reasons, [Reason::Recent]);
    bench.unused(&tree);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
}

#[tokio::test]
async fn a_repository_that_cant_be_listed_is_named_with_why() {
    let bench = Bench::new();
    bench.finished("fix");
    fs::write(bench.repo.root.join(".git/config"), "[core\n").unwrap();
    bench.look().await;
    let seen = bench.clean_up.seen();
    let [one] = &seen.unread[..] else {
        panic!("{:?}", seen.unread);
    };
    assert_eq!(Path::new(&one.name), bench.repo.root);
    assert!(one.reason.ends_with('.') && seen.found.is_empty());
}
