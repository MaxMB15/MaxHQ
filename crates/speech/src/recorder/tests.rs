// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A room whose microphone counts whether it's on, and which answers the
//! system's question and says whether the window is in sight as a test
//! wants. The helper is a script that takes what it's sent and says
//! nothing, so only the recorder ends a recording here.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;

use tokio::sync::Notify;

use super::*;
use crate::files::{Bundled, Files};
use crate::gguf::tests::header;
use crate::helper::tests::script;
use crate::pins::RECOMMENDED;
use crate::service::{Setup, SpeechPrefs};
use crate::testing::Scratch;

/// Longer than anything here takes, on a busy computer too.
const PATIENCE: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Shared {
    /// How many microphones are on.
    on: AtomicUsize,
    /// How many were ever opened.
    opened: AtomicUsize,
    /// Set while the system's question waits for you.
    asks: AtomicBool,
    answered: Notify,
    hidden: AtomicBool,
    /// Set while the microphone takes its time to open.
    slow: AtomicBool,
    opening: Notify,
}

struct FakeRoom(Arc<Shared>);

struct FakeMic(Arc<Shared>);

impl Drop for FakeMic {
    fn drop(&mut self) {
        self.0.on.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Room for FakeRoom {
    type Mic = FakeMic;

    fn ask(&self) -> Pin<Box<dyn Future<Output = bool> + Send + '_>> {
        Box::pin(async {
            if self.0.asks.load(Ordering::SeqCst) {
                self.0.answered.notified().await;
            }
            true
        })
    }

    fn open(&self, _: Option<String>, _: Hear) -> Result<FakeMic, String> {
        self.0.opening.notify_one();
        while self.0.slow.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(5));
        }
        self.0.on.fetch_add(1, Ordering::SeqCst);
        self.0.opened.fetch_add(1, Ordering::SeqCst);
        Ok(FakeMic(self.0.clone()))
    }

    fn in_sight(&self, _: &str) -> bool {
        !self.0.hidden.load(Ordering::SeqCst)
    }
}

struct World {
    recorder: Arc<Recorder<FakeRoom>>,
    room: Arc<Shared>,
    tell: Tell,
    told: mpsc::Receiver<DictationEvent>,
    _dir: Scratch,
}

/// Speech to text with a model and an engine in `dir`, neither of them
/// real, and a helper that runs `helper`. Without `carried` the engine has
/// to come from the network, where nothing answers.
fn speech(dir: &Scratch, helper: &str, carried: bool) -> Arc<Speech> {
    let at = |name: &str| dir.path().join(name);
    let texts = [("general.architecture", "parakeet"), ("stt.variant", "x")];
    std::fs::write(at("model.gguf"), header(&texts, &["en"])).unwrap();
    std::fs::write(at("voice.gguf"), "voice").unwrap();
    let client = maxhq_fetch::builder("MaxHQ")
        .proxy(reqwest::Proxy::all("http://127.0.0.1:9").unwrap())
        .build()
        .unwrap();
    Speech::new(Setup {
        files: Files::new(
            at("speech"),
            carried.then(|| Bundled {
                engine: dir.path().to_owned(),
                voice: at("voice.gguf"),
            }),
        ),
        helper: script(dir, helper),
        here: true,
        prefs: SpeechPrefs {
            model: Some(at("model.gguf")),
            ..SpeechPrefs::default()
        },
        save: Box::new(|_| Ok(())),
        changed: Arc::new(|_| {}),
        client,
        runtime: tokio::runtime::Handle::current(),
    })
}

fn world(longest: Duration) -> World {
    let dir = Scratch::new();
    let speech = speech(&dir, "exec cat >/dev/null", true);
    let room = Arc::new(Shared::default());
    let pace = Pace {
        look: Duration::from_millis(10),
        longest,
    };
    let (send, told) = mpsc::channel();
    World {
        recorder: Recorder::new(speech, FakeRoom(room.clone()), pace),
        room,
        tell: Arc::new(move |event| {
            let _ = send.send(event);
        }),
        told,
        _dir: dir,
    }
}

impl World {
    /// Presses the microphone in the main window.
    fn press(&self) -> tokio::task::JoinHandle<Result<DictationStart, String>> {
        let recorder = self.recorder.clone();
        let tell = self.tell.clone();
        tokio::spawn(async move { recorder.start("main", Vec::new(), tell).await })
    }

    fn mics_on(&self) -> usize {
        self.room.on.load(Ordering::SeqCst)
    }

    fn ever_opened(&self) -> usize {
        self.room.opened.load(Ordering::SeqCst)
    }

