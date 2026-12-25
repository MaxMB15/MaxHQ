// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The watch on disks that only exist here: what's said as they fill up and
//! get room again.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use maxhq_protocol::ids::WorkspaceId;
use maxhq_protocol::message::{ActionOutcome, LOW_DISKS_SINCE};
#[cfg(unix)]
use maxhq_protocol::model::WorkspaceHost;
use maxhq_protocol::model::{Activity, Workspace};
use maxhq_protocol::notices::{Notice, NoticeCall, NoticeKind};
use maxhq_protocol::state::Change;

use super::*;
#[cfg(unix)]
use crate::incus::fake::{self, FakeIncus};
use crate::push::tests::agent_titled;

const GB: u64 = 1_000_000_000;
const HOUR: u64 = 60 * 60 * 1000;
const DATA: &str = "/home/dev/.maxhq-data";
const WORK: &str = "/mnt/work/app";

/// What each folder's disk says, or none for one that never answers. A
/// folder with no entry isn't there.
type Fake = Arc<Mutex<HashMap<PathBuf, Option<Disk>>>>;

/// A pool of the containers in `source`, with so many gigabytes free.
fn pool(name: &str, source: Option<&str>, free: Option<u64>, total: u64) -> Pool {
    Pool {
        name: format!("Incus pool {name}"),
        room: free.map(|free| Room {
            free: free * GB,
            total: total * GB,
        }),
        source: source.map(PathBuf::from),
    }
}

struct Bench {
    hub: Hub,
    db: Db,
    fake: Fake,
    watch: Watch,
}

fn watch(hub: &Hub, db: &Db, fake: &Fake) -> Watch {
    let fake = fake.clone();
    let ask = move |folder: &Path| match fake.lock().unwrap().get(folder) {
        Some(Some(disk)) => Asked::Is(disk.clone()),
        Some(None) => Asked::Silent,
        None => Asked::Gone,
    };
    Watch::new(hub.clone(), db.clone(), DATA.into(), Box::new(ask))
}

impl Bench {
    /// A device whose agent works in [`WORK`].
    fn new() -> Self {
        let hub = crate::secrets::testing::hub();
        let db = Db::open_in_memory().unwrap();
        hub.apply([
            Change::Upsert {
                value: Entity::Workspace(Workspace {
                    id: WorkspaceId::derive("w"),
                    project: None,
                    device: hub.device().id,
                    location: WorkspaceLocation::Folder { path: WORK.into() },
                    managed: None,
                    clone: None,
                    main: None,
                }),
            },
            agent_titled(Activity::Idle, "Fix the login"),
        ]);
        let fake = Fake::default();
        let watch = watch(&hub, &db, &fake);
        let bench = Self {
            hub,
            db,
            fake,
            watch,
        };
        bench.has(DATA, "/", 100, 500);
        bench.has(WORK, "/mnt/work", 300, 1_000);
        bench
    }

    /// Gives the disk under `folder` so many gigabytes free.
    /// Each `top` is a disk of its own.
    fn has(&self, folder: &str, top: &str, free: u64, total: u64) {
        let id = top.bytes().fold(7, |id, byte| id * 31 + u64::from(byte));
        self.is_on(folder, id, top, free * GB, total);
    }

    /// Puts `folder` on the disk `id`, with so many bytes free.
    fn is_on(&self, folder: &str, id: u64, top: &str, free: u64, total: u64) {
        let disk = Disk {
            room: Room {
                free,
                total: total * GB,
            },
            top: top.into(),
            id,
        };
        self.fake.lock().unwrap().insert(folder.into(), Some(disk));
    }

    fn look(&mut self, hour: u64) -> bool {
        self.look_with(Vec::new(), hour)
    }

    fn look_with(&mut self, pools: Vec<Pool>, hour: u64) -> bool {
        self.watch.look(pools, Timestamp(hour * HOUR))
    }

    /// The disks the device says run short, with how short.
    fn low(&self) -> Vec<(Option<String>, DiskLevel)> {
        match self.hub.get(&EntityKey::Device(self.hub.device().id)) {
            Some(Entity::Device(device)) => (device.low_disks.into_iter())
                .map(|disk| (disk.at, disk.level))
                .collect(),
            _ => Vec::new(),
        }
    }

    /// The log's rows as a client that speaks `protocol` reads them.
    async fn log(&self, protocol: u32) -> Vec<Notice> {
        let me = self.hub.device().id;
        let call = NoticeCall::List { limit: 20 };
        match notices::answer(self.db.clone(), me, me, call, protocol).await {
            ActionOutcome::Notices { page } => page.notices,
            other => panic!("no notices: {other:?}"),
        }
    }

