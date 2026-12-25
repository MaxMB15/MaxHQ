// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a move makes on the device it goes to, against the fake Incus and
//! with real git in temp folders: only what you said yes to, one time, and
//! gone again without anything that was there or that somebody uses.

use std::fs;
use std::process::Command;

use maxhq_core::names;
use maxhq_protocol::ids::AccountId;
use maxhq_protocol::making::MakeAsk;
use maxhq_protocol::model::{DeviceSettings, Project, WorkspaceLocation};
use maxhq_protocol::state::{Change, EntityKey};

use super::*;
use crate::incus::fake;
use crate::testing::{TempDir, PROGRAM_WITHIN};
use crate::workspace::Rig;

/// The remote of the project agents move with.
const REMOTE: &str = "https://github.com/Example-User/Comet.git";
/// The container it gets.
const NAME: &str = "mhq-comet";

/// A device that makes places, over a fake Incus and a temp folder.
struct Maker {
    rig: Rig,
    makes: Makes,
    /// Where its checkouts go.
    code: PathBuf,
}

/// A `git` that reads and clones the `there` repository whatever remote it's
/// given, and clones a file as it is.
pub(crate) fn git_that_reads(there: &Path) -> String {
    let there = there.display();
    format!(
        "unset GIT_ALLOW_PROTOCOL\n\
         case \"$*\" in\n*ls-remote*) exec git ls-remote --symref \"{there}\" HEAD ;;\nesac\n\
         while [ \"$1\" != -- ]; do shift; done\n\
         if [ -f \"$2\" ]; then exec git clone -q -- \"$2\" \"$3\"; fi\n\
         git clone -q \"{there}\" \"$3\" && git -C \"$3\" remote set-url origin \"$2\"\n"
    )
}

/// A `git` in `dir` that runs `body`.
fn script(dir: &Path, body: &str) -> OsString {
    let git = dir.join(format!("git-{}", uuid::Uuid::now_v7().simple()));
    write_script(&git, body);
    git.into_os_string()
}

/// Makes `at` a program that runs `body`.
pub(crate) fn write_script(at: &Path, body: &str) {
    fs::write(at, format!("#!/bin/sh\n{body}")).unwrap();
    maxhq_os::fsmode::set_mode(at, 0o755).unwrap();
}

impl Maker {
    async fn new() -> Self {
        Self::with(None).await
    }

    /// One whose `git` is another program.
    async fn with(git: Option<OsString>) -> Self {
        let rig = Rig::new();
        rig.place();
        let code = rig.dir.path().join("code");
        fs::create_dir_all(&code).unwrap();
        let code = maxhq_core::fs_ext::canonicalize(&code).unwrap();
        let makes = Self::start(&rig, &code, git).await;
        Self { rig, makes, code }
    }

    async fn start(rig: &Rig, code: &Path, git: Option<OsString>) -> Makes {
        let git = git.unwrap_or_else(|| "git".into());
        Makes::new(Parts {
            hub: rig.hub.clone(),
            db: rig.db.clone(),
            dir: rig.dir.path().join("making"),
            containers: Some(rig.patient().await),
            clones: crate::clone::shown_by(rig.hub.clone(), rig.db.clone(), git.clone()),
            git,
            home: Some(code.to_owned()),
        })
    }

    /// A `maxd` that restarted: what it did stopped where it was.
    async fn restart(&mut self) {
        let jobs = std::mem::take(&mut *lock(&self.makes.0.jobs));
        for (_, job) in jobs {
            job.task.abort();
            let _ = job.task.await;
        }
        self.makes = Self::start(&self.rig, &self.code, None).await;
    }

    /// The order for the place of one kind, as your yes names it.
    async fn order(&self, project: &ProjectLook, container: bool) -> MakeOrder {
        let offered = self.makes.offer(project).await;
        let could = if container {
            offered.container.expect("Incus is here")
        } else {
            offered.checkout
        };
        MakeOrder {
            ask: MakeAsk {
                project: project.clone(),
                account: AccountId::derive("work"),
                model: None,
            },
            place: could.expect("it can be made").place,
        }
    }

