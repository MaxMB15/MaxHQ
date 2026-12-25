// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The microphone. It's open only while you dictate. What it hears goes to
//! the helper as it comes and is kept nowhere else.

use std::sync::mpsc;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, ErrorKind, FromSample, Sample, SampleFormat, SizedSample, StreamConfig};
use thiserror::Error;

use crate::resample::{level, Resampler};
use crate::wire::RATE;

/// How much audio goes to the helper at once: 80 ms, which is also how
/// often the level meter moves.
const PIECE: usize = RATE * 8 / 100;

/// How long a microphone may take to start. A headset over Bluetooth takes
/// a second or two.
const PATIENCE: Duration = Duration::from_secs(8);

/// Why the microphone didn't open.
#[derive(Debug, Error)]
pub enum MicError {
    /// There's none.
    #[error("This computer has no microphone.")]
    None,
    /// The one picked in Settings isn't there.
    #[error("{0} isn't connected.")]
    Gone(String),
    /// It didn't start.
    #[error("The microphone didn't start: {0}")]
    Failed(String),
}

/// What the microphone tells.
#[derive(Clone, Debug, PartialEq)]
pub enum Sound {
    /// It heard this, with how loud it was from 0 to 1.
    Heard(Vec<i16>, f32),
    /// It stopped, such as when a headset disconnects.
    Stopped(String),
}

/// An open microphone, which closes when it's dropped.
pub struct Mic {
    /// Dropping it ends the thread that holds the stream.
    _open: mpsc::Sender<()>,
}

/// The names of this computer's microphones, the default one first.
pub fn names() -> Vec<String> {
    let host = cpal::default_host();
    let default = host.default_input_device().map(|device| name(&device));
    let mut names: Vec<String> = default.clone().into_iter().collect();
    if let Ok(devices) = host.input_devices() {
        names.extend(
            devices
                .map(|device| name(&device))
                .filter(|name| Some(name) != default.as_ref()),
        );
    }
    names
}

fn name(device: &Device) -> String {
    device.to_string()
}

impl Mic {
    /// Opens the microphone called `wanted`, or the system's own choice
    /// for none, and calls `sound` with what it hears. The system asks for
    /// permission the first time, and gives silence until you answer.
    pub fn open(
        wanted: Option<String>,
        sound: impl FnMut(Sound) + Send + 'static,
    ) -> Result<Self, MicError> {
        let (open, closed) = mpsc::channel::<()>();
        let (started, start) = mpsc::channel();
        // A stream stays on the thread that made it on some systems.
        std::thread::spawn(move || {
            let stream = match stream(wanted.as_deref(), sound) {
                Ok(stream) => stream,
                Err(error) => {
                    let _ = started.send(Err(error));
                    return;
                }
            };
            let _ = started.send(Ok(()));
            let _ = closed.recv();
            drop(stream);
        });
        start
            .recv_timeout(PATIENCE)
            .map_err(|_| MicError::Failed("it didn't answer".to_owned()))??;
        Ok(Self { _open: open })
    }
}

fn stream(
    wanted: Option<&str>,
    sound: impl FnMut(Sound) + Send + 'static,
) -> Result<cpal::Stream, MicError> {
    let host = cpal::default_host();
    let device = match wanted {
        None => host.default_input_device().ok_or(MicError::None)?,
        Some(wanted) => host
            .input_devices()
            .map_err(failed)?
            .find(|device| name(device) == wanted)
            .ok_or_else(|| MicError::Gone(wanted.to_owned()))?,
    };
    // The microphone's own settings: asking for others would change it for
    // every app that listens to it.
    let supported = device.default_input_config().map_err(failed)?;
    let config = supported.config();
    let stream = match supported.sample_format() {
        SampleFormat::F32 => build::<f32>(&device, config, sound),
        SampleFormat::I16 => build::<i16>(&device, config, sound),
        SampleFormat::I32 => build::<i32>(&device, config, sound),
        SampleFormat::U8 => build::<u8>(&device, config, sound),
        other => Err(MicError::Failed(format!("it records as {other}"))),
    }?;
    stream.play().map_err(failed)?;
    Ok(stream)
}

fn failed(error: impl std::fmt::Display) -> MicError {
    MicError::Failed(error.to_string())
}

fn build<T: SizedSample>(
    device: &Device,
    config: StreamConfig,
    sound: impl FnMut(Sound) + Send + 'static,
) -> Result<cpal::Stream, MicError>
where
    f32: FromSample<T>,
{
    let sound = std::sync::Arc::new(std::sync::Mutex::new(sound));
    let stopped = sound.clone();
    let mut pieces = Pieces::new(config.sample_rate, config.channels);
    device
        .build_input_stream(
            config,
            move |input: &[T], _| {
                let input: Vec<f32> = input.iter().map(|s| f32::from_sample(*s)).collect();
                pieces.take(&input, |piece, level| {
                    if let Ok(mut sound) = sound.lock() {
                        sound(Sound::Heard(piece, level));
                    }
                });
            },
            move |error| {
                if ends(error.kind())
                    && let Ok(mut sound) = stopped.lock()
                {
                    sound(Sound::Stopped(error.to_string()));
                }
            },
            None,
        )
        .map_err(failed)
}

/// Whether the microphone stopped. It also tells of a late buffer, or that
/// it moved to the headset you just put on, and records on.
fn ends(kind: ErrorKind) -> bool {
    matches!(
        kind,
        ErrorKind::DeviceNotAvailable
            | ErrorKind::HostUnavailable
            | ErrorKind::PermissionDenied
            | ErrorKind::ResourceExhausted
            | ErrorKind::StreamInvalidated
    )
}

/// Cuts what the microphone gives into the helper's pieces.
struct Pieces {
    resampler: Resampler,
    ready: Vec<f32>,
}

impl Pieces {
    fn new(rate: u32, channels: u16) -> Self {
        Self {
            resampler: Resampler::new(rate, channels),
            ready: Vec::with_capacity(PIECE * 2),
        }
    }

    fn take(&mut self, input: &[f32], mut give: impl FnMut(Vec<i16>, f32)) {
        self.ready.extend(self.resampler.take(input));
        while self.ready.len() >= PIECE {
            let piece: Vec<f32> = self.ready.drain(..PIECE).collect();
            let loud = level(&piece);
            let samples = piece.iter().map(|s| i16::from_sample(*s)).collect();
            give(samples, loud);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // No test opens a real microphone.
    #[test]
    fn any_buffer_size_gives_even_pieces() {
        let mut pieces = Pieces::new(48_000, 2);
        let mut got = Vec::new();
        for _ in 0..100 {
            pieces.take(&[0.25; 512 * 2], |piece, level| got.push((piece, level)));
        }
        // 51,200 frames at 48 kHz are just over a second.
        assert_eq!(got.len(), 13);
        let (piece, level) = &got[6];
        assert_eq!(piece.len(), PIECE);
        assert!(piece.iter().all(|s| (8_100..=8_300).contains(s)));
        assert!((0.8..=1.0).contains(level));
    }
}