    /// Waits until a press waits for the system's answer.
    async fn until_registered(&self) {
        while self.recorder.lock().1.is_none() {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_press_opens_the_microphone_and_the_next_closes_it() {
    let world = world(PATIENCE);
    let started = world.press().await.unwrap();
    assert_eq!(started, Ok(DictationStart::Listening));
    assert_eq!(world.mics_on(), 1);
    let again = world.press().await.unwrap();
    assert!(again.unwrap_err().contains("already"));
    world.recorder.finish().await;
    assert_eq!(world.mics_on(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_while_the_system_asks_keeps_the_microphone_off() {
    for way in ["cancel", "let go", "reload"] {
        let world = world(PATIENCE);
        world.room.asks.store(true, Ordering::SeqCst);
        let press = world.press();
        world.until_registered().await;
        match way {
            "cancel" => world.recorder.cancel(),
            "let go" => world.recorder.finish().await,
            _ => world.recorder.left("main"),
        }
        // You press Allow after that.
        world.room.answered.notify_one();
        assert_eq!(press.await.unwrap(), Ok(DictationStart::Canceled), "{way}");
        assert_eq!(world.ever_opened(), 0, "{way}");
        // The next press isn't kept out by the one that's over.
        world.room.asks.store(false, Ordering::SeqCst);
        let next = world.press().await.unwrap();
        assert_eq!(next, Ok(DictationStart::Listening), "{way}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_while_the_microphone_opens_closes_it() {
    let world = world(PATIENCE);
    world.room.slow.store(true, Ordering::SeqCst);
    let press = world.press();
    world.room.opening.notified().await;
    world.recorder.cancel();
    world.room.slow.store(false, Ordering::SeqCst);
    assert_eq!(press.await.unwrap(), Ok(DictationStart::Canceled));
    assert_eq!((world.ever_opened(), world.mics_on()), (1, 0));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_you_cant_see_ends_the_recording() {
    let world = world(PATIENCE);
    world.press().await.unwrap().unwrap();
    world.room.hidden.store(true, Ordering::SeqCst);
    let told = world.told.recv_timeout(PATIENCE).unwrap();
    let why = StopReason::OutOfSight;
    assert_eq!(told, DictationEvent::Stopped { why });
    assert_eq!(world.mics_on(), 0, "it's off before anybody hears");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_window_hidden_while_the_system_asks_keeps_the_microphone_off() {
    let world = world(PATIENCE);
    world.room.hidden.store(true, Ordering::SeqCst);
    let started = world.press().await.unwrap();
    assert_eq!(started, Ok(DictationStart::Canceled));
    assert_eq!(world.ever_opened(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_ends_at_its_longest_though_the_helper_says_nothing() {
    let world = world(Duration::from_millis(50));
    world.press().await.unwrap().unwrap();
    let told = world.told.recv_timeout(PATIENCE).unwrap();
    let why = StopReason::TooLong;
    assert_eq!(told, DictationEvent::Stopped { why });
    assert_eq!(world.mics_on(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_model_nothing_asks_for_the_microphone() {
    let world = world(PATIENCE);
    world.room.asks.store(true, Ordering::SeqCst);
    std::fs::remove_file(PathBuf::from(world._dir.path()).join("model.gguf")).unwrap();
    let started = world.press().await.unwrap();
    assert_eq!(started, Ok(DictationStart::NeedsModel));
}

/// An unoptimized build keeps every step of a future on the stack, and the
/// app once ran out of it on Windows. Its workers have 8 MiB, so what
/// outgrows an eighth of that ends this test and not the app.
#[test]
fn what_the_app_asks_fits_on_a_little_stack() {
    let runtime = maxhq_os::rt::workers()
        .thread_stack_size(1024 * 1024)
        .build()
        .unwrap();
    let asked = async {
        let world = world(PATIENCE);
        let (recorder, tell) = (world.recorder.clone(), world.tell.clone());
        recorder.start("main", Vec::new(), tell).await.unwrap();
        recorder.finish().await;
        recorder.speech.remove().await.unwrap();

        // Each of these goes as far as it can without an engine.
        let dir = Scratch::new();
        let model = dir.path().join("model.gguf");
        let from_the_network = speech(&dir, "exit 0", false);
        assert!(from_the_network.download(RECOMMENDED).await.is_err());
        assert!(from_the_network.ready().await.is_err());
        assert!(from_the_network.use_file(model.clone()).await.is_err());
        assert!(speech(&dir, "exit 0", true).use_file(model).await.is_err());
        from_the_network.look(dir.path().to_owned()).await;
    };
    // Spawned, since `block_on` alone would run it on the test's thread.
    runtime.block_on(async { tokio::spawn(asked).await.unwrap() });
}
