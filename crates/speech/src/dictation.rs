// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Turns the audio of one recording into text. While you speak, the
//! model's live words show at once. They come without the words you asked
//! it to get right, and with little of what you say next to go by, so when
//! you stop, the model hears the whole recording once more and that text
//! replaces them. Hearing it whole also gets the punctuation right, which
//! pauses would otherwise break up.
//!
//! A long recording settles in sections, at a pause once a section is
//! [`SETTLE_AFTER`] long, so neither the memory nor the wait at the end
//! grows with it. Settled words don't change any more.
//!
//! Silence costs nothing: the live words hear only speech, and a recording
//! nobody spoke in never reaches the model.

use crate::wire::{Said, Wants, RATE};

/// Samples the voice detector judges at a time, 32 ms.
pub const FRAME: usize = 512;

/// How likely a frame has to be speech to count as speech.
const SPEECH: f32 = 0.5;

/// Frames of speech a section needs to count: 128 ms. A key, a click or a
/// cough is shorter, a "no" is longer, and a model asked what a click says
/// makes something up.
const LEAST: usize = 4;

/// Audio kept from before speech starts, so its first sound isn't cut.
const LEAD: usize = RATE * 3 / 10;

/// Audio kept after speech ends, for its last sound.
const TAIL: usize = RATE * 4 / 10;

/// A section this long settles at its next pause.
const SETTLE_AFTER: usize = RATE * 45;

/// How long a pause has to be to settle at.
const PAUSE: usize = RATE * 7 / 10;

/// A section this long settles without one. The models hear up to two
/// minutes at their best.
const SETTLE_BY: usize = RATE * 110;

/// Audio that comes in pieces this long waited while the live words were
/// worked out. When the next piece is no shorter they can't catch up, so
/// they stop until the next section: words that lag are worth less than
/// the final text.
const BEHIND: usize = RATE * 2;

/// The speech model.
pub trait Ears {
    /// Whether it gives live words.
    fn live(&self) -> bool;
    /// Hears more of the live audio and gives its words so far. The first
    /// call after [`Ears::drop_live`] starts anew.
    fn hear(&mut self, audio: &[f32], wants: &Wants) -> Result<String, String>;
    /// Forgets the live audio.
    fn drop_live(&mut self);
    /// Hears a whole section and gives its text.
    fn whole(&mut self, audio: &[f32], wants: &Wants) -> Result<String, String>;
}

/// The voice detector.
pub trait Voice {
    /// Hears more audio and gives how likely each [`FRAME`] it completed is
    /// speech.
    fn hear(&mut self, audio: &[f32]) -> Result<Vec<f32>, String>;
    /// Starts over for a new recording.
    fn reset(&mut self);
}

/// The audio since the last settled words.
#[derive(Default)]
struct Section {
    audio: Vec<f32>,
    /// How much of it the voice detector judged.
    judged: usize,
    /// Where its speech starts, once somebody spoke.
    first: Option<usize>,
    /// Where its speech ends so far.
    last: usize,
    /// How many of its frames are speech.
    spoken: usize,
    /// How much of it the live words heard, or skipped as silence.
    heard: usize,
    /// Where its last quiet frame ends, to cut a section without a pause.
    gap: usize,
    /// The live words so far.
    words: String,
    /// Whether the live words stopped, because they fell behind or failed.
    /// The final text doesn't need them.
    stopped: bool,
}

/// Where a section ends.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Cut {
    /// With the recording.
    Stopped,
    /// At a pause.
    Paused,
    /// At this sample.
    At(usize),
}

/// One recording.
struct Run {
    id: u32,
    wants: Wants,
    settled: String,
    section: Section,
    /// How long nobody has spoken, in samples.
    quiet: usize,
    said_quiet: bool,
    /// How long the last piece of audio was, or no limit before the first,
    /// which also holds what was said while the model loaded.
    piece: usize,
}

/// The recordings of one helper, one at a time.
pub struct Dictation<E, V> {
    ears: E,
    voice: V,
    run: Option<Run>,
}

impl<E: Ears, V: Voice> Dictation<E, V> {
    /// Takes recordings with these models.
    pub fn new(ears: E, voice: V) -> Self {
        Self {
            ears,
            voice,
            run: None,
        }
    }

    /// Runs the model both ways on a second of silence, to see that it
    /// works. The first time, the system compiles the engine's graphics
    /// programs for it, which takes seconds.
    pub fn try_out(&mut self) -> Result<(), String> {
        self.cancel();
        let silence = vec![0.0; RATE];
        let wants = Wants::default();
        if self.ears.live() {
            self.ears.hear(&silence, &wants)?;
            self.ears.drop_live();
        }
        self.ears.whole(&silence, &wants).map(drop)
    }

    /// Starts recording `id`, forgetting the one that was on.
    pub fn start(&mut self, id: u32, wants: Wants) {
        self.cancel();
        self.run = Some(Run {
            id,
            wants,
            settled: String::new(),
            section: Section::default(),
            quiet: 0,
            said_quiet: false,
            piece: usize::MAX,
        });
    }

    /// Forgets the recording that's on.
    pub fn cancel(&mut self) {
        self.run = None;
        self.ears.drop_live();
        self.voice.reset();
    }

    /// Hears everything recorded since the last call and gives what there
    /// is to say. A failure ends the recording.
    pub fn hear(&mut self, audio: &[f32]) -> Vec<Said> {
        let Some(run) = &mut self.run else {
            return Vec::new();
        };
        let id = run.id;
        match run.hear(audio, &mut self.ears, &mut self.voice) {
            Ok(said) => said,
            Err(reason) => {
                self.cancel();
                vec![Said::Failed { run: id, reason }]
            }
        }
    }

