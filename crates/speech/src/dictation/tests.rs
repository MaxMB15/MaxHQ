// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The models here read the audio as numbers: a frame's samples all hold
//! the same value, 0 for silence and otherwise the number of the word being
//! said. So the tests see exactly which audio each model heard.

use super::*;

/// Gives the words it hears, and says what it was given.
#[derive(Default)]
struct FakeEars {
    no_live: bool,
    live_fails: bool,
    fails: bool,
    live: Vec<f32>,
    wholes: Vec<usize>,
    live_samples: usize,
}

fn words(audio: &[f32]) -> String {
    let mut last = 0;
    let mut text = Vec::new();
    for sample in audio {
        let word = *sample as usize;
        if word != 0 && word != last {
            text.push(format!("w{word}"));
        }
        last = word;
    }
    text.join(" ")
}

impl Ears for FakeEars {
    fn live(&self) -> bool {
        !self.no_live
    }
    fn hear(&mut self, audio: &[f32], _: &Wants) -> Result<String, String> {
        if self.live_fails {
            return Err("the stream broke".into());
        }
        self.live.extend_from_slice(audio);
        self.live_samples += audio.len();
        Ok(words(&self.live).to_uppercase())
    }
    fn drop_live(&mut self) {
        self.live.clear();
    }
    fn whole(&mut self, audio: &[f32], _: &Wants) -> Result<String, String> {
        self.wholes.push(audio.len());
        if self.fails {
            return Err("the engine stopped".into());
        }
        Ok(words(audio))
    }
}

/// Calls every sample that isn't 0 speech.
#[derive(Default)]
struct FakeVoice {
    left: Vec<f32>,
}

impl Voice for FakeVoice {
    fn hear(&mut self, audio: &[f32]) -> Result<Vec<f32>, String> {
        self.left.extend_from_slice(audio);
        let whole = self.left.len() / FRAME * FRAME;
        let judged = self.left.drain(..whole).collect::<Vec<_>>();
        Ok(judged
            .chunks(FRAME)
            .map(|frame| {
                if frame.iter().any(|s| *s != 0.0) {
                    0.9
                } else {
                    0.1
                }
            })
            .collect())
    }
    fn reset(&mut self) {
        self.left.clear();
    }
}

fn dictation(ears: FakeEars) -> Dictation<FakeEars, FakeVoice> {
    let mut dictation = Dictation::new(ears, FakeVoice::default());
    dictation.start(1, Wants::default());
    dictation
}

/// `seconds` of the word `word`, or of silence for 0.
fn say(word: usize, seconds: f32) -> Vec<f32> {
    vec![word as f32; (seconds * RATE as f32) as usize]
}

/// Plays `audio` in pieces as the microphone would.
fn play(dictation: &mut Dictation<FakeEars, FakeVoice>, audio: &[f32]) -> Vec<Said> {
    audio
        .chunks(1280)
        .flat_map(|piece| dictation.hear(piece))
        .collect()
}

fn live(said: &[Said]) -> Vec<(String, String)> {
    said.iter()
        .filter_map(|said| match said {
            Said::Text { settled, live, .. } => Some((settled.clone(), live.clone())),
            _ => None,
        })
        .collect()
}

fn done(dictation: &mut Dictation<FakeEars, FakeVoice>) -> String {
    match dictation.finish() {
        Some(Said::Done { run: 1, text }) => text,
        other => panic!("{other:?}"),
    }
}

#[test]
fn live_words_show_as_you_speak_and_the_whole_recording_replaces_them() {
    let mut dictation = dictation(FakeEars::default());
    let said = play(
        &mut dictation,
        &[say(0, 1.0), say(1, 0.5), say(2, 0.5)].concat(),
    );
    assert_eq!(
        live(&said),
        [
            (String::new(), "W1".to_owned()),
            (String::new(), "W1 W2".to_owned())
        ]
    );
    assert_eq!(done(&mut dictation), "w1 w2");
    assert!(dictation.finish().is_none(), "it's over");
}

#[test]
fn a_recording_nobody_spoke_in_never_reaches_the_model() {
    let mut dictation = dictation(FakeEars::default());
    assert_eq!(play(&mut dictation, &say(0, 30.0)), []);
    assert_eq!(done(&mut dictation), "");
    assert_eq!(dictation.ears.live_samples, 0);
    assert!(dictation.ears.wholes.is_empty());
}

#[test]
fn silence_before_speech_isnt_kept() {
    let mut dictation = dictation(FakeEars::default());
    play(&mut dictation, &say(0, 60.0));
    let kept = dictation.run.as_ref().unwrap().section.audio.len();
    assert!(kept < RATE, "{kept} samples");
    play(&mut dictation, &say(1, 1.0));
    assert_eq!(done(&mut dictation), "w1");
    // The word, its lead and nothing of the minute before it.
    assert!(dictation.ears.wholes[0] < RATE * 2);
}

#[test]
fn the_live_words_skip_silence_and_the_last_pass_hears_it() {
    let mut dictation = dictation(FakeEars::default());
    play(
        &mut dictation,
        &[say(1, 1.0), say(0, 5.0), say(2, 1.0)].concat(),
    );
    let heard = dictation.ears.live_samples;
    assert!(heard > RATE * 2 && heard < RATE * 3, "{heard} samples");
    assert_eq!(done(&mut dictation), "w1 w2");
    assert!(dictation.ears.wholes[0] >= RATE * 7);
}

