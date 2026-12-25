// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Speech to text as the app has it: the settings, the model in use, the
//! download, and one recording at a time. The helper starts with the first
//! recording and stops once nobody has dictated for a while, which gives
//! its memory back.
//!
//! Recording starts before the model is loaded. What you say meanwhile
//! waits for it, so the first words aren't lost.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::files::Files;
use crate::find::{self, FoundSpeechModel};
use crate::helper::{Heard, Helper};
use crate::pins;
use crate::resample::level;
use crate::wire::{Ask, Said, Wants};

/// How long a model may take to load and run the first time. A slow disk
/// reads a gigabyte in some ten seconds.
const TRY_FOR: Duration = Duration::from_secs(90);

/// How long to wait for something that ends in a moment, and how often.
const SOON: Duration = Duration::from_millis(100);
const REMOVE_TRIES: u32 = 30;

/// Your settings for speech to text on this computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SpeechPrefs {
    /// Whether the microphone button shows and its key works.
    pub on: bool,
    /// The model's file, once you picked one.
    pub model: Option<PathBuf>,
    /// The file's SHA-256 when it was picked, for one the size of a model
    /// MaxHQ knows. Only this makes it that model.
    pub model_hash: Option<String>,
    /// The microphone's name, or none for the system's own choice.
    pub microphone: Option<String>,
    /// The language you speak, or none to leave it to the model.
    pub language: Option<String>,
    /// Your own words to get right.
    pub words: Vec<String>,
    /// Seconds without speech after which a recording ends, or none to
    /// let it run.
    pub stop_after: Option<u32>,
    /// Minutes without a recording after which the model leaves memory.
    pub unload_after: u32,
    /// Whether the text is sent as soon as it lands.
    pub send: bool,
}

impl Default for SpeechPrefs {
    fn default() -> Self {
        Self {
            on: true,
            model: None,
            model_hash: None,
            microphone: None,
            language: None,
            words: Vec::new(),
            stop_after: Some(15),
            unload_after: 5,
            send: false,
        }
    }
}

impl SpeechPrefs {
    /// The settings `saved` as JSON, with the defaults for the ones an
    /// older version didn't have.
    pub fn read(saved: serde_json::Value) -> Self {
        let mut prefs = serde_json::to_value(Self::default()).unwrap_or_default();
        if let (Some(prefs), serde_json::Value::Object(saved)) = (prefs.as_object_mut(), saved) {
            prefs.extend(saved);
        }
        serde_json::from_value(prefs).unwrap_or_else(|error| {
            tracing::warn!(%error, "couldn't read the speech settings");
            Self::default()
        })
    }
}

/// Speech to text on this computer, for the dialog and Settings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
pub struct SpeechState {
    /// Whether there's an engine for this computer at all, and the helper
    /// that runs it.
    pub supported: bool,
    /// Whether this is an Intel Mac, whose Settings say why it has none.
    pub intel_mac: bool,
    /// The settings.
    pub prefs: SpeechPrefs,
    /// The model in use, or none until you pick one.
    pub model: Option<SpeechModelInUse>,
    /// The download that's on, or that failed.
    pub download: Option<SpeechDownload>,
}

/// The model in use.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SpeechModelInUse {
    /// What it is and where, or none when the file isn't there any more.
    pub found: Option<FoundSpeechModel>,
    /// The file as it was picked.
    pub path: PathBuf,
    /// Whether MaxHQ downloaded it, so it can also remove it.
    pub downloaded: bool,
}

/// A download.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SpeechDownload {
    /// The model's ID in the catalog, or none for the engine alone.
    pub model: Option<String>,
    /// The bytes so far.
    #[specta(type = specta_typescript::Number)]
    pub done: u64,
    /// The bytes in all.
    #[specta(type = specta_typescript::Number)]
    pub total: u64,
    /// Why it stopped, when it did. What came is kept.
    pub failed: Option<String>,
}

