// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The one owner of the microphone. Its rule: the microphone is on only
//! while you want it and can see that it is.
//!
//! A recording is registered before anything waits, such as macOS's
//! question or a download, and after each wait it's looked up again. So a
//! cancel in between always counts, and the microphone never opens for a
//! press that's over. While it's open, a thread of its own looks twice a
//! second whether the window is in sight. A locked or sleeping computer, a
//! hidden or covered window and a page that hangs all end the recording,
//! and so does its longest time, whatever the page or the helper do. What
//! was said by then still goes in the box, and is never sent by itself.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::service::{DictationEvent, Speech, StopReason, Tell};

/// How long the microphone stays open after you stop, since people press
/// the button on their last word.
const LAST_WORD: Duration = Duration::from_millis(150);

/// How far the clock may run ahead between two looks before the computer
/// must have slept.
const SLEPT: Duration = Duration::from_secs(3);

/// What a microphone tells.
#[derive(Clone, Debug, PartialEq)]
pub enum Sound {
    /// It heard this, with how loud it was from 0 to 1.
    Heard(Vec<i16>, f32),
    /// It stopped, such as when a headset disconnects.
    Stopped(String),
}

/// Called with what a microphone tells.
pub type Hear = Box<dyn FnMut(Sound) + Send>;

/// What a recorder needs of the computer.
pub trait Room: Send + Sync + 'static {
    /// An open microphone, which closes when it's dropped.
    type Mic: Send + 'static;

    /// Whether the system lets the app use the microphone, after asking you
    /// when it hasn't yet. That can take as long as you like.
    fn ask(&self) -> Pin<Box<dyn Future<Output = bool> + Send + '_>>;

    /// Opens the microphone called `name`, or the system's own choice.
    fn open(&self, name: Option<String>, hear: Hear) -> Result<Self::Mic, String>;

    /// Whether you can see `window` now. It answers within seconds, and
    /// with no when it can't tell.
    fn in_sight(&self, window: &str) -> bool;
}

/// How a recording started, or why it didn't.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DictationStart {
    /// The microphone is open.
    Listening,
    /// There's no model yet, so the dialog shows.
    NeedsModel,
    /// The system doesn't let MaxHQ use the microphone.
    NoAccess,
    /// It was canceled, or let go of, before the microphone opened.
    Canceled,
}

/// How often a recorder looks, and how long a recording may be.
#[derive(Clone, Copy, Debug)]
pub struct Pace {
    /// The time between two looks.
    pub look: Duration,
    /// The longest a recording may be.
    pub longest: Duration,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            look: Duration::from_millis(500),
            longest: Duration::from_secs(10 * 60),
        }
    }
}

/// Where a recording is.
enum Stage<M> {
    /// It waits for the system, a download or the microphone.
    Opening,
    /// The microphone is on.
    Open(M),
    /// The microphone is off again, and the last words are worked out.
    Ending,
}

struct Recording<M> {
    /// Its number, which tells it from one that was on before.
    take: u64,
    /// The window it's in.
    window: String,
    tell: Tell,
    stage: Stage<M>,
}

/// The one recording there can be, and the microphone with it.
pub struct Recorder<R: Room> {
    speech: Arc<Speech>,
    room: R,
    pace: Pace,
    on: Mutex<(u64, Option<Recording<R::Mic>>)>,
}

impl<R: Room> Recorder<R> {
    /// Records for `speech` with the microphone of `room`.
    pub fn new(speech: Arc<Speech>, room: R, pace: Pace) -> Arc<Self> {
        Arc::new(Self {
            speech,
            room,
            pace,
            on: Mutex::new((0, None)),
        })
    }

    fn lock(&self) -> MutexGuard<'_, (u64, Option<Recording<R::Mic>>)> {
        self.on.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Starts a recording in `window` that wants `words` right. `tell`
    /// hears about it until it's over. The first one asks the system for
    /// the microphone.
    pub async fn start(
        self: &Arc<Self>,
        window: &str,
        words: Vec<String>,
        tell: Tell,
    ) -> Result<DictationStart, String> {
        if !self.speech.has_model()? {
            return Ok(DictationStart::NeedsModel);
        }
        let take = {
            let mut on = self.lock();
            if on.1.is_some() {
                return Err("You're dictating somewhere else already.".to_owned());
            }
            on.0 += 1;
            on.1 = Some(Recording {
                take: on.0,
                window: window.to_owned(),
                tell,
                stage: Stage::Opening,
            });
            on.0
        };
        let started = self.open(take, window, words).await;
        if matches!(started, Ok(DictationStart::Listening)) {
            return started;
        }
        if !self.forget(take) {
            // You canceled it meanwhile, whatever else went on.
            return Ok(DictationStart::Canceled);
        }
        self.speech.cancel();
        started
    }

