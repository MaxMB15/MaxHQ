// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `maxhq-speech`: turns the audio the app sends into text. See the
//! library's `wire` for what the two say to each other. It never opens a
//! microphone or a file of audio, and writes nothing to disk.
//! `maxhq-speech check` only says whether the engine in its app loads.

use std::io::{self, Write};
use std::process::ExitCode;
use std::sync::mpsc;

use maxhq_speech::dictation::Dictation;
use maxhq_speech::engine;
use maxhq_speech::sandbox;
use maxhq_speech::wire::{read_frame, Ask, Frame, Said};

fn main() -> ExitCode {
    if std::env::args().nth(1).as_deref() == Some("check") {
        return match engine::check_carried() {
            Ok(engine) => {
                println!("{engine}");
                ExitCode::SUCCESS
            }
            Err(reason) => {
                eprintln!("maxhq-speech: {reason}");
                ExitCode::FAILURE
            }
        };
    }
    engine::somebody_waits();
    let (frames, asked) = mpsc::channel();
    // Audio is read as it comes, whatever the model is busy with, so the
    // app never waits on a full pipe and the helper knows how far behind
    // it is.
    std::thread::spawn(move || {
        let mut from = io::stdin().lock();
        while let Ok(Some(frame)) = read_frame(&mut from) {
            if frames.send(frame).is_err() {
                return;
            }
        }
    });
    let Ok(Frame::Ask(Ask::Load(load))) = asked.recv() else {
        eprintln!("maxhq-speech is part of MaxHQ and does nothing on its own");
        return ExitCode::FAILURE;
    };
    // From here on it reads what may be somebody else's file.
    let loaded = sandbox::shut_in(&load).and_then(|()| engine::load(&load));
    let mut dictation = match loaded {
        Ok((ears, voice, loaded)) => {
            say(&Said::Loaded(loaded));
            Dictation::new(ears, voice)
        }
        Err(reason) => {
            say(&Said::CouldntLoad { reason });
            return ExitCode::FAILURE;
        }
    };
    let mut next = asked.recv().ok();
    while let Some(frame) = next.take() {
        match frame {
            Frame::Audio(mut audio) => {
                // Everything that came meanwhile goes in one piece.
                while let Ok(more) = asked.try_recv() {
                    match more {
                        Frame::Audio(more) => audio.extend(more),
                        ask => {
                            next = Some(ask);
                            break;
                        }
                    }
                }
                dictation.hear(&audio).iter().for_each(say);
            }
            Frame::Ask(Ask::Start { run, wants }) => dictation.start(run, wants),
            Frame::Ask(Ask::Finish) => dictation.finish().iter().for_each(say),
            Frame::Ask(Ask::Cancel) => dictation.cancel(),
            Frame::Ask(Ask::TryOut) => say(&match dictation.try_out() {
                Ok(()) => Said::Tried,
                Err(reason) => Said::CouldntTry { reason },
            }),
            Frame::Ask(Ask::Load(_)) => {}
        }
        if next.is_none() {
            next = asked.recv().ok();
        }
    }
    ExitCode::SUCCESS
}

/// Says one thing. When the app is gone there's nobody to tell, and the
/// closed stdin ends the helper.
fn say(said: &Said) {
    let mut out = io::stdout().lock();
    if let Ok(line) = serde_json::to_string(said) {
        let _ = writeln!(out, "{line}").and_then(|()| out.flush());
    }
}