/// A model MaxHQ can download.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SpeechOffer {
    /// Its ID in the catalog.
    pub id: String,
    /// Its name.
    pub name: String,
    /// Who made it.
    pub maker: String,
    /// Its license's name.
    pub license: String,
    /// Where the license is.
    pub license_url: String,
    /// The languages it knows, as codes such as `en`.
    pub languages: Vec<String>,
    /// What's still to download for it, with the engine.
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
}

/// What a recording tells the box you dictate in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DictationEvent {
    /// How loud it is, from 0 to 1.
    Level {
        /// The level.
        level: f32,
    },
    /// The words so far.
    Text {
        /// The words that won't change any more.
        settled: String,
        /// The words after them, which may still change.
        live: String,
    },
    /// The recording ends by itself, and the microphone is off. Its text
    /// follows, and nothing sends it.
    Stopped {
        /// Why.
        why: StopReason,
    },
    /// It's over, with its text, which is empty when nobody spoke.
    Done {
        /// The text.
        text: String,
    },
    /// It failed.
    Failed {
        /// Why, in words.
        reason: String,
    },
}

/// Why a recording ended by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    /// Nobody has spoken for as long as Settings allows.
    Quiet,
    /// You couldn't see that the microphone was on: the screen locked, the
    /// computer slept, or the window was hidden, covered or stuck.
    OutOfSight,
    /// It was as long as a recording may be.
    TooLong,
}

/// Told what a recording tells.
pub type Tell = Arc<dyn Fn(DictationEvent) + Send + Sync>;

/// Told every new state.
pub type Changed = Arc<dyn Fn(SpeechState) + Send + Sync>;

/// Saves the settings.
pub type Save = Box<dyn Fn(&SpeechPrefs) -> Result<(), String> + Send + Sync>;

/// How the service came to be.
pub struct Setup {
    /// The folder for downloads.
    pub files: Files,
    /// The helper's program.
    pub helper: PathBuf,
    /// Whether this build of the app offers speech to text at all.
    pub here: bool,
    /// The settings as saved.
    pub prefs: SpeechPrefs,
    /// Saves them.
    pub save: Save,
    /// Told every new state.
    pub changed: Changed,
    /// Downloads with this client.
    pub client: reqwest::Client,
    /// Runs the helper and the timers, whichever thread asks for them.
    pub runtime: tokio::runtime::Handle,
}

/// Speech to text, one per app.
pub struct Speech {
    me: Weak<Self>,
    files: Files,
    program: PathBuf,
    here: bool,
    save: Save,
    changed: Changed,
    client: reqwest::Client,
    runtime: tokio::runtime::Handle,
    inner: Mutex<Inner>,
}

struct Inner {
    prefs: SpeechPrefs,
    model: Option<SpeechModelInUse>,
    download: Option<SpeechDownload>,
    /// Ends the download that's on.
    downloading: Option<tokio::task::AbortHandle>,
    helper: Option<Running>,
    /// Counts helpers, so what an old one still says is told apart.
    helpers: u32,
    /// Counts recordings.
    runs: u32,
    /// The recording that's on.
    recording: Option<Recording>,
}

struct Running {
    helper: Helper,
    number: u32,
    /// The model it loaded.
    model: PathBuf,
}

struct Recording {
    run: u32,
    tell: Tell,
}

