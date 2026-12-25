// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The speech engine: a C library at a pinned release that runs speech
//! models on the graphics chip, or on the processor without one. Only the
//! helper loads it. Everything unsafe about it stays in this module.
//!
//! The engine's text decoder runs on the processor in thousands of tiny
//! steps, and with several threads each step waits for all of them. On a
//! computer busy with builds that made a sentence take 8 seconds that takes
//! a third of one on a single thread, so every session here has one.

#![allow(unsafe_code)]

mod sys;

use std::ffi::{c_int, c_void, CString};
use std::path::Path;
use std::ptr;
use std::rc::Rc;

use crate::dictation::{Ears, Voice, FRAME};
use crate::files::Bundled;
use crate::pins;
use crate::wire::{Load, Loaded, Wants, RATE};

use sys::Library;

/// How the live words hear the audio, in milliseconds: how far back, how
/// much at a time, and how much of what follows. Less shows words sooner
/// and costs more, since the model hears everything back again each time.
struct Pace {
    left: i32,
    chunk: i32,
    right: i32,
}

/// On a graphics chip, words show about a second after they start, for a
/// sixth of its time on an M4 Max.
const FAST: Pace = Pace {
    left: 2_800,
    chunk: 320,
    right: 320,
};

/// On the processor, about two seconds after, for half that work.
const EASY: Pace = Pace {
    left: 2_800,
    chunk: 560,
    right: 560,
};

/// A model the engine loaded.
struct Model {
    library: Rc<Library>,
    at: *mut c_void,
}

impl Model {
    fn load(library: &Rc<Library>, path: &Path) -> Result<Self, String> {
        let name = c_path(path)?;
        let mut at = ptr::null_mut();
        // SAFETY: the name is a C string and `at` a place for the model.
        let status = unsafe { (library.model_load_file)(name.as_ptr(), ptr::null(), &mut at) };
        ok(library, status)?;
        if at.is_null() {
            return Err("the engine gave no model".to_owned());
        }
        Ok(Self {
            library: library.clone(),
            at,
        })
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        // SAFETY: the model came from this library, and what used it holds
        // it in an `Rc`, so it's gone by now.
        unsafe { (self.library.model_free)(self.at) }
    }
}

/// The error for a status that isn't OK.
fn ok(library: &Library, status: c_int) -> Result<(), String> {
    if status == sys::OK {
        return Ok(());
    }
    // SAFETY: it takes any number and gives a static text.
    Err(unsafe { sys::text((library.status_string)(status)) })
}

fn c_path(path: &Path) -> Result<CString, String> {
    path.to_str()
        .and_then(|path| CString::new(path).ok())
        .ok_or_else(|| format!("{} isn't a name the engine can read", path.display()))
}

/// Opens the engine in `dir`. A downloaded one has to be, to the byte, the
/// libraries this build pins. The one in the app this program is part of
/// has our own signature in place of its makers', so its bytes differ, and
/// macOS checks that signature as it loads them: this program is signed to
/// load only its own team's libraries.
fn open(dir: &Path) -> Result<Rc<Library>, String> {
    let carried = std::env::current_exe()
        .ok()
        .and_then(|program| Bundled::beside(&program))
        .is_some_and(|bundled| bundled.engine == dir);
    if !carried {
        let engine = pins::engine().ok_or("there's no speech engine for this computer")?;
        engine.check(dir)?;
    }
    let library = Rc::new(Library::open(
        &dir.join(pins::ENGINE_LIBRARY),
        &pins::pins().engine.version,
    )?);
    let dir = c_path(dir)?;
    // SAFETY: no callback means no messages, which would otherwise go to
    // stderr by the hundred. The folder is a C string.
    let status = unsafe {
        (library.log_set)(None, ptr::null_mut());
        (library.init_backends)(dir.as_ptr())
    };
    ok(&library, status)?;
    Ok(library)
}

/// Opens the engine this program's app carries and runs its voice
/// detection model on a moment of silence. RELEASING.md has you run it on
/// the signed app, where a library with the wrong signature doesn't load.
pub fn check_carried() -> Result<String, String> {
    let bundled = std::env::current_exe()
        .ok()
        .and_then(|program| Bundled::beside(&program))
        .ok_or("this program isn't in an app that carries the speech engine")?;
    let library = open(&bundled.engine)?;
    let mut voice = VoiceDetector::new(Rc::new(Model::load(&library, &bundled.voice)?))?;
    voice.hear(&vec![0.0; RATE])?;
    Ok(format!("speech engine {}", pins::pins().engine.version))
}