    async fn rows(&self) -> Vec<(DiskLevel, bool)> {
        (self.log(LOW_DISKS_SINCE).await.iter())
            .map(|row| {
                assert_eq!(row.kind, NoticeKind::LowDisk);
                (row.disk.as_ref().unwrap().level, row.read_at.is_none())
            })
            .collect()
    }
}

#[tokio::test]
async fn a_disk_has_one_row_for_its_level_and_none_once_it_has_room() {
    use DiskLevel::{Full, Low};
    let mut bench = Bench::new();
    assert!(!bench.look(1));
    assert_eq!(bench.rows().await, []);

    bench.has(DATA, "/", 15, 500);
    assert!(bench.look(2));
    assert_eq!(bench.low(), [(None, Low)]);
    assert_eq!(bench.rows().await, [(Low, true)]);
    let row = bench.log(LOW_DISKS_SINCE).await.remove(0);
    assert!(
        row.title.contains(&bench.hub.device().name),
        "{}",
        row.title
    );
    assert!(row.summary.unwrap().contains("15 GB"));
    // An older client can't read the kind, so it gets none.
    assert_eq!(bench.log(LOW_DISKS_SINCE - 1).await, []);

    bench.has(DATA, "/", 3, 500);
    assert!(bench.look(3));
    assert!(bench.look(4));
    assert_eq!(bench.low(), [(None, Full)]);
    assert_eq!(bench.rows().await, [(Full, true)]);

    // Better is no news, so its row isn't unread.
    bench.has(DATA, "/", 12, 500);
    assert!(bench.look(5));
    assert_eq!(bench.rows().await, [(Low, false)]);

    bench.has(DATA, "/", 100, 500);
    assert!(!bench.look(6));
    assert_eq!(bench.low(), []);
    assert_eq!(bench.rows().await, []);

    // It fills up again the same day, which shows and doesn't alert.
    bench.has(DATA, "/", 15, 500);
    assert!(bench.look(7));
    assert_eq!(bench.rows().await, [(Low, false)]);
}

#[tokio::test]
async fn a_restart_says_nothing_again_and_takes_back_what_ended_meanwhile() {
    let mut bench = Bench::new();
    bench.has(DATA, "/", 15, 500);
    bench.look(1);
    let said = bench.log(LOW_DISKS_SINCE).await;

    bench.watch = watch(&bench.hub, &bench.db, &bench.fake);
    assert!(bench.look(2));
    assert_eq!(bench.log(LOW_DISKS_SINCE).await, said);

    bench.has(DATA, "/", 200, 500);
    bench.watch = watch(&bench.hub, &bench.db, &bench.fake);
    assert!(!bench.look(3));
    assert_eq!(bench.rows().await, []);
    // A day after its last alert nothing is kept.
    bench.look(40);
    bench.watch = watch(&bench.hub, &bench.db, &bench.fake);
    assert!(bench.watch.disks.is_empty());
}

#[tokio::test]
async fn a_disk_an_agent_works_on_is_named_and_one_disk_counts_once() {
    use DiskLevel::{Full, Low};
    let mut bench = Bench::new();
    bench.has(WORK, "/mnt/work", 2, 1_000);
    assert!(bench.look(1));
    let work = Some("/mnt/work".to_owned());
    assert_eq!(bench.low(), [(work.clone(), Full)]);
    let row = bench.log(LOW_DISKS_SINCE).await.remove(0);
    assert!(row.title.starts_with("/mnt/work on "), "{}", row.title);

    bench.has(DATA, "/", 15, 500);
    assert!(bench.look(2));
    assert_eq!(bench.low(), [(None, Low), (work.clone(), Full)]);
    assert_eq!(bench.rows().await.len(), 2);

    // Its server went away, so nobody can say that it's better.
    (bench.fake.lock().unwrap()).insert(WORK.into(), None);
    assert!(bench.look(3));
    assert_eq!(bench.low(), [(None, Low), (work, Full)]);
    assert_eq!(bench.rows().await.len(), 2);

    // The disk was taken out.
    bench.fake.lock().unwrap().remove(Path::new(WORK));
    assert!(bench.look(4));
    assert_eq!(bench.low(), [(None, Low)]);
    assert_eq!(bench.rows().await, [(Low, true)]);

    // A volume that shares its room with the data folder's is the same disk.
    bench.has(WORK, "/mnt/other", 15, 500);
    assert!(bench.look(5));
    assert_eq!(bench.low(), [(None, Low)]);
}

