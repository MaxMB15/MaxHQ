// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The service with the real helper process. Without an engine on hand the
//! helper says why it can't load. With one, it hears files of audio at the
//! speed a microphone would give them, and the test prints how long the
//! words took:
//!
//! ```sh
//! MAXHQ_SPEECH_DIR=~/.local/share/maxhq/speech \
//!   MAXHQ_SPEECH_MODEL=model.gguf MAXHQ_SPEECH_AUDIO=a.wav:b.wav \
//!   cargo test --release -p maxhq-speech --test helper -- --nocapture
//! ```
//!
//! No test opens a microphone.

use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use maxhq_speech::files::Files;
use maxhq_speech::service::{DictationEvent, Setup, Speech, SpeechPrefs};
use maxhq_speech::wire::RATE;

fn service(dir: &Path, prefs: SpeechPrefs) -> Arc<Speech> {
    Speech::new(Setup {
        files: Files::new(dir.to_owned(), None),
        helper: env!("CARGO_BIN_EXE_maxhq-speech").into(),
        here: true,
        prefs,
        save: Box::new(|_| Ok(())),
        changed: Arc::new(|_| {}),
        client: maxhq_fetch::builder("MaxHQ").build().unwrap(),
        runtime: tokio::runtime::Handle::current(),
    })
}

fn start(speech: &Speech, words: &[String]) -> (u32, mpsc::Receiver<DictationEvent>) {
    let (tell, told) = mpsc::channel();
    let run = speech
        .start(
            words.to_vec(),
            Arc::new(move |event| {
                let _ = tell.send(event);
            }),
        )
        .unwrap();
    (run, told)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_helper_without_an_engine_says_so_and_the_next_try_starts_anew() {
    let dir = std::env::temp_dir().join(format!("maxhq-speech-none-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let model = dir.join("model.gguf");
    std::fs::write(&model, "GGUF").unwrap();
    let speech = service(
        &dir,
        SpeechPrefs {
            model: Some(model),
            ..SpeechPrefs::default()
        },
    );
    for _ in 0..2 {
        let (_, told) = start(&speech, &[]);
        let event = told.recv_timeout(Duration::from_secs(30)).unwrap();
        let DictationEvent::Failed { reason } = event else {
            panic!("{event:?}");
        };
        assert!(
            reason.starts_with("The speech model didn't load"),
            "{reason}"
        );
    }
    // A model that doesn't load never becomes the one in use.
    let before = speech.state().prefs.model;
    let other = dir.join("other.gguf");
    std::fs::write(&other, "not a model").unwrap();
    let refused = speech.use_file(other).await.unwrap_err();
    assert_eq!(refused, "This isn't a GGUF file.");
    assert_eq!(speech.state().prefs.model, before);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// The samples of a 16-bit mono WAV file at the helper's rate.
fn audio(path: &Path) -> Vec<f32> {
    let bytes = std::fs::read(path).unwrap();
    let data = bytes
        .windows(4)
        .position(|four| four == b"data")
        .expect("a WAV file");
    let (samples, _) = bytes[data + 8..].as_chunks::<2>();
    samples
        .iter()
        .map(|s| f32::from(i16::from_le_bytes(*s)) / 32_768.0)
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn it_hears_files_as_a_microphone_would_give_them() {
    let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let (Some(dir), Some(model), Some(files)) = (
        var("MAXHQ_SPEECH_DIR"),
        var("MAXHQ_SPEECH_MODEL"),
        std::env::var_os("MAXHQ_SPEECH_AUDIO"),
    ) else {
        eprintln!("skipped: no speech engine and model on hand");
        return;
    };
    let speech = service(
        &dir,
        SpeechPrefs {
            model: Some(model.clone()),
            ..SpeechPrefs::default()
        },
    );
    let began = Instant::now();
    speech.use_file(model).await.unwrap();
    println!("tried out in {} ms", began.elapsed().as_millis());
    let words: Vec<String> = std::env::var("MAXHQ_SPEECH_WORDS")
        .unwrap_or_default()
        .split(',')
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect();
    for file in std::env::split_paths(&files) {
        let samples = audio(&file);
        let (run, told) = start(&speech, &words);
        let began = Instant::now();
        let mut first = None;
        let mut texts = 0;
        let mut look = |event: DictationEvent| {
            if let DictationEvent::Text { .. } = event {
                texts += 1;
                first.get_or_insert_with(|| began.elapsed());
            }
        };
        let step = RATE * 8 / 100;
        for (n, piece) in samples.chunks(step).enumerate() {
            let due = began + Duration::from_millis(80) * (n as u32 + 1);
            tokio::time::sleep_until(due.into()).await;
            speech.audio_of(run, piece);
            told.try_iter().for_each(&mut look);
        }
        let stopped = Instant::now();
        speech.finish();
        let text = loop {
            match told.recv_timeout(Duration::from_secs(60)).unwrap() {
                DictationEvent::Done { text } => break text,
                DictationEvent::Failed { reason } => panic!("{reason}"),
                event => look(event),
            }
        };
        println!(
            "{}: first words {:?}, {texts} updates, final text {:?} after the end: {text}",
            file.file_stem().unwrap_or_default().to_string_lossy(),
            first.map(|first| first.as_millis()),
            stopped.elapsed().as_millis(),
        );
        assert!(!text.is_empty());
    }
}