    /// Asks for the place until it's there, or it's refused.
    async fn made(&self, key: IdempotencyKey, order: &MakeOrder) -> Result<(), String> {
        let until = Instant::now() + PROGRAM_WITHIN;
        while Instant::now() < until {
            match self.makes.make(key, order.clone()).await {
                ActionOutcome::MakeStands {
                    stands: MakeStands::Made,
                } => return Ok(()),
                ActionOutcome::MakeStands { .. } => {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                ActionOutcome::Refused { reason } => return Err(reason),
                other => panic!("{other:?}"),
            }
        }
        panic!("it never got made");
    }

    /// Calls it off, and gives what stays.
    async fn unmade(&self, key: IdempotencyKey) -> Option<String> {
        match self.makes.unmake(key).await {
            ActionOutcome::Unmade { left } => left,
            other => panic!("{other:?}"),
        }
    }

    /// Waits until it's at `step`.
    async fn until_step(&self, key: IdempotencyKey, wanted: &str) {
        let until = Instant::now() + PROGRAM_WITHIN;
        while Instant::now() < until {
            if let Some(MakeStands::Making { step, .. }) = self.makes.working(key)
                && step.contains(wanted)
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("it never got to {wanted}: {:?}", self.makes.working(key));
    }

    /// The instances Incus has.
    fn instances(&self) -> Vec<String> {
        self.rig.fake.state().instances.keys().cloned().collect()
    }

    /// How many instances were ever asked for.
    fn creates(&self) -> usize {
        let post = |line: &&String| *line == "POST /1.0/instances";
        self.rig.changes().iter().filter(post).count()
    }

    fn images(&self) -> usize {
        self.rig.fake.state().images.len()
    }
}

/// The project as the agent's device says it.
fn comet() -> ProjectLook {
    ProjectLook {
        project: names::project(DeviceId::derive("mac"), "", Some(REMOTE)).id,
        name: "comet".into(),
        remote: Some(REMOTE.into()),
        bytes: Some(50 << 20),
        files: Some(20 << 20),
        sends: false,
        unpushed: false,
        starts: None,
    }
}

fn key(name: &str) -> IdempotencyKey {
    IdempotencyKey::derive(name)
}

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env_remove("GIT_DIR")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_WORK_TREE")
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "git {args:?}: {said}");
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

/// A repository with one commit on main, and a branch beside it.
fn repo(dir: &Path) -> PathBuf {
    let repo = dir.join("comet");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    fs::write(repo.join("README.md"), "comet\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "one"]);
    git(&repo, &["branch", "idea"]);
    repo
}

/// What the device the agent is on says of a project only it has.
async fn only_there(source: &Makes, repo: &Path) -> ProjectLook {
    let known = ProjectLook {
        project: names::project(DeviceId::derive("mac"), &repo.to_string_lossy(), None).id,
        name: "comet".into(),
        remote: None,
        bytes: None,
        files: None,
        sends: false,
        unpushed: false,
        starts: None,
    };
    source.look(Some(repo.to_owned()), known).await
}

/// Takes the code of `repo` from `source` to a place `maker` makes for it,
/// as the device that runs the move does.
async fn carry(source: &Makes, maker: &Maker, key: IdempotencyKey, repo: &Path) {
    let entries = match source.pack(key, repo.to_owned()).await {
        ActionOutcome::CodePacked { entries } => entries,
        other => panic!("{other:?}"),
    };
    let total: u64 = entries.iter().map(|entry| entry.size).sum();
    let mut at = match maker.makes.expect(key, entries).await {
        ActionOutcome::WorkTaken { next, .. } => next,
        other => panic!("{other:?}"),
    };
    while at < total {
        let data = match source.read(key, at, 700).await {
            ActionOutcome::WorkPart { data } => data,
            other => panic!("{other:?}"),
        };
        at = match maker.makes.write(key, at, data).await {
            ActionOutcome::WorkTaken { next, .. } => next,
            other => panic!("{other:?}"),
        };
    }
}

/// Waits until a place wants the code.
async fn wants_code(maker: &Maker, key: IdempotencyKey, order: &MakeOrder) {
    for _ in 0..500 {
        let said = maker.makes.make(key, order.clone()).await;
        if said
            == (ActionOutcome::MakeStands {
                stands: MakeStands::WantsCode,
            })
        {
            return;
        }
        assert!(matches!(said, ActionOutcome::MakeStands { .. }), "{said:?}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("it never asked for the code");
}

fn source_device() -> (TempDir, Makes) {
    let dir = TempDir::new();
    let hub = Hub::new(
        maxhq_protocol::model::Device {
            id: DeviceId::derive("mac"),
            ..Rig::new_device()
        },
        HashMap::new(),
    );
    let db = Db::open_in_memory().unwrap();
    let makes = for_tests(&hub, &db, &dir.path().join("making"));
    (dir, makes)
}

#[tokio::test]
async fn the_offer_says_what_a_container_would_be_and_makes_nothing() {
    let maker = Maker::new().await;
    let order = maker.order(&comet(), true).await;
    let PlaceKind::Container {
        name,
        image,
        image_there,
        pool,
        memory,
        starts_with_device,
    } = &order.place.kind
    else {
        panic!("{:?}", order.place);
    };
    assert_eq!((name.as_str(), pool.as_str()), (NAME, "agents"));
    assert_eq!(image, "images:debian/13");
    assert_eq!(*memory, Some(8 << 30), "the host's own limit");
    assert!(*starts_with_device);
    assert!(!*image_there);
    assert_eq!(order.place.code, CodeFrom::Remote { url: REMOTE.into() });
    let with_image = order.place.bytes;
    assert!(order.place.sized);

    // It takes less once the image is there, and nothing was written.
    maker.rig.fake.state().images = vec![fake::image("debian/13", false)];
    let there = maker.order(&comet(), true).await;
    assert!(there.place.bytes < with_image);
    assert!(order.place.same_as(&there.place), "that changes no yes");
    assert_eq!(maker.rig.changes(), Vec::<String>::new());
    assert!(maker.rig.db.made_places::<Made>().unwrap().is_empty());
}

#[tokio::test]
async fn a_container_is_made_once_and_is_yours_once_the_agent_came() {
    let maker = Maker::new().await;
    let order = maker.order(&comet(), true).await;
    let workspace = order.place.workspace;
    maker.made(key("m"), &order).await.expect("it's made");
    maker.made(key("m"), &order).await.expect("it still is");
    assert_eq!(maker.creates(), 1, "asked again, it's the same one");
    assert_eq!(maker.instances(), [NAME]);
    let shown = maker.rig.hub.get(&EntityKey::Workspace(workspace));
    let Some(Entity::Workspace(shown)) = shown else {
        panic!("it shows in the sidebar");
    };
    assert_eq!(shown.project, Some(comet().project));
    assert!(shown.managed.is_some_and(|managed| managed.start_at_boot));
    assert_eq!(maker.makes.made_for(workspace), Some(comet().project));

    // Once its agent is there, calling the move off or a day of silence
    // takes nothing away.
    maker.makes.arrived(workspace);
    assert_eq!(maker.unmade(key("m")).await, None);
    let later = Timestamp(Timestamp::now().0 + LAPSES + 1);
    maker.makes.sweep(later).await;
    assert_eq!(maker.instances(), [NAME]);
    assert!(maker.rig.db.made_places::<Made>().unwrap().is_empty());
}

#[tokio::test]
async fn a_move_thats_off_takes_its_container_and_image_and_nothing_else() {
    for image_before in [false, true] {
        let maker = Maker::new().await;
        {
            let mut state = maker.rig.fake.state();
            state.add("mhq-other", "Running", &[]);
            state.add("somebodys", "Stopped", &[]);
            state.images.push(fake::image("alpine/edge", true));
            if image_before {
                state.images.push(fake::image("debian/13", true));
            }
        }
        let before = maker.images();
        let order = maker.order(&comet(), true).await;
        maker.made(key("m"), &order).await.expect("it's made");
        assert_eq!(maker.images(), before + usize::from(!image_before));
        assert_eq!(maker.unmade(key("m")).await, None);
        assert_eq!(maker.instances(), ["mhq-other", "somebodys"]);
        assert_eq!(maker.images(), before, "{image_before}");
        let gone = EntityKey::Workspace(order.place.workspace);
        assert!(maker.rig.hub.get(&gone).is_none());
        // A late ask for it makes no second one.
        let again = maker.made(key("m"), &order).await.unwrap_err();
        assert!(again.contains("called off"), "{again}");
        assert_eq!(maker.creates(), 1);
    }
}

#[tokio::test]
async fn a_container_that_fails_halfway_leaves_nothing() {
    let maker = Maker::new().await;
    maker.rig.push_fails(Some("remote: no write access"));
    let order = maker.order(&comet(), true).await;
    let why = maker.made(key("m"), &order).await.unwrap_err();
    assert!(why.contains("no write access"), "{why}");
    assert_eq!(maker.instances(), Vec::<String>::new());
    assert_eq!(maker.images(), 0);
    assert!(maker
        .rig
        .hub
        .get(&EntityKey::Workspace(order.place.workspace))
        .is_none());
    // Asked again it says why again, and doesn't try by itself.
    maker.rig.push_fails(None);
    assert_eq!(maker.made(key("m"), &order).await.unwrap_err(), why);
    assert_eq!(maker.creates(), 1);
}

#[tokio::test]
async fn stop_while_a_container_boots_removes_it() {
    let maker = Maker::new().await;
    maker.rig.boots(true);
    let order = maker.order(&comet(), true).await;
    maker.makes.make(key("m"), order.clone()).await;
    maker.until_step(key("m"), "Waiting for systemd").await;
    assert_eq!(maker.instances(), [NAME]);
    assert_eq!(maker.unmade(key("m")).await, None);
    assert_eq!(maker.instances(), Vec::<String>::new());
}

#[tokio::test]
async fn a_name_thats_taken_is_refused_and_what_has_it_stays() {
    let maker = Maker::new().await;
    let order = maker.order(&comet(), true).await;
    // It comes between your yes and the making.
    maker.rig.fake.state().add(NAME, "Running", &[]);
    let why = maker.made(key("m"), &order).await.unwrap_err();
    assert!(why.contains("already exists"), "{why}");
    assert_eq!(maker.unmade(key("m")).await, None);
    assert_eq!(maker.instances(), [NAME], "it isn't the move's");
    assert_eq!(maker.creates(), 0);
    let offered = maker.makes.offer(&comet()).await;
    assert!(offered.container.expect("Incus is here").is_err());
}

#[tokio::test]
async fn one_you_put_in_its_place_stays() {
    // You deleted what the move made, and made your own by that name.
    let maker = Maker::new().await;
    let order = maker.order(&comet(), true).await;
    maker.made(key("m"), &order).await.expect("it's made");
    {
        let mut state = maker.rig.fake.state();
        state.instances.remove(NAME);
        state.add(NAME, "Running", &[]);
    }
    let why = maker.made(key("m"), &order).await.unwrap_err();
    assert!(why.contains("is gone"), "{why}");
    assert_eq!(maker.unmade(key("m")).await, None);
    assert_eq!(maker.instances(), [NAME]);
    let maker = Maker::new().await;
    let order = maker.order(&comet(), true).await;
    maker.made(key("m"), &order).await.expect("it's made");
    {
        let mut state = maker.rig.fake.state();
        state.instances.remove(NAME);
        state.add(NAME, "Running", &[]);
    }
    assert_eq!(maker.unmade(key("m")).await, None);
    assert_eq!(maker.instances(), [NAME], "called off before anybody asked");
}

#[tokio::test]
async fn a_folder_that_comes_as_the_clone_ends_stays() {
    let dir = TempDir::new();
    let staged = repo(dir.path());
    let folder = dir.path().join("there");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("mine.txt"), "mine").unwrap();
    let for_move = ForMove {
        key: key("m"),
        sent: None,
    };
    let why = made::land(&staged, &folder, &for_move).unwrap_err();
    assert!(why.contains("came there meanwhile"), "{why}");
    assert_eq!(fs::read_to_string(folder.join("mine.txt")).unwrap(), "mine");
    assert!(staged.exists(), "the clone is still the move's to remove");
    fs::remove_dir_all(&folder).unwrap();
    made::land(&staged, &folder, &for_move).expect("now it's free");
    assert!(made::is_by(&folder, key("m")) && !made::is_by(&folder, key("n")));
    assert_eq!(made::used(&folder), None);
}

#[tokio::test]
async fn a_container_somebody_uses_by_then_stays() {
    let maker = Maker::new().await;
    let order = maker.order(&comet(), true).await;
    maker.made(key("m"), &order).await.expect("it's made");
    maker.rig.agent_in(order.place.workspace);
    let left = maker.unmade(key("m")).await.expect("it stays");
    assert!(left.contains(NAME) && left.contains("an agent"), "{left}");
    assert_eq!(maker.instances(), [NAME]);

    // So does one with work in it that isn't pushed.
    let maker = Maker::new().await;
    let order = maker.order(&comet(), true).await;
    maker.made(key("m"), &order).await.expect("it's made");
    maker
        .rig
        .unpushed("changes\t/home/agent/work/.worktrees/fix-y\n");
    let left = maker.unmade(key("m")).await.expect("it stays");
    assert!(left.contains(NAME), "{left}");
    assert_eq!(maker.instances(), [NAME]);
}

#[tokio::test]
async fn after_a_restart_halfway_there_is_still_only_one_container() {
    let mut maker = Maker::new().await;
    maker.rig.boots(true);
    let order = maker.order(&comet(), true).await;
    maker.makes.make(key("m"), order.clone()).await;
    maker.until_step(key("m"), "Waiting for systemd").await;
    maker.restart().await;
    maker.rig.boots(false);
    // The half made one goes before the next, under the same name.
    maker.made(key("m"), &order).await.expect("it goes on");
    assert_eq!(maker.instances(), [NAME]);

    // One that was finished stays as it is.
    let creates = maker.creates();
    maker.restart().await;
    maker.made(key("m"), &order).await.expect("it's there");
    assert_eq!(maker.creates(), creates);

    // Called off after a restart, it's still known to be the move's.
    maker.restart().await;
    assert_eq!(maker.unmade(key("m")).await, None);
    assert_eq!(maker.instances(), Vec::<String>::new());
}

#[tokio::test]
async fn a_place_nobody_asks_about_for_a_day_goes() {
    let maker = Maker::new().await;
    let order = maker.order(&comet(), true).await;
    maker.made(key("m"), &order).await.expect("it's made");
    let now = Timestamp::now().0;
    maker.makes.sweep(Timestamp(now + LAPSES / 2)).await;
    assert_eq!(maker.instances(), [NAME]);
    maker.makes.sweep(Timestamp(now + LAPSES + 1)).await;
    assert_eq!(maker.instances(), Vec::<String>::new());
}

#[tokio::test]
async fn only_what_you_said_yes_to_is_made() {
    let maker = Maker::new().await;
    let mut order = maker.order(&comet(), true).await;
    if let PlaceKind::Container { memory, .. } = &mut order.place.kind {
        *memory = Some(64 << 30);
    }
    let why = maker.made(key("m"), &order).await.unwrap_err();
    assert!(why.contains("something else"), "{why}");
    assert_eq!(maker.creates(), 0);
    // A remote that isn't the project's own is no way in either.
    let stranger = ProjectLook {
        remote: Some("https://github.com/Someone/else.git".into()),
        ..comet()
    };
    let offered = maker.makes.offer(&stranger).await;
    assert!(offered.container.expect("Incus is here").is_err());
    assert!(offered.checkout.is_err());
}

#[tokio::test]
async fn a_project_only_the_agents_device_has_comes_over_the_link() {
    let (dir, source) = source_device();
    let repo = repo(dir.path());
    fs::write(repo.join("draft.txt"), "not committed").unwrap();
    let maker = Maker::new().await;
    let project = only_there(&source, &repo).await;
    assert!(project.sends);
    assert!(project.bytes.is_some_and(|bytes| bytes > 0));
    let order = maker.order(&project, false).await;
    assert_eq!(order.place.code, CodeFrom::Device);
    let folder = maker.code.join("comet");
    assert_eq!(order.place.name(), folder.to_str().unwrap());

    wants_code(&maker, key("m"), &order).await;
    assert!(!folder.exists(), "nothing is there before the code is");
    carry(&source, &maker, key("m"), &repo).await;
    maker.made(key("m"), &order).await.expect("it's made");
    assert_eq!(
        fs::read_to_string(folder.join("README.md")).unwrap(),
        "comet\n"
    );
    // Both branches came, and there's no remote to push to. What wasn't
    // committed isn't the project's.
    assert_eq!(
        git(&folder, &["branch", "--list", "--format=%(refname:short)"]),
        "idea\nmain"
    );
    assert_eq!(git(&folder, &["remote"]), "");
    assert!(!folder.join("draft.txt").exists());
    // A repository without a remote counts as the agent's project here too.
    let workspace = order.place.workspace;
    assert_eq!(maker.makes.made_for(workspace), Some(project.project));
    assert_eq!(
        maker.rig.db.folders().unwrap(),
        std::slice::from_ref(&folder)
    );
    // The move's own folder beside it is gone.
    let beside: Vec<_> = fs::read_dir(&maker.code).unwrap().flatten().collect();
    assert_eq!(beside.len(), 1, "{beside:?}");

    assert_eq!(maker.unmade(key("m")).await, None);
    assert!(!folder.exists());
    assert!(maker.code.exists(), "the folder it was in stays");
    assert!(maker.rig.db.folders().unwrap().is_empty());
    assert!(maker
        .rig
        .hub
        .get(&EntityKey::Workspace(workspace))
        .is_none());
}

#[tokio::test]
async fn a_remote_only_the_agents_device_reaches_stays_the_projects_remote() {
    let (dir, source) = source_device();
    let repo = repo(dir.path());
    // As a clone of it: the remote has main, and a commit since isn't pushed.
    git(&repo, &["remote", "add", "origin", REMOTE]);
    git(&repo, &["update-ref", "refs/remotes/origin/main", "main"]);
    fs::write(repo.join("more.txt"), "more").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "not pushed"]);
    let out = "echo 'fatal: unable to access: Could not resolve host: git.home' >&2; exit 128\n";
    let scripts = TempDir::new();
    let ls = script(
        scripts.path(),
        &format!("case \"$*\" in *ls-remote*) {out};; esac\nexec git \"$@\"\n"),
    );
    let maker = Maker::with(Some(ls)).await;
    let project = source.look(Some(repo.clone()), comet()).await;
    let order = maker.order(&project, false).await;
    assert_eq!(order.place.code, CodeFrom::Device);
    wants_code(&maker, key("m"), &order).await;
    carry(&source, &maker, key("m"), &repo).await;
    maker.made(key("m"), &order).await.expect("it's made");
    let folder = maker.code.join("Comet");
    assert_eq!(git(&folder, &["remote", "get-url", "origin"]), REMOTE);
    // The commit nobody pushed is the agent's work, so it stayed.
    assert!(!folder.join("more.txt").exists());
    assert_eq!(git(&folder, &["rev-list", "--count", "HEAD"]), "1");
}

#[tokio::test]
async fn a_remote_the_device_reads_is_cloned_there() {
    let there = TempDir::new();
    let repo = repo(there.path());
    let git_there = script(there.path(), &git_that_reads(&repo));
    let maker = Maker::with(Some(git_there)).await;
    let order = maker.order(&comet(), false).await;
    assert_eq!(order.place.code, CodeFrom::Remote { url: REMOTE.into() });
    maker.made(key("m"), &order).await.expect("it's made");
    let folder = maker.code.join("Comet");
    assert!(folder.join("README.md").exists());
    assert_eq!(git(&folder, &["remote", "get-url", "origin"]), REMOTE);
}

#[tokio::test]
async fn a_private_repository_nobody_is_signed_in_for_is_refused_with_what_to_do() {
    let scripts = TempDir::new();
    let no = script(
        scripts.path(),
        "echo \"fatal: could not read Username for 'https://github.com'\" >&2; exit 128\n",
    );
    let maker = Maker::with(Some(no)).await;
    // Even from a device that could send it: the agent couldn't fetch there.
    let project = ProjectLook {
        sends: true,
        ..comet()
    };
    let why = maker.makes.offer(&project).await.checkout.err().unwrap();
    assert!(why.contains("no sign-in that can read"), "{why}");
    assert!(why.contains("gh auth login"), "{why}");
}

#[tokio::test]
async fn a_checkout_goes_where_the_others_are_or_where_your_settings_say() {
    let (dir, source) = source_device();
    let repo = repo(dir.path());
    let project = only_there(&source, &repo).await;
    let maker = Maker::new().await;
    // Beside the most checkouts, not where one other is.
    for path in ["src/one", "src/two", "elsewhere/three"] {
        let folder = maker.code.join(path);
        fs::create_dir_all(&folder).unwrap();
        git(&folder, &["init", "-q"]);
        maker.rig.hub.locate_folder(&folder);
    }
    let order = maker.order(&project, false).await;
    let beside = maker.code.join("src/comet");
    assert_eq!(order.place.name(), beside.to_str().unwrap());

    let set = |folder: &Path| {
        let settings = DeviceSettings {
            checkout_folder: Some(folder.display().to_string()),
            ..crate::hub::default_settings(maker.rig.hub.device())
        };
        maker.rig.hub.apply([Change::Upsert {
            value: Entity::DeviceSettings(settings),
        }]);
    };
    set(&maker.code.join("elsewhere"));
    let order = maker.order(&project, false).await;
    let chosen = maker.code.join("elsewhere/comet");
    assert_eq!(order.place.name(), chosen.to_str().unwrap());
    set(&maker.code.join("gone"));
    let why = maker.makes.offer(&project).await.checkout.err().unwrap();
    assert!(why.contains("has no folder"), "{why}");
    assert!(!maker.code.join("gone").exists());
}

#[tokio::test]
async fn a_folder_thats_there_already_is_never_touched() {
    let (dir, source) = source_device();
    let repo = repo(dir.path());
    let project = only_there(&source, &repo).await;
    let maker = Maker::new().await;
    let order = maker.order(&project, false).await;
    let folder = maker.code.join("comet");

    // It comes while the project is on its way.
    wants_code(&maker, key("m"), &order).await;
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("mine.txt"), "mine").unwrap();
    carry(&source, &maker, key("m"), &repo).await;
    let why = maker.made(key("m"), &order).await.unwrap_err();
    assert!(why.contains("came there meanwhile"), "{why}");
    assert_eq!(maker.unmade(key("m")).await, None);
    assert_eq!(fs::read_to_string(folder.join("mine.txt")).unwrap(), "mine");
    let beside: Vec<_> = fs::read_dir(&maker.code).unwrap().flatten().collect();
    assert_eq!(beside.len(), 1, "the move's own went: {beside:?}");