#[test]
fn a_long_recording_settles_at_a_pause_and_goes_on() {
    let mut dictation = dictation(FakeEars::default());
    let said = play(
        &mut dictation,
        &[
            say(1, 30.0),
            say(0, 1.0),
            say(2, 20.0),
            say(0, 1.0),
            say(3, 1.0),
        ]
        .concat(),
    );
    // The first pause comes before a section is long enough.
    assert_eq!(dictation.ears.wholes.len(), 1);
    assert_eq!(
        live(&said).last().unwrap(),
        &("w1 w2".to_owned(), "W3".to_owned())
    );
    assert_eq!(done(&mut dictation), "w1 w2 w3");
}

#[test]
fn a_recording_without_a_pause_settles_at_its_last_quiet_moment() {
    let mut dictation = dictation(FakeEars::default());
    play(
        &mut dictation,
        &[say(1, 100.0), say(0, 0.1), say(2, 20.0)].concat(),
    );
    assert_eq!(dictation.ears.wholes.len(), 1);
    assert!(dictation.ears.wholes[0] < RATE * 101);
    // The cut falls in the quiet moment, so no word is halved or doubled.
    assert_eq!(done(&mut dictation), "w1 w2");
}

#[test]
fn it_says_once_that_nobody_speaks() {
    let mut dictation = dictation(FakeEars::default());
    dictation.start(
        1,
        Wants {
            quiet_after_ms: Some(2_000),
            ..Wants::default()
        },
    );
    let spoke = play(
        &mut dictation,
        &[say(0, 1.5), say(1, 1.0), say(0, 1.5)].concat(),
    );
    assert!(
        !spoke.contains(&Said::Quiet { run: 1 }),
        "speech starts it over"
    );
    let quiet = play(&mut dictation, &say(0, 5.0));
    assert_eq!(quiet, [Said::Quiet { run: 1 }]);
}

#[test]
fn live_words_that_fall_behind_stop_and_the_final_text_is_whole() {
    let mut dictation = dictation(FakeEars::default());
    // The first piece also holds what was said while the model loaded.
    dictation.hear(&say(1, 4.0));
    dictation.hear(&say(2, 3.0));
    let heard = dictation.ears.live_samples;
    assert!(heard > RATE * 6, "it was catching up");
    dictation.hear(&say(3, 3.0));
    assert_eq!(dictation.ears.live_samples, heard);
    assert_eq!(done(&mut dictation), "w1 w2 w3");
}

#[test]
fn live_words_that_fail_dont_lose_what_was_said() {
    let mut dictation = dictation(FakeEars {
        live_fails: true,
        ..FakeEars::default()
    });
    assert_eq!(play(&mut dictation, &say(1, 2.0)), []);
    assert_eq!(done(&mut dictation), "w1");
}

#[test]
fn a_click_isnt_speech_and_a_short_word_is() {
    let mut dictation = dictation(FakeEars::default());
    play(
        &mut dictation,
        &[say(0, 0.512), say(1, 0.064), say(0, 1.0)].concat(),
    );
    assert_eq!(done(&mut dictation), "");
    assert!(dictation.ears.wholes.is_empty());
    dictation.start(1, Wants::default());
    play(
        &mut dictation,
        &[say(0, 0.512), say(1, 0.2), say(0, 1.0)].concat(),
    );
    assert_eq!(done(&mut dictation), "w1");
}

#[test]
fn a_model_without_live_words_still_gives_the_final_text() {
    let mut dictation = dictation(FakeEars {
        no_live: true,
        ..FakeEars::default()
    });
    assert_eq!(play(&mut dictation, &say(1, 2.0)), []);
    assert_eq!(done(&mut dictation), "w1");
}

#[test]
fn a_failed_last_pass_keeps_the_live_words() {
    let mut dictation = dictation(FakeEars {
        fails: true,
        ..FakeEars::default()
    });
    play(&mut dictation, &say(1, 2.0));
    assert_eq!(done(&mut dictation), "W1");
    // With nothing to fall back on, it says why.
    dictation.ears.no_live = true;
    dictation.start(2, Wants::default());
    play(&mut dictation, &say(1, 2.0));
    assert_eq!(
        dictation.finish(),
        Some(Said::Failed {
            run: 2,
            reason: "the engine stopped".into()
        })
    );
}

#[test]
fn canceling_forgets_what_was_said() {
    let mut dictation = dictation(FakeEars::default());
    play(&mut dictation, &say(1, 2.0));
    dictation.cancel();
    assert_eq!(dictation.hear(&say(2, 1.0)), []);
    assert!(dictation.finish().is_none());
    dictation.start(1, Wants::default());
    play(&mut dictation, &say(3, 1.0));
    assert_eq!(done(&mut dictation), "w3");
}

#[test]
fn trying_a_model_runs_it_both_ways_and_leaves_nothing_behind() {
    let mut dictation = dictation(FakeEars::default());
    dictation.try_out().unwrap();
    assert_eq!(dictation.ears.live_samples, RATE);
    assert_eq!(dictation.ears.wholes, [RATE]);
    assert!(dictation.finish().is_none());
    dictation.ears.fails = true;
    assert_eq!(dictation.try_out().unwrap_err(), "the engine stopped");
}