#[tokio::test]
async fn a_pool_of_the_containers_counts_until_incus_says_it_has_room() {
    let mut bench = Bench::new();
    let agents = |free| vec![pool("agents", None, free, 125)];
    assert!(!bench.look_with(agents(Some(40)), 1));
    assert!(bench.look_with(agents(Some(3)), 2));
    let named = Some("Incus pool agents".to_owned());
    assert_eq!(bench.low(), [(named.clone(), DiskLevel::Full)]);
    // Incus doesn't answer for a while.
    assert!(bench.look_with(agents(None), 3));
    assert_eq!(bench.low(), [(named, DiskLevel::Full)]);
    assert!(!bench.look_with(agents(Some(40)), 4));
    assert_eq!(bench.rows().await, []);
}

/// One alert for each disk, however many folders and pools are on it.
#[tokio::test]
async fn a_pool_thats_a_folder_on_a_watched_disk_is_that_disk() {
    use DiskLevel::Low;
    let mut bench = Bench::new();
    // Incus keeps its folders to itself, and counts what only root may use
    // as free too.
    bench.has(DATA, "/", 15, 500);
    bench.has("/var/lib", "/", 15, 500);
    let on_system = || {
        let source = "/var/lib/incus/storage-pools/default";
        pool("default", Some(source), Some(19), 500)
    };
    assert!(bench.look_with(vec![on_system()], 1));
    assert_eq!(bench.low(), [(None, Low)]);
    assert_eq!(bench.rows().await.len(), 1);

    // One in a file there has a size of its own, and so has another disk
    // that's mounted out of sight.
    let own = pool("loop", Some("/var/lib/incus/disks/loop.img"), Some(2), 30);
    assert!(bench.look_with(vec![on_system(), own], 2));
    let named = Some("Incus pool loop".to_owned());
    assert_eq!(bench.low(), [(None, Low), (named, Low)]);
    assert!(bench.look(3));
    assert_eq!(bench.low(), [(None, Low)]);

    // Two on a disk that nothing else is on count as one too.
    bench.has(DATA, "/", 100, 500);
    bench.has("/srv", "/srv", 10, 2_000);
    let one = pool("one", Some("/srv/one"), Some(12), 2_000);
    let two = pool("two", Some("/srv/two"), Some(12), 2_000);
    assert!(bench.look_with(vec![one, two], 4));
    assert_eq!(bench.low(), [(Some("Incus pool one".into()), Low)]);
    assert_eq!(bench.rows().await.len(), 1);
}

/// A Mac's data volume shows in several places of the system's, and a build
/// can write gigabytes while many folders are looked at.
#[tokio::test]
async fn folders_of_one_disk_count_once_while_it_fills_up() {
    let mut bench = Bench::new();
    bench.is_on(DATA, 7, "/Users", 15 * GB, 2_000);
    bench.is_on(WORK, 7, "/private", 13 * GB, 2_000);
    assert!(bench.look(1));
    assert_eq!(bench.low(), [(None, DiskLevel::Low)]);
    assert_eq!(bench.rows().await.len(), 1);
}

/// What Incus lists of a pool says where it is.
#[cfg(unix)]
#[tokio::test]
async fn pools_come_with_their_room_and_folder_while_an_agent_works_in_one() {
    let incus = FakeIncus::start(fake::State::default());
    let hub = crate::secrets::testing::hub();
    let work = |location| Change::Upsert {
        value: Entity::Workspace(Workspace {
            id: WorkspaceId::derive("w"),
            project: None,
            device: hub.device().id,
            location,
            managed: None,
            clone: None,
            main: None,
        }),
    };
    hub.change_device(|device| {
        device.workspace_host = Some(WorkspaceHost {
            networks: Vec::new(),
            pools: vec!["default".into()],
        });
    });
    hub.apply([
        work(WorkspaceLocation::Folder { path: WORK.into() }),
        agent_titled(Activity::Idle, "Fix the login"),
    ]);
    let asked = Incus::new(&incus.socket);
    assert!(pools(&hub, &asked).await.is_empty(), "nobody is in one");

    hub.apply([work(WorkspaceLocation::Container {
        instance: "ws-alpha".into(),
        path: "/work/app".into(),
    })]);
    let found = pools(&hub, &asked).await;
    let [pool] = &found[..] else {
        panic!("one pool, not {}", found.len());
    };
    assert_eq!(pool.name, "Incus pool default");
    assert_eq!(pool.source.as_deref(), Some(Path::new("/data/incus")));
    assert_eq!(pool.room.unwrap().total, 499_963_174_912);
}

#[test]
fn the_system_answers_for_a_folder_and_for_none() {
    let mut ask = system();
    let Asked::Is(disk) = ask(&std::env::temp_dir()) else {
        panic!("no disk under the temp folder");
    };
    assert!(disk.room.free > 0 && disk.room.free <= disk.room.total);
    let nowhere = std::env::temp_dir().join("maxhq-no-such-folder");
    assert!(matches!(ask(&nowhere), Asked::Gone));
}