/// Loads the engine and both models.
pub fn load(what: &Load) -> Result<(Recognizer, VoiceDetector, Loaded), String> {
    let library = open(&what.engine)?;
    let voice = VoiceDetector::new(Rc::new(Model::load(&library, &what.voice)?))?;
    let (ears, loaded) = Recognizer::new(Rc::new(Model::load(&library, &what.model)?))?;
    Ok((ears, voice, loaded))
}

/// The speech model with its one session.
pub struct Recognizer {
    model: Rc<Model>,
    session: *mut c_void,
    loaded: Loaded,
    pace: Pace,
    /// Whether the session's stream is on.
    streaming: bool,
}

impl Recognizer {
    fn new(model: Rc<Model>) -> Result<(Self, Loaded), String> {
        let library = model.library.clone();
        // SAFETY: the model is loaded, the structs are the library's own as
        // `Library::open` checked, and its `init` calls fill them in.
        let (loaded, session) = unsafe {
            if (library.model_roles)(model.at) & sys::ROLE_SPEECH == 0 {
                return Err("this model doesn't turn speech into text".to_owned());
            }
            let mut can = std::mem::zeroed::<sys::Capabilities>();
            (library.capabilities_init)(&mut can);
            ok(
                &library,
                (library.model_get_capabilities)(model.at, &mut can),
            )?;
            let languages = (0..can.n_languages.max(0) as usize)
                .map(|n| sys::text(*can.languages.add(n)))
                .collect();
            let loaded = Loaded {
                languages,
                live: can.supports_streaming,
                takes_words: (library.model_supports)(model.at, sys::TAKES_WORDS),
                runs_on: sys::text((library.model_backend)(model.at)),
            };
            let mut params = std::mem::zeroed::<sys::SessionParams>();
            (library.session_params_init)(&mut params);
            params.n_threads = 1;
            let mut session = ptr::null_mut();
            ok(
                &library,
                (library.session_init)(model.at, &params, &mut session),
            )?;
            (loaded, session)
        };
        let pace = if loaded.runs_on.to_uppercase().starts_with("CPU") {
            EASY
        } else {
            FAST
        };
        let ears = Self {
            model,
            session,
            loaded: loaded.clone(),
            pace,
            streaming: false,
        };
        Ok((ears, loaded))
    }

    /// Calls `then` with the run's parameters. Words the live audio can't
    /// take, and languages the model doesn't have, are left out.
    fn with_params<T>(
        &self,
        wants: &Wants,
        words: bool,
        then: impl FnOnce(&sys::RunParams) -> T,
    ) -> T {
        let language = wants
            .language
            .as_ref()
            .filter(|_| self.loaded.languages.len() > 1)
            .filter(|language| self.loaded.languages.contains(language))
            .and_then(|language| CString::new(language.as_str()).ok());
        let words: Vec<CString> = if words && self.loaded.takes_words {
            wants
                .words
                .iter()
                .filter_map(|word| CString::new(word.as_str()).ok())
                .collect()
        } else {
            Vec::new()
        };
        let pointers: Vec<_> = words.iter().map(|word| word.as_ptr()).collect();
        // SAFETY: the library fills the struct in, and what it points at
        // lives until after `then`.
        let mut params = unsafe {
            let mut params = std::mem::zeroed::<sys::RunParams>();
            (self.model.library.run_params_init)(&mut params);
            params
        };
        params.language = language.as_ref().map_or(ptr::null(), |text| text.as_ptr());
        if !pointers.is_empty() {
            params.vocabulary = pointers.as_ptr();
            params.n_vocabulary = i32::try_from(pointers.len()).unwrap_or(i32::MAX);
        }
        then(&params)
    }

    fn begin(&mut self, wants: &Wants) -> Result<(), String> {
        let library = &self.model.library;
        let pace = sys::BufferedStream {
            ext: sys::Ext {
                size: size_of::<sys::BufferedStream>() as u64,
                kind: sys::BUFFERED_STREAM,
            },
            left_ms: self.pace.left,
            chunk_ms: self.pace.chunk,
            right_ms: self.pace.right,
        };
        // SAFETY: the session is this model's and has no stream on. The
        // library copies what it needs of both structs.
        let status = self.with_params(wants, false, |run| unsafe {
            let mut params = std::mem::zeroed::<sys::StreamParams>();
            (library.stream_params_init)(&mut params);
            params.commit_policy = sys::COMMIT_AT_END;
            if (library.model_accepts_ext_kind)(
                self.model.at,
                sys::SLOT_STREAM,
                sys::BUFFERED_STREAM,
            ) {
                params.family = ptr::from_ref(&pace).cast();
            }
            (library.stream_begin)(self.session, run, &params)
        });
        ok(library, status)?;
        self.streaming = true;
        Ok(())
    }

