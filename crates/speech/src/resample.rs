// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Turns a microphone's audio into the helper's: one channel at
//! [`RATE`](crate::wire::RATE). A microphone runs at its own rate, usually
//! 48,000 samples a second, and asking it for another changes it for every
//! app. Dropping samples would fold high sounds back into the speech, so
//! each output sample is a windowed sinc over the ones around it.

use std::f64::consts::PI;

use crate::wire::RATE;

/// How many zero crossings of the sinc each side has.
const REACH: f64 = 16.0;

/// Takes audio in pieces of any length and gives what's ready.
pub struct Resampler {
    channels: usize,
    /// The input samples per output sample, as a fraction.
    step: (usize, usize),
    /// The weights of the input around an output sample, one row for each
    /// place it can fall between two input samples. 48,000 a second needs
    /// one row, and 44,100 needs 160.
    rows: Vec<Vec<f32>>,
    /// How many input samples each side of an output sample counts.
    half: usize,
    /// Mono input still needed.
    input: Vec<f32>,
    /// Where in `input` the next output sample falls, and its row.
    at: usize,
    row: usize,
}

impl Resampler {
    /// Takes `channels` interleaved channels at `rate` samples a second.
    pub fn new(rate: u32, channels: u16) -> Self {
        let rate = rate.max(1) as usize;
        let shared = common(rate, RATE);
        let step = (rate / shared, RATE / shared);
        // A little below half the lower rate, for the filter's slope.
        let cutoff = 0.46 / (rate as f64 / RATE as f64).max(1.0);
        let half = (REACH / (2.0 * cutoff)).ceil() as usize;
        let rows = (0..step.1)
            .map(|row| weights(cutoff, half, row as f64 / step.1 as f64))
            .collect();
        Self {
            channels: usize::from(channels.max(1)),
            step,
            rows,
            half,
            // Silence before the first sample, for the samples it needs.
            input: vec![0.0; half],
            at: half,
            row: 0,
        }
    }

    /// Takes more input and gives the output it completes, from -1 to 1.
    pub fn take(&mut self, interleaved: &[f32]) -> Vec<f32> {
        self.input.extend(
            interleaved
                .chunks_exact(self.channels)
                .map(|frame| frame.iter().sum::<f32>() / self.channels as f32),
        );
        let mut out = Vec::new();
        while self.at + self.half < self.input.len() {
            let around = &self.input[self.at + 1 - self.half..=self.at + self.half];
            let weights = &self.rows[self.row];
            out.push(around.iter().zip(weights).map(|(s, w)| s * w).sum());
            self.row += self.step.0;
            self.at += self.row / self.step.1;
            self.row %= self.step.1;
        }
        let done = (self.at + 1).saturating_sub(self.half);
        self.input.drain(..done);
        self.at -= done;
        out
    }
}

/// The weights of the `2 * half` input samples around an output sample that
/// falls `past` the one in the middle. They add up to one.
fn weights(cutoff: f64, half: usize, past: f64) -> Vec<f32> {
    let width = half as f64;
    let row: Vec<f64> = (0..2 * half)
        .map(|n| {
            let x = n as f64 + 1.0 - width - past;
            let turn = PI * 2.0 * cutoff * x;
            let sinc = if turn.abs() < 1e-9 {
                1.0
            } else {
                turn.sin() / turn
            };
            let window = 0.5 + 0.5 * (PI * (x / width).clamp(-1.0, 1.0)).cos();
            sinc * window
        })
        .collect();
    let sum: f64 = row.iter().sum();
    row.iter().map(|weight| (weight / sum) as f32).collect()
}

/// The largest number that divides both.
fn common(a: usize, b: usize) -> usize {
    if b == 0 {
        a
    } else {
        common(b, a % b)
    }
}

/// How loud a piece of audio is, from 0 for silence to 1, for the level
/// meter. It follows decibels, as ears do: 0 is -60 dB and 1 is -10 dB,
/// about as loud as speech into a laptop gets.
pub fn level(audio: &[f32]) -> f32 {
    if audio.is_empty() {
        return 0.0;
    }
    let power = audio.iter().map(|s| s * s).sum::<f32>() / audio.len() as f32;
    let decibels = 10.0 * power.max(1e-12).log10();
    ((decibels + 60.0) / 50.0).clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hertz: f32, rate: u32, seconds: f32) -> Vec<f32> {
        (0..(rate as f32 * seconds) as usize)
            .map(|n| (2.0 * PI * f64::from(hertz) * n as f64 / f64::from(rate)).sin() as f32)
            .collect()
    }

    fn rms(audio: &[f32]) -> f32 {
        (audio.iter().map(|s| s * s).sum::<f32>() / audio.len() as f32).sqrt()
    }

    #[test]
    fn speech_comes_through_and_higher_sounds_dont_fold_back() {
        for rate in [44_100, 48_000, 96_000] {
            let mut speech = Resampler::new(rate, 1);
            let out = speech.take(&tone(1_000.0, rate, 1.0));
            assert!((15_900..=16_000).contains(&out.len()), "{}", out.len());
            let same = tone(1_000.0, RATE as u32, 1.0);
            let off = out.iter().zip(&same).skip(200).map(|(a, b)| (a - b).abs());
            assert!(off.fold(0.0, f32::max) < 0.02, "{rate}");
            // 11 kHz would sound as 5 kHz at 16,000 samples a second.
            let mut high = Resampler::new(rate, 1);
            let out = high.take(&tone(11_000.0, rate, 1.0));
            assert!(rms(&out[200..]) < 0.01, "{rate}: {}", rms(&out[200..]));
        }
    }

    #[test]
    fn pieces_give_what_the_whole_gives() {
        let input = tone(440.0, 48_000, 0.5);
        let whole = Resampler::new(48_000, 1).take(&input);
        let mut resampler = Resampler::new(48_000, 1);
        let pieces: Vec<f32> = input
            .chunks(441)
            .flat_map(|piece| resampler.take(piece))
            .collect();
        assert_eq!(whole.len(), pieces.len());
        assert!(whole.iter().zip(&pieces).all(|(a, b)| (a - b).abs() < 1e-3));
    }

    #[test]
    fn channels_are_mixed_and_a_slower_microphone_works() {
        let mono = tone(300.0, 8_000, 0.5);
        let stereo: Vec<f32> = mono.iter().flat_map(|s| [s * 0.5, s * 1.5]).collect();
        let out = Resampler::new(8_000, 2).take(&stereo);
        assert!((7_900..=8_000).contains(&out.len()), "{}", out.len());
        assert!((rms(&out[200..]) - rms(&mono)).abs() < 0.02);
    }

    #[test]
    fn the_level_goes_from_silence_to_loud_speech() {
        assert_eq!(level(&[]), 0.0);
        assert_eq!(level(&[0.0; 100]), 0.0);
        let quiet = level(&vec![0.01; 100]);
        let loud = level(&vec![0.2; 100]);
        assert!(0.0 < quiet && quiet < loud && loud < 1.0);
        assert_eq!(level(&[1.0; 100]), 1.0);
    }
}