impl Speech {
    /// Starts with the settings as saved. Nothing is loaded yet.
    pub fn new(setup: Setup) -> Arc<Self> {
        let model = setup
            .prefs
            .model
            .as_deref()
            .map(|path| in_use(&setup.files, path, setup.prefs.model_hash.as_deref()));
        Arc::new_cyclic(|me| Self {
            me: me.clone(),
            files: setup.files,
            program: setup.helper,
            here: setup.here,
            save: setup.save,
            changed: setup.changed,
            client: setup.client,
            runtime: setup.runtime,
            inner: Mutex::new(Inner {
                prefs: setup.prefs,
                model,
                download: None,
                downloading: None,
                helper: None,
                helpers: 0,
                runs: 0,
                recording: None,
            }),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether speech to text works on this computer: this build offers it,
    /// there's an engine for the processor, and the helper came along.
    fn supported(&self) -> bool {
        self.here && pins::engine().is_some() && self.program.is_file()
    }

    /// Refuses where [`Speech::supported`] says no, so nothing downloads a
    /// model no helper could run.
    fn only_here(&self) -> Result<(), String> {
        if self.supported() {
            Ok(())
        } else {
            Err("Speech to text isn't available on this computer yet.".to_owned())
        }
    }

    /// Whether there's a model to record with.
    pub fn has_model(&self) -> Result<bool, String> {
        self.only_here()?;
        let mut inner = self.lock();
        let Some(model) = &mut inner.model else {
            return Ok(false);
        };
        if model.found.is_some() && model.path.is_file() {
            return Ok(true);
        }
        // It went since it was picked, which the dialog says.
        model.found = None;
        drop(inner);
        self.publish();
        Ok(false)
    }

    /// How it stands.
    pub fn state(&self) -> SpeechState {
        let inner = self.lock();
        SpeechState {
            supported: self.supported(),
            intel_mac: cfg!(all(target_os = "macos", target_arch = "x86_64")),
            prefs: inner.prefs.clone(),
            model: inner.model.clone(),
            download: inner.download.clone(),
        }
    }

    fn publish(&self) {
        (self.changed)(self.state());
    }

    /// The models MaxHQ can download, the recommended one first.
    pub fn offers(&self) -> Vec<SpeechOffer> {
        if !self.supported() {
            return Vec::new();
        }
        pins::pins()
            .models
            .iter()
            .filter_map(|model| {
                Some(SpeechOffer {
                    id: model.id.clone(),
                    name: model.name.clone(),
                    maker: model.maker.clone(),
                    license: model.license.clone(),
                    license_url: model.license_url.clone(),
                    languages: model.languages.clone(),
                    bytes: self.files.to_download(Some(&model.files.first()?.pin)),
                })
            })
            .collect()
    }

    /// Changes the settings and saves them.
    pub fn set_prefs(&self, prefs: SpeechPrefs) -> Result<(), String> {
        (self.save)(&prefs)?;
        {
            let mut inner = self.lock();
            if inner.prefs.model != prefs.model || inner.prefs.model_hash != prefs.model_hash {
                inner.model = prefs
                    .model
                    .as_deref()
                    .map(|path| in_use(&self.files, path, prefs.model_hash.as_deref()));
            }
            inner.prefs = prefs;
            if !inner.prefs.on && inner.recording.is_none() {
                inner.helper = None;
            }
        }
        self.publish();
        Ok(())
    }

    /// Downloads what the model in use still needs. After an update of
    /// MaxHQ that's a newer engine.
    pub async fn ready(&self) -> Result<(), String> {
        let model = self.lock().prefs.model.clone();
        match model {
            Some(model) if self.files.incomplete(None) => self.install(None, model).await,
            _ => Ok(()),
        }
    }

    /// Uses the speech model at `path`, which stays where it is. It's
    /// checked, and the engine is downloaded when it isn't here yet.
    pub async fn use_file(&self, path: PathBuf) -> Result<(), String> {
        let checked = path.clone();
        tokio::task::spawn_blocking(move || crate::gguf::read(&checked))
            .await
            .map_err(|err| err.to_string())?
            .map_err(|err| err.to_string())?;
        self.install(None, path).await
    }

    /// Downloads the catalog's model `id`, carrying on from what's there,
    /// and uses it. It ends when the download does.
    pub async fn download(&self, id: &str) -> Result<(), String> {
        let pin = pins::model(id)
            .and_then(|model| model.files.first())
            .map(|file| &file.pin)
            .ok_or("MaxHQ doesn't know this model.")?;
        self.install(Some((id, pin)), self.files.model(pin)).await
    }

    async fn install(
        &self,
        wanted: Option<(&str, &'static pins::Pin)>,
        path: PathBuf,
    ) -> Result<(), String> {
        self.only_here()?;
        let me = self.me.upgrade().ok_or("MaxHQ is closing.")?;
        let model = wanted.map(|(id, _)| id.to_owned());
        let pin = wanted.map(|(_, pin)| pin);
        if self.files.incomplete(pin) {
            let task = {
                let mut inner = self.lock();
                if inner.downloading.is_some() {
                    return Err("Another download is still on.".to_owned());
                }
                inner.download = Some(SpeechDownload {
                    model,
                    done: 0,
                    total: self.files.to_download(pin),
                    failed: None,
                });
                let task = self.runtime.spawn(async move { me.fetch(pin).await });
                inner.downloading = Some(task.abort_handle());
                task
            };
            self.publish();
            // It ends without an answer only when you pause it.
            let got = task.await.ok();
            {
                let mut inner = self.lock();
                inner.downloading = None;
                match &got {
                    Some(Err(reason)) => {
                        if let Some(download) = &mut inner.download {
                            download.failed = Some(reason.clone());
                        }
                    }
                    Some(Ok(())) | None => inner.download = None,
                }
            }
            self.publish();
            match got {
                Some(got) => got?,
                None => return Ok(()),
            }
        }
        let hashing = path.clone();
        let hash = tokio::task::spawn_blocking(move || find::known_hash(&hashing))
            .await
            .map_err(|err| err.to_string())?;
        self.try_out(&path).await?;
        let prefs = SpeechPrefs {
            on: true,
            model: Some(path),
            model_hash: hash,
            ..self.lock().prefs.clone()
        };
        self.set_prefs(prefs)
    }

    /// Has a helper of its own load the model and run it once, so a file
    /// that doesn't work never replaces one that does, and so the slow
    /// first run is over before you speak.
    async fn try_out(&self, model: &Path) -> Result<(), String> {
        let (tell, mut told) = tokio::sync::mpsc::unbounded_channel();
        let helper = Helper::start(&self.program, self.files.load(model), move |heard| {
            let _ = tell.send(heard);
        })
        .map_err(|err| format!("Couldn't start speech to text: {err}"))?;
        helper.ask(&Ask::TryOut);
        let answer = async {
            while let Some(heard) = told.recv().await {
                match heard {
                    Heard::Said(Said::Tried) => return Ok(()),
                    Heard::Said(Said::CouldntLoad { reason } | Said::CouldntTry { reason }) => {
                        return Err(format!("The speech model didn't load: {reason}."));
                    }
                    Heard::Said(_) => {}
                    Heard::Gone => break,
                }
            }
            Err("The speech engine stopped while it tried this model.".to_owned())
        };
        tokio::time::timeout(TRY_FOR, answer)
            .await
            .unwrap_or_else(|_| Err("The speech model took too long to load.".to_owned()))
    }

    async fn fetch(&self, pin: Option<&pins::Pin>) -> Result<(), String> {
        // A new number each hundredth is all a progress bar shows.
        let shown = Mutex::new(u64::MAX);
        let progress = |done: u64, total: u64| {
            let step = done * 100 / total.max(1);
            {
                let mut shown = shown.lock().unwrap_or_else(PoisonError::into_inner);
                if std::mem::replace(&mut *shown, step) == step {
                    return;
                }
            }
            if let Some(download) = &mut self.lock().download {
                download.done = done;
                download.total = total;
            }
            self.publish();
        };
        self.files.install(&self.client, pin, &progress).await
    }

    /// Pauses the download that's on. The next one carries on from it.
    pub fn pause(&self) {
        if let Some(task) = &self.lock().downloading {
            task.abort();
        }
    }

    /// Stops using the model and deletes what MaxHQ downloaded for speech
    /// to text. A file it didn't download stays.
    pub async fn remove(&self) -> Result<(), String> {
        self.cancel();
        let (prefs, download) = {
            let mut inner = self.lock();
            inner.helper = None;
            inner.download = None;
            let prefs = SpeechPrefs {
                model: None,
                model_hash: None,
                ..inner.prefs.clone()
            };
            (prefs, inner.downloading.clone())
        };
        self.set_prefs(prefs)?;
        // A download that's still stopping would write its file again.
        if let Some(download) = download {
            download.abort();
            while !download.is_finished() {
                tokio::time::sleep(SOON).await;
            }
        }
        // Windows deletes no library the helper still has open, and that
        // takes a moment to end.
        let mut left = REMOVE_TRIES;
        loop {
            left -= 1;
            match self.files.remove() {
                Err(err) if left == 0 => {
                    return Err(format!("Couldn't delete the download: {err}"));
                }
                Err(_) => tokio::time::sleep(SOON).await,
                Ok(()) => return Ok(()),
            }
        }
    }

    /// Starts a recording that wants `words` right, most important first.
    /// `tell` hears about it until it's over. Audio comes through
    /// [`Speech::audio`].
    pub fn start(&self, words: Vec<String>, tell: Tell) -> Result<u32, String> {
        self.only_here()?;
        let mut inner = self.lock();
        let model = inner
            .prefs
            .model
            .clone()
            .ok_or("Pick a speech model first.")?;
        if !model.is_file() {
            return Err(format!(
                "The speech model isn't at {} any more.",
                model.display()
            ));
        }
        if inner.recording.is_some() {
            return Err("You're dictating somewhere else already.".to_owned());
        }
        if inner
            .helper
            .as_ref()
            .is_none_or(|helper| helper.model != model)
        {
            inner.helpers += 1;
            let number = inner.helpers;
            let me = self.me.clone();
            let _runtime = self.runtime.enter();
            let helper = Helper::start(&self.program, self.files.load(&model), move |heard| {
                if let Some(me) = me.upgrade() {
                    me.heard(number, heard);
                }
            })
            .map_err(|err| format!("Couldn't start speech to text: {err}"))?;
            inner.helper = Some(Running {
                helper,
                number,
                model,
            });
        }
        inner.runs += 1;
        let run = inner.runs;
        let wants = Wants {
            words,
            language: inner.prefs.language.clone(),
            quiet_after_ms: inner
                .prefs
                .stop_after
                .map(|after| after.saturating_mul(1000)),
        };
        if let Some(running) = &inner.helper {
            running.helper.ask(&Ask::Start { run, wants });
        }
        inner.recording = Some(Recording { run, tell });
        Ok(run)
    }

    /// Takes audio of recording `run`. Audio of an earlier one is dropped.
    pub fn audio(&self, run: u32, samples: &[i16], loud: f32) {
        let tell = {
            let inner = self.lock();
            let Some(recording) = inner.recording.as_ref().filter(|on| on.run == run) else {
                return;
            };
            if let Some(running) = &inner.helper {
                running.helper.audio(samples);
            }
            recording.tell.clone()
        };
        tell(DictationEvent::Level { level: loud });
    }

    /// Takes audio as numbers from -1 to 1, as a recording's file has it.
    pub fn audio_of(&self, run: u32, samples: &[f32]) {
        let whole: Vec<i16> = samples
            .iter()
            .map(|s| (s * 32_767.0).clamp(-32_768.0, 32_767.0) as i16)
            .collect();
        self.audio(run, &whole, level(samples));
    }

    /// Ends the recording. Its text comes through what it tells.
    pub fn finish(&self) {
        let inner = self.lock();
        if inner.recording.is_some()
            && let Some(running) = &inner.helper
        {
            running.helper.ask(&Ask::Finish);
        }
    }

    /// Forgets the recording, whose teller hears nothing more.
    pub fn cancel(&self) {
        let mut inner = self.lock();
        if inner.recording.take().is_some()
            && let Some(running) = &inner.helper
        {
            running.helper.ask(&Ask::Cancel);
        }
        drop(inner);
        self.rest();
    }

    /// Ends the recording because the microphone did, with `reason`. What
    /// was said still lands.
    pub fn microphone_stopped(&self, run: u32, reason: &str) {
        tracing::warn!(reason, "the microphone stopped");
        if self
            .lock()
            .recording
            .as_ref()
            .is_some_and(|on| on.run == run)
        {
            self.finish();
        }
    }

    /// Takes in what helper `number` said.
    fn heard(&self, number: u32, heard: Heard) {
        let mut inner = self.lock();
        if inner.helper.as_ref().is_none_or(|on| on.number != number) {
            return;
        }
        let (event, over) = match heard {
            Heard::Said(Said::Loaded(loaded)) => {
                tracing::info!(runs_on = loaded.runs_on, "the speech model is loaded");
                return;
            }
            Heard::Said(Said::Text { run, settled, live }) if inner.is(run) => {
                (DictationEvent::Text { settled, live }, false)
            }
            Heard::Said(Said::Quiet { run }) if inner.is(run) => {
                if let Some(running) = &inner.helper {
                    running.helper.ask(&Ask::Finish);
                }
                let why = StopReason::Quiet;
                (DictationEvent::Stopped { why }, false)
            }
            Heard::Said(Said::Done { run, text }) if inner.is(run) => {
                (DictationEvent::Done { text }, true)
            }
            Heard::Said(Said::Failed { run, reason }) if inner.is(run) => {
                (DictationEvent::Failed { reason }, true)
            }
            Heard::Said(Said::CouldntLoad { reason }) => {
                inner.helper = None;
                let reason = format!("The speech model didn't load: {reason}.");
                (DictationEvent::Failed { reason }, true)
            }
            Heard::Gone => {
                inner.helper = None;
                let reason = "Speech to text stopped unexpectedly. Try again.".to_owned();
                (DictationEvent::Failed { reason }, true)
            }
            // About a recording that was canceled.
            Heard::Said(_) => return,
        };
        let tell = inner.recording.as_ref().map(|on| on.tell.clone());
        if over {
            inner.recording = None;
        }
        drop(inner);
        if let Some(tell) = tell {
            tell(event);
        }
        if over {
            self.rest();
        }
    }

    /// Unloads the model once nobody has dictated for as long as Settings
    /// says.
    fn rest(&self) {
        let (runs, minutes) = {
            let inner = self.lock();
            (inner.runs, inner.prefs.unload_after)
        };
        let me = self.me.clone();
        self.runtime.spawn(async move {
            tokio::time::sleep(Duration::from_secs(u64::from(minutes) * 60)).await;
            if let Some(me) = me.upgrade() {
                let mut inner = me.lock();
                if inner.recording.is_none() && inner.runs == runs {
                    inner.helper = None;
                }
            }
        });
    }

    /// Looks for speech models on this computer, the ones MaxHQ
    /// downloaded before among them. It reads files, so it runs apart from
    /// the app's own work.
    pub async fn look(&self, home: PathBuf) -> Vec<FoundSpeechModel> {
        let ours = find::Place {
            name: OURS,
            dir: self.files.models(),
        };
        tokio::task::spawn_blocking(move || {
            let mut places = vec![ours];
            places.extend(find::places(&home, |name| {
                std::env::var_os(name).map(PathBuf::from)
            }));
            find::look(&places)
        })
        .await
        .unwrap_or_default()
    }
}

impl Inner {
    /// Whether `run` is the recording that's on.
    fn is(&self, run: u32) -> bool {
        self.recording.as_ref().is_some_and(|on| on.run == run)
    }
}

/// What the dialog calls the folder MaxHQ downloads to.
const OURS: &str = "MaxHQ";

/// What the picked file is, from its header and the hash it had then.
fn in_use(files: &Files, path: &Path, hash: Option<&str>) -> SpeechModelInUse {
    let downloaded = files.owns(path);
    SpeechModelInUse {
        found: find::describe(path, if downloaded { OURS } else { "" }, hash),
        path: path.to_owned(),
        downloaded,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn older_settings_read_with_the_defaults_for_what_came_since() {
        let read = SpeechPrefs::read(json!({ "on": false, "words": ["Quietmark"], "gone": 1 }));
        assert!(!read.on);
        assert_eq!(read.words, ["Quietmark"]);
        assert_eq!(read.stop_after, Some(15));
        // None is a choice of its own: never stop.
        assert_eq!(
            SpeechPrefs::read(json!({ "stop_after": null })).stop_after,
            None
        );
        assert_eq!(
            SpeechPrefs::read(json!({ "on": "yes" })),
            SpeechPrefs::default()
        );
        assert_eq!(SpeechPrefs::read(json!(null)), SpeechPrefs::default());
        let whole = serde_json::to_value(&read).unwrap();
        assert_eq!(SpeechPrefs::read(whole), read);
    }
}