    // With it there the place is refused, an empty one too.
    let offered = maker.makes.offer(&project).await;
    let why = offered.checkout.err().unwrap();
    assert!(why.contains("something else called"), "{why}");
    fs::remove_file(folder.join("mine.txt")).unwrap();
    assert!(maker.makes.offer(&project).await.checkout.is_err());

    // One that is the project is named, so the agent can go there.
    fs::remove_dir(&folder).unwrap();
    git(
        &maker.code,
        &["clone", "-q", repo.to_str().unwrap(), "Comet"],
    );
    git(
        &maker.code.join("Comet"),
        &["remote", "set-url", "origin", REMOTE],
    );
    let there = ProjectLook {
        sends: true,
        ..comet()
    };
    let why = maker.makes.offer(&there).await.checkout.err().unwrap();
    assert!(why.contains("has the project in"), "{why}");
}

#[tokio::test]
async fn a_checkout_somebody_used_by_then_stays() {
    type Use = (&'static str, fn(&Maker, &Path, WorkspaceId));
    let uses: [Use; 5] = [
        ("an agent", |maker, _, workspace| {
            maker.rig.agent_in(workspace)
        }),
        ("a new file", |_, folder, _| {
            fs::write(folder.join("new.txt"), "new").unwrap();
        }),
        ("a commit", |_, folder, _| {
            git(folder, &["commit", "-q", "--allow-empty", "-m", "two"]);
        }),
        ("a setting", |_, folder, _| {
            git(folder, &["config", "core.fsmonitor", "touch /tmp/ran"]);
        }),
        ("a worktree", |_, folder, _| {
            let tree = folder.with_file_name("tree");
            git(
                folder,
                &["worktree", "add", "-q", tree.to_str().unwrap(), "idea"],
            );
        }),
    ];
    for (what, used) in uses {
        let (dir, source) = source_device();
        let repo = repo(dir.path());
        let project = only_there(&source, &repo).await;
        let maker = Maker::new().await;
        let order = maker.order(&project, false).await;
        wants_code(&maker, key("m"), &order).await;
        carry(&source, &maker, key("m"), &repo).await;
        maker.made(key("m"), &order).await.expect("it's made");
        let folder = maker.code.join("comet");
        used(&maker, &folder, order.place.workspace);
        let left = maker.unmade(key("m")).await;
        let left = left.unwrap_or_else(|| panic!("it went, though it has {what}"));
        assert!(left.contains("stays there"), "{what}: {left}");
        assert!(folder.join("README.md").exists(), "{what}");
    }
}

#[tokio::test]
async fn a_checkout_goes_on_after_a_restart_and_stop_clears_a_half_one() {
    let (dir, source) = source_device();
    let repo = repo(dir.path());
    let project = only_there(&source, &repo).await;
    let mut maker = Maker::new().await;
    let order = maker.order(&project, false).await;
    wants_code(&maker, key("m"), &order).await;
    // What a clone that `maxd` took down with it left.
    let half = made::staging(&maker.code.join("comet"), key("m"));
    fs::create_dir_all(half.join(".git")).unwrap();
    maker.restart().await;
    wants_code(&maker, key("m"), &order).await;
    carry(&source, &maker, key("m"), &repo).await;
    maker.made(key("m"), &order).await.expect("it's made");
    maker.restart().await;
    maker
        .made(key("m"), &order)
        .await
        .expect("it's still there");
    assert!(!half.exists());

    let maker = Maker::new().await;
    let order = maker.order(&project, false).await;
    wants_code(&maker, key("n"), &order).await;
    let half = made::staging(&maker.code.join("comet"), key("n"));
    fs::create_dir_all(half.join(".git")).unwrap();
    assert_eq!(maker.unmade(key("n")).await, None);
    assert_eq!(fs::read_dir(&maker.code).unwrap().count(), 0);
}

#[tokio::test]
async fn a_project_the_device_knows_counts_as_it_knows_it() {
    // The device has the project's entry but no place for it, and what it
    // was told of its remote and its name doesn't replace what it knows.
    let there = TempDir::new();
    let repo = repo(there.path());
    let maker = Maker::with(Some(script(there.path(), &git_that_reads(&repo)))).await;
    maker.rig.hub.apply([Change::Upsert {
        value: Entity::Project(Project {
            id: comet().project,
            name: "Comet".into(),
            repo: Some(REMOTE.into()),
            default_vendor: None,
            default_account: None,
            default_workspace: None,
            forge: None,
            web_url: None,
        }),
    }]);
    let told = ProjectLook {
        name: "../../etc".into(),
        remote: Some("https://evil.example/comet.git".into()),
        ..comet()
    };
    let order = maker.order(&told, false).await;
    assert_eq!(order.place.code, CodeFrom::Remote { url: REMOTE.into() });
    let folder = maker.code.join("Comet");
    assert_eq!(order.place.name(), folder.to_str().unwrap());
    let location = WorkspaceLocation::Folder {
        path: folder.display().to_string(),
    };
    let device = maker.rig.hub.device().id;
    assert_eq!(order.place.workspace, names::workspace(device, &location));
}

#[tokio::test]
async fn what_nobody_pushed_comes_from_the_agents_device() {
    let (dir, source) = source_device();
    let repo = repo(dir.path());
    git(&repo, &["remote", "add", "origin", REMOTE]);
    let look = || source.look(Some(repo.clone()), comet());
    let project = look().await;
    assert!(project.unpushed && project.sends);
    assert_eq!(project.starts.as_deref(), Some("main"));
    // The remote has another history, such as the one a forge started.
    let other = git(&repo, &["commit-tree", "-m", "other", "HEAD^{tree}"]);
    git(&repo, &["update-ref", "refs/remotes/origin/main", &other]);
    assert!(look().await.unpushed);

    // It reads that remote, and a clone of it wouldn't be the project.
    let there = TempDir::new();
    let reads = script(there.path(), &git_that_reads(&repo));
    let maker = Maker::with(Some(reads)).await;
    let offered = maker.makes.offer(&project).await;
    let no = offered.container.expect("Incus is here").err().unwrap();
    assert!(no.contains("nothing the agent works on was pushed"), "{no}");
    let checkout = offered.checkout.expect("it can be sent").place;
    assert_eq!(checkout.code, CodeFrom::Device);
    let order = maker.order(&project, false).await;
    wants_code(&maker, key("m"), &order).await;
    carry(&source, &maker, key("m"), &repo).await;
    maker.made(key("m"), &order).await.expect("it's made");
    let folder = maker.code.join("Comet");
    let branches = ["branch", "--all", "--format=%(refname:short)"];
    assert_eq!(git(&folder, &branches), "idea\nmain");
    assert_eq!(git(&folder, &["remote", "get-url", "origin"]), REMOTE);
    assert_eq!(maker.unmade(key("m")).await, None, "that's how it was made");
    assert!(!folder.exists());

    // Once something of it is there, the remote is where it comes from.
    git(&repo, &["update-ref", "refs/remotes/origin/main", "main"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "since"]);
    let pushed = look().await;
    assert!(!pushed.unpushed);
    let order = maker.order(&pushed, false).await;
    assert_eq!(order.place.code, CodeFrom::Remote { url: REMOTE.into() });
}

#[tokio::test]
async fn an_empty_remote_is_nothing_to_clone() {
    let there = TempDir::new();
    git(there.path(), &["init", "-q", "--bare", "-b", "main"]);
    let scripts = TempDir::new();
    let reads = script(scripts.path(), &git_that_reads(there.path()));
    let maker = Maker::with(Some(reads)).await;
    let why = maker.makes.offer(&comet()).await.checkout.err().unwrap();
    assert!(why.contains("has nothing in it"), "{why}");
    let sends = ProjectLook {
        sends: true,
        ..comet()
    };
    let checkout = maker.makes.offer(&sends).await.checkout;
    assert_eq!(checkout.ok().unwrap().place.code, CodeFrom::Device);
}

#[tokio::test]
async fn a_gitlab_projects_container_gets_its_token_only_after_your_yes() {
    // The device is signed in to that GitLab.
    let known = maxhq_core::forge::Known::new();
    known.set(maxhq_core::forge::KnownHost::gitlab(
        "https://gitlab.example.com:8443",
    ));
    let maker = Maker::new().await;
    let remote = "https://gitlab.example.com:8443/team/comet.git";
    let project = ProjectLook {
        project: names::project(DeviceId::derive("mac"), "", Some(remote)).id,
        remote: Some(remote.into()),
        ..comet()
    };
    let order = maker.order(&project, true).await;
    assert_eq!(order.place.name(), NAME);
    let url = remote.to_owned();
    assert_eq!(order.place.code, CodeFrom::Remote { url });
    assert_eq!(maker.rig.gitlab_tokens(), (0, 0), "looking makes none");
    maker.made(key("m"), &order).await.expect("it's made");
    let (made, _) = maker.rig.gitlab_tokens();
    assert!(made > 0);
    assert_eq!(maker.unmade(key("m")).await, None);
    for _ in 0..200 {
        if maker.rig.gitlab_tokens().1 == 1 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("the token stays on GitLab");
}