    fn text(&self) -> String {
        // SAFETY: the session's text lives until its next call.
        let text = unsafe { sys::text((self.model.library.full_text)(self.session)) };
        text.trim().to_owned()
    }
}

impl Ears for Recognizer {
    fn live(&self) -> bool {
        self.loaded.live
    }

    fn hear(&mut self, audio: &[f32], wants: &Wants) -> Result<String, String> {
        if !self.streaming {
            self.begin(wants)?;
        }
        let library = &self.model.library;
        for piece in audio.chunks(RATE * 60) {
            // SAFETY: the stream is on, and the library reads the piece
            // during the call. No update struct is asked for.
            let status = unsafe {
                (library.stream_feed)(
                    self.session,
                    piece.as_ptr(),
                    piece.len() as c_int,
                    ptr::null_mut(),
                )
            };
            ok(library, status)?;
        }
        Ok(self.text())
    }

    fn drop_live(&mut self) {
        if std::mem::take(&mut self.streaming) {
            // SAFETY: the session is this model's.
            unsafe { (self.model.library.stream_reset)(self.session) }
        }
    }

    fn whole(&mut self, audio: &[f32], wants: &Wants) -> Result<String, String> {
        self.drop_live();
        let library = &self.model.library;
        // SAFETY: the session is this model's and has no stream on, and the
        // library reads the audio during the call.
        let status = self.with_params(wants, true, |run| unsafe {
            (library.run)(self.session, audio.as_ptr(), audio.len() as c_int, run)
        });
        if status != sys::TRUNCATED && status != sys::REPETITION {
            ok(library, status)?;
        }
        Ok(self.text())
    }
}

impl Drop for Recognizer {
    fn drop(&mut self) {
        // SAFETY: the session is this model's, which `self.model` keeps
        // loaded until after this.
        unsafe { (self.model.library.session_free)(self.session) }
    }
}

/// The voice detection model with its one session.
pub struct VoiceDetector {
    model: Rc<Model>,
    session: *mut c_void,
}

impl VoiceDetector {
    fn new(model: Rc<Model>) -> Result<Self, String> {
        let library = model.library.clone();
        // SAFETY: as in `Recognizer::new`.
        let session = unsafe {
            if (library.model_roles)(model.at) & sys::ROLE_VOICE == 0 {
                return Err("this model doesn't hear when somebody speaks".to_owned());
            }
            let mut info = std::mem::zeroed::<sys::VadInfo>();
            (library.vad_info_init)(&mut info);
            ok(&library, (library.vad_get_info)(model.at, &mut info))?;
            if info.sample_rate != RATE as i32 || info.frame_samples != FRAME as i32 {
                return Err("the voice detection model takes other audio".to_owned());
            }
            let mut params = std::mem::zeroed::<sys::VadSessionParams>();
            (library.vad_session_params_init)(&mut params);
            params.n_threads = 1;
            let mut session = ptr::null_mut();
            ok(
                &library,
                (library.vad_session_init)(model.at, &params, &mut session),
            )?;
            session
        };
        Ok(Self { model, session })
    }
}

impl Voice for VoiceDetector {
    fn hear(&mut self, audio: &[f32]) -> Result<Vec<f32>, String> {
        let library = &self.model.library;
        // SAFETY: the library reads the audio during the call, and its
        // answers live until the next one, so they're copied here.
        unsafe {
            let status =
                (library.vad_stream_feed)(self.session, audio.as_ptr(), audio.len() as c_int);
            ok(library, status)?;
            let mut result = std::mem::zeroed::<sys::VadResult>();
            (library.vad_result_init)(&mut result);
            ok(library, (library.vad_get_result)(self.session, &mut result))?;
            let judged = (library.vad_probs)(self.session);
            if judged.is_null() || result.n_probs <= 0 {
                return Ok(Vec::new());
            }
            Ok(std::slice::from_raw_parts(judged, result.n_probs as usize).to_vec())
        }
    }

    fn reset(&mut self) {
        // SAFETY: the session is this model's.
        unsafe { (self.model.library.vad_stream_reset)(self.session) }
    }
}

impl Drop for VoiceDetector {
    fn drop(&mut self) {
        // SAFETY: as in `Recognizer::drop`.
        unsafe { (self.model.library.vad_session_free)(self.session) }
    }
}

/// Tells macOS that somebody waits for this thread, so it goes before the
/// builds of agents. Other systems have no such call.
pub fn somebody_waits() {
    #[cfg(target_os = "macos")]
    // SAFETY: it only changes this thread's own priority.
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_USER_INTERACTIVE, 0);
    }
}