    /// Ends the recording and gives its final text.
    pub fn finish(&mut self) -> Option<Said> {
        let mut run = self.run.take()?;
        let done = run.settle(&mut self.ears, Cut::Stopped);
        self.cancel();
        Some(match done {
            Ok(()) => Said::Done {
                run: run.id,
                text: run.settled,
            },
            Err(reason) => Said::Failed {
                run: run.id,
                reason,
            },
        })
    }
}

impl Run {
    fn hear(
        &mut self,
        audio: &[f32],
        ears: &mut impl Ears,
        voice: &mut impl Voice,
    ) -> Result<Vec<Said>, String> {
        let before = (self.settled.len(), self.section.words.clone());
        self.section.audio.extend_from_slice(audio);
        for speech in voice.hear(audio)? {
            self.judge(speech >= SPEECH, ears);
        }
        if audio.len() >= BEHIND && audio.len() >= self.piece {
            self.stop_live(ears);
        }
        self.piece = audio.len();
        self.live_until(self.section.last + TAIL, ears);
        self.settle_when_due(ears)?;

        let mut said = Vec::new();
        if (self.settled.len(), &self.section.words) != (before.0, &before.1) {
            said.push(Said::Text {
                run: self.id,
                settled: self.settled.clone(),
                live: self.section.words.clone(),
            });
        }
        let quiet_ms = (self.quiet * 1000 / RATE) as u32;
        if !self.said_quiet
            && self
                .wants
                .quiet_after_ms
                .is_some_and(|after| quiet_ms >= after)
        {
            self.said_quiet = true;
            said.push(Said::Quiet { run: self.id });
        }
        Ok(said)
    }

    /// Takes in what the voice detector made of the next frame.
    fn judge(&mut self, speech: bool, ears: &mut impl Ears) {
        let from = self.section.judged;
        self.section.judged += FRAME;
        if !speech {
            self.section.gap = self.section.judged;
            self.quiet += FRAME;
            return;
        }
        self.quiet = 0;
        self.section.spoken += 1;
        let lead = from.saturating_sub(LEAD);
        let end = self.section.last + TAIL;
        if self.section.first.is_none() {
            self.section.first = Some(lead);
            self.section.heard = lead;
        } else if lead > end {
            // The live words hear the end of what was said before the
            // silence, and then skip it.
            self.live_until(end, ears);
            self.section.heard = lead;
        }
        self.section.last = self.section.judged;
    }

    /// Goes on without live words until the next section.
    fn stop_live(&mut self, ears: &mut impl Ears) {
        if !self.section.stopped {
            self.section.stopped = true;
            ears.drop_live();
        }
    }

    /// Lets the live words hear the section up to `until`.
    fn live_until(&mut self, until: usize, ears: &mut impl Ears) {
        let section = &mut self.section;
        let until = until.min(section.audio.len());
        if section.first.is_none() || section.stopped || !ears.live() || until <= section.heard {
            return;
        }
        match ears.hear(&section.audio[section.heard..until], &self.wants) {
            Ok(words) => {
                section.words = words;
                section.heard = until;
            }
            Err(reason) => {
                eprintln!("the live words stopped: {reason}");
                self.stop_live(ears);
            }
        }
    }

    fn settle_when_due(&mut self, ears: &mut impl Ears) -> Result<(), String> {
        let section = &self.section;
        let Some(first) = section.first else {
            // Nobody spoke yet, so only the lead of what's next matters.
            let keep = LEAD + FRAME;
            if section.audio.len() > 2 * keep {
                let drop = section.judged.saturating_sub(keep).min(section.audio.len());
                self.section.audio.drain(..drop);
                self.section.judged -= drop;
                self.section.gap = self.section.gap.saturating_sub(drop);
                self.section.heard = 0;
            }
            return Ok(());
        };
        let long = section.audio.len() - first;
        let paused = section.judged.saturating_sub(section.last) >= PAUSE;
        if long >= SETTLE_AFTER && paused {
            self.settle(ears, Cut::Paused)
        } else if long >= SETTLE_BY {
            // The last quiet moment, however short, unless that leaves most
            // of the section over.
            let cut = if section.gap > first + long / 2 {
                section.gap
            } else {
                section.judged
            };
            self.settle(ears, Cut::At(cut))
        } else {
            Ok(())
        }
    }

    /// Hears the section whole and settles its text. What's after the cut
    /// starts the next section.
    fn settle(&mut self, ears: &mut impl Ears, cut: Cut) -> Result<(), String> {
        let mut section = std::mem::take(&mut self.section);
        ears.drop_live();
        let Some(first) = section.first else {
            return Ok(());
        };
        let end = match cut {
            Cut::At(at) => at,
            Cut::Stopped | Cut::Paused => section.last + TAIL,
        }
        .min(section.audio.len());
        let text = if section.spoken < LEAST {
            String::new()
        } else {
            match ears.whole(&section.audio[first..end], &self.wants) {
                Ok(text) if !text.trim().is_empty() => text,
                // What you said isn't lost with the last pass.
                _ if !section.words.trim().is_empty() => std::mem::take(&mut section.words),
                other => other?,
            }
        };
        let text = text.trim();
        if !self.settled.is_empty() && !text.is_empty() {
            self.settled.push(' ');
        }
        self.settled.push_str(text);
        if cut != Cut::Stopped {
            let audio = section.audio.split_off(end);
            // Somebody is still speaking at a cut without a pause.
            let speaking = matches!(cut, Cut::At(_));
            self.section = Section {
                judged: section.judged.saturating_sub(end),
                last: audio.len(),
                first: speaking.then_some(0),
                spoken: if speaking { LEAST } else { 0 },
                audio,
                ..Section::default()
            };
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