    async fn open(
        self: &Arc<Self>,
        take: u64,
        window: &str,
        words: Vec<String>,
    ) -> Result<DictationStart, String> {
        if !self.room.ask().await {
            return Ok(DictationStart::NoAccess);
        }
        if !self.is_on(take) {
            return Ok(DictationStart::Canceled);
        }
        self.speech.ready().await?;
        let run = {
            // Held over the start, so no cancel falls between the two.
            let on = self.lock();
            let Some(recording) = on.1.as_ref().filter(|on| on.take == take) else {
                return Ok(DictationStart::Canceled);
            };
            let tell = recording.tell.clone();
            let me = self.clone();
            self.speech.start(
                words,
                Arc::new(move |event| {
                    // The microphone is off by the time the page hears.
                    match event {
                        DictationEvent::Level { .. } | DictationEvent::Text { .. } => {}
                        DictationEvent::Stopped { .. } => drop(me.close(take)),
                        DictationEvent::Done { .. } | DictationEvent::Failed { .. } => {
                            me.forget(take);
                        }
                    }
                    tell(event);
                }),
            )?
        };
        let me = self.clone();
        let window = window.to_owned();
        let opened = tokio::task::spawn_blocking(move || {
            // It may have been locked or hidden while something waited.
            if !me.room.in_sight(&window) || !me.is_on(take) {
                return Ok(None);
            }
            let speech = me.speech.clone();
            let name = speech.state().prefs.microphone;
            me.room
                .open(
                    name,
                    Box::new(move |sound| match sound {
                        Sound::Heard(samples, level) => speech.audio(run, &samples, level),
                        Sound::Stopped(reason) => speech.microphone_stopped(run, &reason),
                    }),
                )
                .map(Some)
        })
        .await
        .map_err(|err| err.to_string())??;
        let Some(mic) = opened else {
            return Ok(DictationStart::Canceled);
        };
        {
            let mut on = self.lock();
            match on.1.as_mut().filter(|on| on.take == take) {
                Some(recording) if matches!(recording.stage, Stage::Opening) => {
                    recording.stage = Stage::Open(mic);
                }
                // Canceled while it opened. Dropping the microphone closes it.
                _ => return Ok(DictationStart::Canceled),
            }
        }
        self.watch(take);
        Ok(DictationStart::Listening)
    }

    /// Whether recording `take` is on, at any stage.
    fn is_on(&self, take: u64) -> bool {
        self.lock().1.as_ref().is_some_and(|on| on.take == take)
    }

    /// Lets go of recording `take` and its microphone. Says whether it was
    /// on.
    fn forget(&self, take: u64) -> bool {
        let mut on = self.lock();
        let is = on.1.as_ref().is_some_and(|on| on.take == take);
        if is {
            on.1 = None;
        }
        is
    }

    /// Turns the microphone of recording `take` off, and gives who hears
    /// about it when it was on.
    fn close(&self, take: u64) -> Option<Tell> {
        let mut on = self.lock();
        let recording = on.1.as_mut().filter(|on| on.take == take)?;
        if !matches!(recording.stage, Stage::Open(_)) {
            return None;
        }
        recording.stage = Stage::Ending;
        Some(recording.tell.clone())
    }

    /// Ends the recording, as you asked. Its text comes through what it
    /// tells. One whose microphone hasn't opened yet heard nothing, so
    /// it's canceled.
    pub async fn finish(&self) {
        let take = {
            let on = self.lock();
            let Some(recording) = &on.1 else { return };
            match recording.stage {
                Stage::Ending => return,
                Stage::Open(_) => recording.take,
                Stage::Opening => {
                    drop(on);
                    self.cancel();
                    return;
                }
            }
        };
        tokio::time::sleep(LAST_WORD).await;
        if self.close(take).is_some() {
            self.speech.finish();
        }
    }

    /// Forgets the recording, at whatever stage it is.
    pub fn cancel(&self) {
        let was = self.lock().1.take();
        if was.is_some() {
            self.speech.cancel();
        }
    }

    /// Forgets the recording of a window that reloads or closes.
    pub fn left(&self, window: &str) {
        let here = self.lock().1.as_ref().is_some_and(|on| on.window == window);
        if here {
            self.cancel();
        }
    }

    /// Looks after recording `take` until its microphone is off. A thread
    /// of its own, so nothing the app is busy with keeps it from looking.
    fn watch(self: &Arc<Self>, take: u64) {
        let me = self.clone();
        std::thread::spawn(move || {
            let began = Instant::now();
            let mut looked = (Instant::now(), SystemTime::now());
            let mut unseen = false;
            loop {
                std::thread::sleep(me.pace.look);
                let window = {
                    let on = me.lock();
                    match on.1.as_ref().filter(|on| on.take == take) {
                        Some(on) if matches!(on.stage, Stage::Open(_)) => on.window.clone(),
                        _ => return,
                    }
                };
                // The clock goes on while the computer sleeps, and a Mac's
                // instants don't.
                let clock = looked.1.elapsed().unwrap_or_default();
                let slept = clock.saturating_sub(looked.0.elapsed()) > SLEPT;
                looked = (Instant::now(), SystemTime::now());
                let seen = me.room.in_sight(&window);
                let why = if began.elapsed() >= me.pace.longest {
                    StopReason::TooLong
                } else if slept || (!seen && unseen) {
                    StopReason::OutOfSight
                } else {
                    // One look can fall in the middle of a switch between
                    // spaces, so it takes two.
                    unseen = !seen;
                    continue;
                };
                me.stop(take, why);
                return;
            }
        });
    }

    /// Ends recording `take` because of `why`. What was said still comes.
    fn stop(&self, take: u64, why: StopReason) {
        if let Some(tell) = self.close(take) {
            tracing::info!(?why, "ended a recording");
            tell(DictationEvent::Stopped { why });
            self.speech.finish();
        }
    }
}

#[cfg(all(test, unix))]
mod tests;
