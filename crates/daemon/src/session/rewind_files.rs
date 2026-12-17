// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files of an agent that goes back to one of your messages: which ones
//! aren't as they were just before it, who changed each, and so which go
//! back unless you say otherwise. And putting them back.
//!
//! They come from the saves around the agent's turns ([`crate::saves`]), and
//! not from the edits in its timeline, which miss what commands change. The
//! edits only tell a file the agent named from one that a command changed,
//! or you did by hand during a turn.
//!
//! Going back with files goes in this order. The files as they are now are
//! saved first, with the checkout's lock held from then on. Then the
//! conversation is swapped, in the one write to the database it always is,
//! and the same write holds which files change next and to what. Only then
//! do they change. So a refusal changed nothing, and a stop of `maxd` after
//! the swap leaves a list that says what was still to be done, whatever the
//! files are by then. The next start looks how far it got and says so on the
//! line where the agent went back. You then carry on or undo it, since
//! nothing changes in a project without you.
//!
//! Undo goes the other way around: the files come back first, and then the
//! conversation. So the line is there until all of it is done, and a stop
//! halfway leaves the same two ways on from it.
//!
//! While files change, a message to another agent in that checkout waits,
//! and an agent that starts to work there by itself ends the run. The files
//! not done by then stay as they are, and the answer names them.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use maxhq_core::fs_ext;
use maxhq_core::rewind::{self, Edited, EditedFile, FilesNote, Named};
use maxhq_protocol::ids::{AgentId, IdempotencyKey};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::rewind::{
    RewindAgentName, RewindBy, RewindChange, RewindCounts, RewindFile, RewindFileList, RewindFiles,
    RewindFilesStay as Stay, RewindLeft, RewindLeftList, RewindLeftWhy, RewindPick, RewindStays,
    RewindUnsaved, RewindUnsavedList, RewindUnsavedWhy, RewoundFiles, RewoundState, MAX_LISTED,
};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemBody, ItemId, TimelineEvent, TimelineItem, TurnId};
use tokio::sync::oneshot;
use tracing::warn;
use uuid::Uuid;

use super::fork::blocking;
use super::held::{is_busy, Held};
use super::rewind::{edited, Later};
use super::saves::top_of;
use super::timeline::is_tool;
use super::{refused, Input, Manager};
use crate::checkout::{RelPath, Why};
use crate::db::Db;
use crate::drive::Place;
use crate::saves::{
    may_change, Aim, EditPlace, FileStep, Halt, Holds, Journal, Limits, Past, PutBack, Ready, Save,
    Saves, Side, Stage, Stop, Went, Whose, READ_WITHIN,
};

/// How long the read waits for the saves after the agent's last turn.
const LANDS_WITHIN: Duration = Duration::from_secs(10);

/// How long the lists a plan gave are kept, and how many for an agent. A
/// window and a phone can each have the dialog open.
const KEEP_LISTS: Duration = Duration::from_secs(60 * 60);
const LISTS: usize = 4;

/// The refusal for a list that went.
const OLD_LIST: &str = "The list of files is too old. Open it again and pick from the new one.";

/// The refusal while files go back in the same checkout already.
const CHANGING: &str = "MaxHQ is putting files back in the same checkout right now. Try again in \
                        a moment.";

/// The refusal for carrying on with nothing.
const NOTHING_LEFT: &str = "There's nothing to carry on with. The files aren't waiting.";

/// The refusal when the files' saves went.
const NO_SAVES: &str = "MaxHQ no longer has the files it saved then, so they stay as they are. \
                        Undo without them to bring only the conversation back.";

/// What else you can do when none of the files can change: as the agent goes
/// back, as that's finished and as it's undone.
const BACK: &str = "Try again, or go back without the files.";
const FINISH: &str = "Try again later, or undo it.";
const UNDO: &str = "Try again, or undo without the files.";

/// What the manager keeps of files that go back.
#[derive(Default)]
pub(super) struct FilesBack {
    /// The lists each agent's plans gave, the newest last.
    lists: HashMap<AgentId, Vec<Arc<Listed>>>,
    /// The runs under way, by the agent whose files change.
    runs: HashMap<AgentId, Run>,
}

/// A run that changes files in a checkout.
struct Run {
    /// The checkout's top folder.
    top: PathBuf,
    stop: Stop,
}

/// The lists a plan gave, to go by once you pick from them.
pub(super) struct Listed {
    name: String,
    turn: TurnId,
    at: Instant,
    /// The save from before the message.
    from: Save,
    /// When the agent's turns since then worked there with nobody else.
    turns: Vec<(Timestamp, Timestamp)>,
    files: Vec<ListedFile>,
    /// The files that stay whatever you pick.
    unsaved: Vec<RelPath>,
    /// How many files the agent edited that aren't as they were, in its
    /// folder and outside.
    edited: (u32, u32),
}

/// A file you can pick.
struct ListedFile {
    id: u32,
    step: FileStep,
    /// Whether it goes back at first.
    back: bool,
}

impl Listed {
    /// The files that go back, and the names of those that don't.
    fn pick(&self, pick: &RewindPick) -> (Vec<FileStep>, Named) {
        let (mut steps, mut still) = (Vec::new(), Named::default());
        let except: HashSet<u32> = pick.except.iter().copied().collect();
        let also: HashSet<u32> = pick.also.iter().copied().collect();
        for file in &self.files {
            let goes =
                also.contains(&file.id) || (file.back && pick.back && !except.contains(&file.id));
            if goes {
                steps.push(file.step.clone());
            } else {
                still.add(&file.step.path.shown());
            }
        }
        for path in &self.unsaved {
            still.add(&path.shown());
        }
        (steps, still)
    }
}

/// What a run needs off the loop.
#[derive(Clone)]
struct Work {
    saves: Saves,
    db: Db,
    cwd: PathBuf,
    limits: Limits,
    stop: Stop,
}

/// Files you picked, before anything is looked at.
pub(super) struct Picked {
    list: Arc<Listed>,
    steps: Vec<FileStep>,
    still: Named,
    /// None when you picked none, so nothing has to change.
    work: Option<Work>,
}

/// Files about to go back, once the conversation has.
pub(super) struct FilesGoing {
    /// The row the database keeps, or none when no file has to change.
    pub(super) back: Option<PutBack>,
    /// How many edited files aren't as they were.
    edited: (u32, u32),
    note: FilesNote,
    run: Option<(Ready, Work)>,
}

/// What came of a run.
pub(super) struct Wrote {
    files: RewoundFiles,
    /// How many of the agent's edits stay, in its folder and outside, once
    /// that's known.
    edits: Option<(u32, u32)>,
    note: Option<String>,
}

/// What came of undoing a run.
pub(super) struct Undone {
    pub(super) files: RewoundFiles,
    /// What the agent reads with your next message, when files stayed.
    pub(super) note: Option<String>,
}

/// What reading an agent's files needs from the session manager.
pub(super) struct FilesAsk {
    saves: Saves,
    db: Db,
    agent: AgentId,
    turn: TurnId,
    cwd: PathBuf,
    /// How much to save, or why the agent's files aren't saved at all.
    limits: Result<Limits, Stay>,
    /// The agents that work now, each with its folder.
    working: Vec<(RewindAgentName, PathBuf)>,
    titles: HashMap<AgentId, String>,
}

/// The files that aren't as they were, and what that leaves of the edits.
pub(super) struct FilesRead {
    pub(super) files: RewindFiles,
    /// What to go by once you pick from them.
    pub(super) listed: Option<Listed>,
    /// The edits whose files stay as they are now, or none when every edit's
    /// does.
    stays: Option<Vec<EditedFile>>,
}

impl FilesRead {
    /// Has `stays` name only the edits whose files stay.
    pub(super) fn narrow(&mut self, stays: &mut RewindStays) {
        if let Some(edits) = self.stays.take() {
            (stays.files, stays.outside) = Default::default();
            for edit in edits {
                rewind::add_edited(stays, edit);
            }
        }
    }
}

impl From<Stay> for FilesRead {
    fn from(why: Stay) -> Self {
        Self {
            files: RewindFiles::Stay { why },
            listed: None,
            stays: None,
        }
    }
}

impl Manager {
    /// What reading the files of `held` needs, for when it goes back to just
    /// before the message that started `turn`.
    pub(super) fn files_ask(&self, agent: AgentId, held: &Held, turn: &TurnId) -> FilesAsk {
        let limits = self.files_limits(held);
        let leads = self.hub.leads();
        let working = (leads.iter())
            .filter(|other| other.id != agent && is_busy(&other.activity))
            .filter_map(|other| {
                let name = RewindAgentName {
                    agent: other.id,
                    title: Some(other.title.clone()),
                };
                Some((name, self.folder_here(other)?))
            })
            .collect();
        FilesAsk {
            saves: self.files_saved.saves().clone(),
            db: self.db.clone(),
            agent,
            turn: turn.clone(),
            cwd: held.cwd.clone(),
            limits,
            working,
            titles: leads.into_iter().map(|one| (one.id, one.title)).collect(),
        }
    }

    /// How much of the checkout of `held` to save, or why its files aren't.
    fn files_limits(&self, held: &Held) -> Result<Limits, Stay> {
        if held.guest.is_some() {
            return Err(Stay::Container);
        }
        self.saves_limits(held.agent.workspace).ok_or(Stay::Off)
    }

    /// Keeps the lists a plan gave, so you can pick from them.
    pub(super) fn keep_list(&mut self, agent: AgentId, list: Listed) {
        let now = self.clock.now();
        let lists = self.files_back.lists.entry(agent).or_default();
        lists.retain(|list| now.saturating_duration_since(list.at) < KEEP_LISTS);
        if lists.len() >= LISTS {
            lists.remove(0);
        }
        lists.push(Arc::new(Listed { at: now, ..list }));
    }

    /// Takes the checkout of `agent` for the files you picked, or says why
    /// it can't. From here on nobody else may start to work there, until
    /// [`Manager::files_over`].
    pub(super) fn files_picked(
        &mut self,
        agent: AgentId,
        turn: &TurnId,
        pick: &RewindPick,
    ) -> Result<Picked, String> {
        let list = (self.files_back.lists.get(&agent).into_iter().flatten())
            .find(|list| list.name == pick.list && list.turn == *turn)
            .cloned()
            .ok_or(OLD_LIST)?;
        let (steps, still) = list.pick(pick);
        let work = if steps.is_empty() {
            None
        } else {
            Some(self.start_run(agent, BACK)?)
        };
        Ok(Picked {
            list,
            steps,
            still,
            work,
        })
    }

    /// Starts a run in the checkout of `agent`, or says why none can and
    /// what you can do `instead`.
    fn start_run(&mut self, agent: AgentId, instead: &str) -> Result<Work, String> {
        let held = self.held.get(&agent).ok_or(NOTHING_LEFT)?;
        let cwd = held.cwd.clone();
        let limits = (self.files_limits(held)).map_err(|why| refusal(&why, instead))?;
        let top = top_of(&cwd).ok_or_else(|| refusal(&Stay::NoCheckout, instead))?;
        if self.files_back.runs.values().any(|run| run.top == top) {
            return Err(CHANGING.to_owned());
        }
        if let Some(agents) = self.working_in(&top, agent) {
            return Err(refusal(&Stay::Working { agents }, instead));
        }
        let stop = Stop::default();
        let run = Run {
            top,
            stop: stop.clone(),
        };
        self.files_back.runs.insert(agent, run);
        Ok(Work {
            saves: self.files_saved.saves().clone(),
            db: self.db.clone(),
            cwd,
            limits,
            stop,
        })
    }

    /// The agents other than `lead` that work in the checkout at `top` or
    /// are about to, or none when there aren't any.
    fn working_in(&self, top: &Path, lead: AgentId) -> Option<Vec<RewindAgentName>> {
        let here = |folder: &Path| top_of(folder).as_deref() == Some(top);
        let about = self.files_saved.about_to_work(self.clock.now());
        let about: HashSet<Option<AgentId>> = (about.into_iter())
            .filter(|(agent, folder)| *agent != Some(lead) && here(folder))
            .map(|(agent, _)| agent)
            .collect();
        let agents: Vec<RewindAgentName> = (self.hub.leads().into_iter())
            .filter(|one| one.id != lead)
            .filter(|one| {
                about.contains(&Some(one.id))
                    || (is_busy(&one.activity)
                        && self.folder_here(one).is_some_and(|folder| here(&folder)))
            })
            .map(|one| RewindAgentName {
                agent: one.id,
                title: Some(one.title),
            })
            .collect();
        (!agents.is_empty() || !about.is_empty()).then_some(agents)
    }

    /// Whether files change now in the checkout around `cwd`, so nothing
    /// else starts there.
    pub(super) fn files_change_in(&self, cwd: &Path) -> bool {
        let runs = &self.files_back.runs;
        !runs.is_empty() && top_of(cwd).is_some_and(|top| runs.values().any(|run| run.top == top))
    }

    /// Ends the run in the checkout where `agent` started to work, before
    /// its next file.
    pub(super) fn files_give_way(&self, agent: AgentId) {
        let runs = || (self.files_back.runs.iter()).filter(|(lead, _)| **lead != agent);
        if runs().next().is_none() {
            return;
        }
        let folder = (self.hub.reported(agent)).and_then(|agent| self.folder_here(&agent));
        let Some(top) = folder.and_then(|folder| top_of(&folder)) else {
            return;
        };
        for (_, run) in runs().filter(|(_, run)| run.top == top) {
            let _ = run.stop.set(Halt::Working);
        }
    }

    /// Ends every run before its next file, as `maxd` stops. The next start
    /// finds how far each got.
    pub(super) fn stop_files(&self) {
        for run in self.files_back.runs.values() {
            let _ = run.stop.set(Halt::Stopping);
        }
    }

    /// Lets go of the checkout of `agent`.
    pub(super) fn files_over(&mut self, agent: AgentId) {
        self.files_back.runs.remove(&agent);
    }

    /// Forgets the lists of an agent that's gone.
    pub(super) fn forget_lists(&mut self, agent: AgentId) {
        self.files_back.lists.remove(&agent);
    }

    /// Has the files of `agent` go back, now that its conversation has. The
    /// request `key` is answered once they have.
    pub(super) fn write_files(
        &self,
        key: IdempotencyKey,
        agent: AgentId,
        marker: ItemId,
        going: FilesGoing,
    ) {
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let at = marker.clone();
            let result = blocking(move || going.write(agent, &at)).await;
            let wrote = Later::Wrote {
                key,
                agent,
                marker,
                result,
            };
            let _ = tx.send(Input::Rewind(Box::new(wrote)));
        });
    }

    /// Carries on with the files a stop of `maxd` left halfway.
    pub(super) fn finish_rewind(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
    ) -> Option<ActionOutcome> {
        if let Some(done) = self.went_back_already(key, agent) {
            return Some(done);
        }
        let held = match self.can_go_back(agent) {
            Ok(held) => held,
            Err(outcome) => return Some(*outcome),
        };
        let marker = match held.rewinds.left.last() {
            Some(left) if left.files && left.undo => left.marker.clone(),
            Some(left) if left.files => return Some(refused(rewind::WROTE_SINCE)),
            _ => return Some(refused(NOTHING_LEFT)),
        };
        let work = match self.start_run(agent, FINISH) {
            Ok(work) => work,
            Err(reason) => return Some(refused(reason)),
        };
        let tx = self.tx.clone();
        self.loading.hold(agent);
        tokio::spawn(async move {
            let at = marker.clone();
            let ready = blocking(move || work.finish(agent, &at)).await;
            let later = match ready {
                Ok(going) => {
                    let at = marker.clone();
                    Later::Wrote {
                        key,
                        agent,
                        marker,
                        result: blocking(move || going.write(agent, &at)).await,
                    }
                }
                Err(reason) => Later::Stayed { key, agent, reason },
            };
            let _ = tx.send(Input::Rewind(Box::new(later)));
        });
        None
    }

    /// Takes the checkout of `agent` to undo what went back there at the
    /// line its conversation left, if files did.
    pub(super) fn files_to_undo(&mut self, agent: AgentId) -> Result<Option<FilesUndo>, String> {
        let waits = (self.held.get(&agent)).and_then(|held| held.rewinds.waiting().cloned());
        let Some(marker) = waits else {
            return Ok(None);
        };
        let work = self.start_run(agent, UNDO)?;
        Ok(Some(FilesUndo {
            agent,
            marker,
            work,
        }))
    }

    /// Takes in what came of the files of `agent`, and answers the request.
    pub(super) fn files_wrote(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
        marker: &ItemId,
        result: Result<Wrote, String>,
    ) {
        let wrote = result.unwrap_or_else(|reason| {
            warn!(%agent, %reason, "the files didn't all go back");
            Wrote::unknown()
        });
        let unsure = wrote.files.state == RewoundState::CutShort;
        let files = Box::new(wrote.files.clone());
        self.show_files(agent, marker, wrote);
        if let Some(held) = self.held.get_mut(&agent) {
            held.rewinds.remember(key);
        }
        self.save(agent);
        self.went_back(key, agent, ActionOutcome::WentBack { files });
        if unsure {
            self.look_at_files(agent);
        }
    }

    /// Shows what became of the files on the line where the agent went back,
    /// and has its next message say so.
    fn show_files(&mut self, agent: AgentId, marker: &ItemId, wrote: Wrote) {
        if let Some(note) = wrote.note
            && let Some(held) = self.held.get_mut(&agent)
            && held.rewinds.note.is_some()
        {
            held.rewinds.note = Some(note);
            self.save(agent);
        }
        let item = (self.timelines.get(&agent))
            .and_then(|timeline| timeline.get(marker))
            .map(Cow::into_owned);
        let Some(mut item) = item else { return };
        if let ItemBody::Rewind { files, stays, .. } = &mut item.body {
            *files = Some(Box::new(wrote.files));
            if let Some(edits) = wrote.edits {
                (stays.files, stays.outside) = edits;
            }
        }
        self.timeline_events(vec![(agent, TimelineEvent::Upsert { item })]);
        self.keep_earlier(agent);
    }

    /// Looks how far the files of `agent` got, when a stop of `maxd` cut the
    /// run short. It changes none.
    pub(super) fn look_at_files(&self, agent: AgentId) {
        let Some(marker) = (self.held.get(&agent))
            .and_then(|held| held.rewinds.waiting())
            .cloned()
        else {
            return;
        };
        let (saves, db) = (self.files_saved.saves().clone(), self.db.clone());
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let at = marker.clone();
            let found = blocking(move || stand(&saves, &db, agent, &at)).await;
            let wrote = found.unwrap_or_else(|reason| {
                warn!(%agent, %reason, "couldn't look how far the files got");
                Wrote::unknown()
            });
            let later = Later::Stands {
                agent,
                marker,
                wrote,
            };
            let _ = tx.send(Input::Rewind(Box::new(later)));
        });
    }

    /// Takes in how far the files of `agent` got, unless you did something
    /// about them meanwhile.
    pub(super) fn files_stand(&mut self, agent: AgentId, marker: &ItemId, wrote: Wrote) {
        let waits = (self.held.get(&agent))
            .is_some_and(|held| held.rewinds.waiting() == Some(marker))
            && !self.files_back.runs.contains_key(&agent);
        // One that was over before the stop says all there is to say, unless
        // an undo of it was cut short.
        let over = (wrote.files.state == RewoundState::Done || wrote.is_unknown())
            && (self.rewound_files(agent, marker))
                .is_some_and(|files| files.state == RewoundState::Done);
        if waits && !over {
            self.show_files(agent, marker, wrote);
        }
    }

    /// What became of the files on the line `marker`, if any were to go
    /// back there.
    pub(super) fn rewound_files(&self, agent: AgentId, marker: &ItemId) -> Option<RewoundFiles> {
        let item = self.timelines.get(&agent)?.get(marker)?;
        let ItemBody::Rewind { files, .. } = &item.body else {
            return None;
        };
        let mut files = files.as_deref().cloned()?;
        if files.state == RewoundState::Writing && !self.files_back.runs.contains_key(&agent) {
            // `maxd` stopped meanwhile, and how far it got isn't in yet.
            files.state = RewoundState::CutShort;
        }
        Some(files)
    }
}

impl Picked {
    /// Saves the files as they are now, and looks which of those you picked
    /// can still go back at the line `marker`. The message and the turns
    /// after it made `commits` commits. This blocks.
    pub(super) fn ready(self, marker: &ItemId, commits: u32) -> Result<FilesGoing, String> {
        let edited = self.list.edited;
        let Some(work) = self.work else {
            return Ok(FilesGoing {
                back: None,
                edited,
                note: FilesNote::Back(0, self.still),
                run: None,
            });
        };
        let (from, turns) = (self.list.from.clone(), self.list.turns.clone());
        let aim = Aim::back(&marker.0, from.clone(), self.steps, turns.clone());
        let ready =
            (work.saves.ready(&work.cwd, work.limits, aim)).map_err(|why| refusal(&why, BACK))?;
        let back = PutBack {
            before: ready.now.clone(),
            after: from,
            put: Journal {
                stage: Stage::Putting,
                files: ready.files(),
                turns,
                made: ready.makes.clone(),
                commits,
                edited,
                still: self.still,
            },
        };
        Ok(FilesGoing {
            back: Some(back),
            edited,
            note: FilesNote::CutShort,
            run: Some((ready, work)),
        })
    }
}

impl FilesGoing {
    /// The line that the agent reads if nothing more comes of its files.
    pub(super) fn note(&self) -> &FilesNote {
        &self.note
    }

    /// Whether files still have to change.
    pub(super) fn runs(&self) -> bool {
        self.run.is_some()
    }

    /// What the line where the agent goes back says of its files for now.
    pub(super) fn show(&self, stays: &mut RewindCounts) -> RewoundFiles {
        (stays.files, stays.outside) = self.edited;
        let waiting = self.back.as_ref().map_or(0, |back| back.put.files.len());
        let state = if self.runs() {
            RewoundState::Writing
        } else {
            RewoundState::Done
        };
        rewound(state, 0, waiting, &[])
    }

    /// Changes the files. This blocks.
    fn write(self, agent: AgentId, marker: &ItemId) -> Result<Wrote, String> {
        let (Some(mut back), Some((ready, work))) = (self.back, self.run) else {
            return Err(NOTHING_LEFT.to_owned());
        };
        let went = work.saves.put(&ready, &work.stop);
        if went.cut_short {
            return Err("maxd is stopping".to_owned());
        }
        let wrote = over(&mut back, &went);
        if let Err(err) = work.db.keep_put_back(agent, &marker.0, &back) {
            // The next start finds that they're all done.
            warn!(%err, %agent, "couldn't store that the files went back");
        }
        Ok(wrote)
    }
}

impl Work {
    /// Readies the rest of the files that a stop cut short. This blocks.
    fn finish(self, agent: AgentId, marker: &ItemId) -> Result<FilesGoing, String> {
        let mut back = put_back(&self.db, agent, marker)?.ok_or(NO_SAVES)?;
        if back.put.stage == Stage::Put {
            return Err(NOTHING_LEFT.to_owned());
        }
        let aim = back.finish(&marker.0);
        let ready =
            (self.saves.ready(&self.cwd, self.limits, aim)).map_err(|why| refusal(&why, FINISH))?;
        back.put.stage = Stage::Putting;
        keep(&self.db, agent, marker, &back)?;
        Ok(FilesGoing {
            back: Some(back),
            edited: (0, 0),
            note: FilesNote::CutShort,
            run: Some((ready, self)),
        })
    }
}

/// Files about to come back, before the conversation they went with.
pub(super) struct FilesUndo {
    agent: AgentId,
    marker: ItemId,
    work: Work,
}

impl FilesUndo {
    /// Brings the files back, or says why none can, with nothing changed.
    /// This blocks.
    pub(super) fn run(self) -> Result<Undone, String> {
        let (work, marker) = (self.work, &self.marker);
        let mut back = put_back(&work.db, self.agent, marker)?.ok_or(NO_SAVES)?;
        let aim = back.undo(&marker.0);
        let ready =
            (work.saves.ready(&work.cwd, work.limits, aim)).map_err(|why| refusal(&why, UNDO))?;
        // From here on a stop leaves something to carry on with.
        back.put.stage = Stage::Reversing;
        keep(&work.db, self.agent, marker, &back)?;
        let went = work.saves.put(&ready, &work.stop);
        if went.cut_short {
            return Err("maxd is stopping".to_owned());
        }
        let mut left = Named::default();
        for (path, _) in &went.left {
            left.add(&path.shown());
        }
        Ok(Undone {
            files: rewound(RewoundState::Done, went.put.len(), 0, &went.left),
            note: (!went.left.is_empty()).then(|| rewind::undone_note(&left)),
        })
    }
}

impl Wrote {
    /// For files that stopped halfway, when nobody can say how far.
    fn unknown() -> Self {
        Self {
            files: rewound(RewoundState::CutShort, 0, 0, &[]),
            edits: None,
            note: None,
        }
    }

    fn is_unknown(&self) -> bool {
        self.files == Self::unknown().files
    }
}

/// Keeps in `back` the files that went back, now that a run is over, and
/// says what came of it.
fn over(back: &mut PutBack, went: &Went) -> Wrote {
    let put: HashSet<&RelPath> = went.put.iter().map(|step| &step.path).collect();
    back.put.files.retain(|step| put.contains(&step.path));
    back.put.stage = Stage::Put;
    let edits = |place, all: u32| {
        let put = went.put.iter().filter(|step| step.edit == Some(place));
        all.saturating_sub(count(put.count()))
    };
    let (inside, outside) = back.put.edited;
    let mut still = Named::default();
    went.left
        .iter()
        .for_each(|(path, _)| still.add(&path.shown()));
    still.join(&back.put.still);
    let note = FilesNote::Back(count(went.put.len()), still);
    Wrote {
        files: rewound(RewoundState::Done, went.put.len(), 0, &went.left),
        edits: Some((
            edits(EditPlace::Inside, inside),
            edits(EditPlace::Outside, outside),
        )),
        note: Some(rewind::note(back.put.commits, &note)),
    }
}

/// How far the files at the line `marker` got. This blocks.
fn stand(saves: &Saves, db: &Db, agent: AgentId, marker: &ItemId) -> Result<Wrote, String> {
    let mut back = put_back(db, agent, marker)?.ok_or(NO_SAVES)?;
    if back.put.stage == Stage::Put {
        // The stop came right after the last file.
        let went = Went {
            put: back.put.files.clone(),
            ..Went::default()
        };
        return Ok(over(&mut back, &went));
    }
    let stand = saves.stand(&marker.0, &back);
    if back.put.stage == Stage::Putting && stand.waiting == 0 {
        let went = Went {
            put: stand.put,
            left: stand.left,
            ..Went::default()
        };
        let wrote = over(&mut back, &went);
        keep(db, agent, marker, &back)?;
        return Ok(wrote);
    }
    Ok(Wrote {
        files: rewound(
            RewoundState::CutShort,
            stand.put.len(),
            stand.waiting,
            &stand.left,
        ),
        edits: None,
        note: None,
    })
}

fn put_back(db: &Db, agent: AgentId, marker: &ItemId) -> Result<Option<PutBack>, String> {
    db.put_back(agent, &marker.0)
        .map_err(|err| format!("MaxHQ couldn't read which files went back: {err}"))
}

/// Has the database know how far the files are, before any more change.
fn keep(db: &Db, agent: AgentId, marker: &ItemId, back: &PutBack) -> Result<(), String> {
    match db.keep_put_back(agent, &marker.0, back) {
        Ok(true) => Ok(()),
        Ok(false) => Err(NO_SAVES.to_owned()),
        Err(err) => Err(format!(
            "MaxHQ couldn't store the change, so it left the files as they are: {err}"
        )),
    }
}

/// Why nothing changed, when none of the files can, and what you can do
/// `instead`.
fn refusal(why: &Stay, instead: &str) -> String {
    format!("{} So nothing changed. {instead}", rewind::files_stay(why))
}

fn rewound(
    state: RewoundState,
    put: usize,
    waiting: usize,
    left: &[(RelPath, RewindLeftWhy)],
) -> RewoundFiles {
    let named = left.iter().take(MAX_LISTED);
    RewoundFiles {
        state,
        put: count(put),
        waiting: count(waiting),
        left: RewindLeftList {
            count: count(left.len()),
            files: named
                .map(|(path, why)| RewindLeft {
                    path: path.shown().into_owned(),
                    why: why.clone(),
                })
                .collect(),
        },
    }
}

fn count(files: usize) -> u32 {
    u32::try_from(files).unwrap_or(u32::MAX)
}

impl FilesAsk {
    /// Reads which of the agent's files aren't as they were. `gone` are the
    /// items that go, and `place` is where the agent runs. `landed` says
    /// when the saves of its last turn are in, if they aren't yet.
    pub(super) async fn read(
        self,
        landed: Option<oneshot::Receiver<()>>,
        gone: Vec<TimelineItem>,
        place: Place,
    ) -> FilesRead {
        match self.try_read(landed, gone, place).await {
            Ok(read) => read,
            Err(why) => why.into(),
        }
    }

    async fn try_read(
        self,
        landed: Option<oneshot::Receiver<()>>,
        gone: Vec<TimelineItem>,
        place: Place,
    ) -> Result<FilesRead, Stay> {
        let limits = self.limits.clone()?;
        if let Some(landed) = landed
            && tokio::time::timeout(LANDS_WITHIN, landed).await.is_err()
        {
            return Err(Stay::Saving);
        }
        let (ask, from) = off(move || {
            let from = self.may_go()?;
            Ok((self, from))
        })
        .await?;
        let now = ask.saves.save(&ask.cwd, limits).await?;
        off(move || ask.compare(&from, &now, gone, &place)).await
    }

    /// The save from just before the message, or why no file can go back to
    /// it now. This blocks.
    fn may_go(&self) -> Result<Save, Stay> {
        let saves = (self.db.turn_saves(self.agent, &self.turn))
            .map_err(|err| failed(&err))?
            .ok_or(Stay::NoSave)?;
        let from = match (saves.before, saves.problem) {
            (Some(save), _) => save,
            (None, Some(why)) => return Err(why.into()),
            (None, None) => return Err(Stay::NoSave),
        };
        let top = top_of(&self.cwd).ok_or(Stay::NoCheckout)?;
        let agents: Vec<RewindAgentName> = (self.working.iter())
            .filter(|(_, folder)| top_of(folder).as_ref() == Some(&top))
            .map(|(name, _)| name.clone())
            .collect();
        if !agents.is_empty() {
            return Err(Stay::Working { agents });
        }
        let checkout = (self.saves).open(&self.cwd, Instant::now() + READ_WITHIN)?;
        may_change(&checkout, &from)?;
        Ok(from)
    }

    /// The files that differ between the save before the message and `now`.
    /// This blocks.
    fn compare(
        self,
        from: &Save,
        now: &Save,
        gone: Vec<TimelineItem>,
        place: &Place,
    ) -> Result<FilesRead, Stay> {
        let gone = with_left(&self.db, self.agent, gone);
        let past = self.past(&gone)?;
        let traced = self.saves.trace(from, &past, now)?;

        let root = Path::new(&now.root);
        let cwd = fs_ext::canonicalize(&self.cwd).unwrap_or_else(|_| self.cwd.clone());
        let edits: Vec<(EditedFile, Option<RelPath>)> = rewind::edited(&gone, edited(place))
            .into_iter()
            .map(|edit| {
                let path = in_checkout(root, &cwd, &edit.place);
                (edit, path)
            })
            .collect();
        let named: HashMap<&RelPath, EditPlace> = (edits.iter())
            .filter_map(|(edit, path)| Some((path.as_ref()?, EditPlace::of(&edit.place))))
            .collect();

        let (mut back, mut ask) = (RewindFileList::default(), RewindFileList::default());
        let mut unsaved: Vec<(RelPath, Why)> = Vec::new();
        let mut goes: HashSet<RelPath> = HashSet::new();
        let mut seen: HashSet<RelPath> = HashSet::new();
        let mut files = Vec::new();
        for (id, one) in (0..).zip(traced) {
            let path = one.differs.path;
            let edit = named.get(&path).copied();
            let edited = edit.is_some();
            seen.insert(path.clone());
            let (then, now) = (&one.differs.before, &one.differs.after);
            let change = match (then, now) {
                (Side::LeftOut(left), _) | (_, Side::LeftOut(left)) => {
                    // Between turns, what isn't saved is nobody's business
                    // here.
                    if edited || one.whose != Whose::Since {
                        unsaved.push((path, left.why));
                    }
                    continue;
                }
                (Side::Nothing, _) => RewindChange::Remove,
                (_, Side::Nothing) => RewindChange::Make,
                (Side::File(..), Side::File(..)) => RewindChange::Change,
            };
            let holds = |side: &Side| match side {
                Side::File(kind, id) => Some(Holds {
                    kind: *kind,
                    id: *id,
                }),
                _ => None,
            };
            files.push(ListedFile {
                id,
                step: FileStep {
                    path: path.clone(),
                    was: holds(now),
                    now: holds(then),
                    mode: None,
                    edit,
                },
                back: one.whose == Whose::Turns,
            });
            let list = if one.whose == Whose::Turns {
                goes.insert(path.clone());
                &mut back
            } else {
                &mut ask
            };
            list.count += 1;
            if list.files.len() < MAX_LISTED {
                list.files.push(RewindFile {
                    id,
                    path: path.shown().into_owned(),
                    change,
                    by: self.by(one.whose),
                    edited,
                });
            }
        }

        let others: Vec<(RelPath, bool)> = (edits.iter())
            .filter_map(|(edit, path)| Some((path.clone()?, edit.made)))
            .filter(|(path, _)| !seen.contains(path))
            .collect();
        unsaved.extend(self.saves.unsaved(from, now, &others)?);
        unsaved.sort_by(|(one, _), (two, _)| one.cmp(two));
        let never: HashSet<&RelPath> = unsaved.iter().map(|(path, _)| path).collect();
        // A file outside the checkout stays changed, and so does any other
        // one that isn't back on its own.
        let changed: Vec<(EditedFile, Option<RelPath>)> = (edits.into_iter())
            .filter(|(_, path)| {
                (path.as_ref()).is_none_or(|path| seen.contains(path) || never.contains(path))
            })
            .collect();
        let edits = |place| {
            let there = changed
                .iter()
                .filter(|(edit, _)| EditPlace::of(&edit.place) == place);
            count(there.count())
        };
        let edited = (edits(EditPlace::Inside), edits(EditPlace::Outside));
        let stays = (changed.into_iter())
            .filter(|(_, path)| path.as_ref().is_none_or(|path| !goes.contains(path)))
            .map(|(edit, _)| edit)
            .collect();
        let list = Uuid::now_v7().to_string();
        Ok(FilesRead {
            files: RewindFiles::Changed {
                list: list.clone(),
                back,
                ask,
                unsaved: unsaved_list(&unsaved),
            },
            listed: Some(Listed {
                name: list,
                turn: self.turn,
                at: Instant::now(),
                from: from.clone(),
                turns: alone(&past),
                files,
                unsaved: unsaved.into_iter().map(|(path, _)| path).collect(),
                edited,
            }),
            stays: Some(stays),
        })
    }

    /// What went on in the checkout since the save before the message. A
    /// turn that ran tools and has no saves counts too.
    fn past(&self, gone: &[TimelineItem]) -> Result<Vec<Past>, Stay> {
        let rows = (self.db.turn_saves_from(self.agent, &self.turn)).map_err(|err| failed(&err))?;
        let Some(start) = rows.first().map(|(_, at, _)| *at) else {
            return Err(Stay::NoSave);
        };
        let joined = |past: &'_ Past| match past {
            Past::Turn(saves) => saves.joined.clone(),
            _ => Vec::new(),
        };
        let known: HashSet<TurnId> = (rows.iter())
            .flat_map(|(turn, _, past)| [turn.clone()].into_iter().chain(joined(past)))
            .collect();
        let mut unsaved: HashMap<&TurnId, Timestamp> = HashMap::new();
        for item in gone.iter().filter(|item| is_tool(&item.body)) {
            let Some(turn) = item.turn.as_ref().filter(|turn| !known.contains(turn)) else {
                continue;
            };
            let at = item.started_at.unwrap_or(start);
            let first = unsaved.entry(turn).or_insert(at);
            *first = (*first).min(at);
        }
        let unsaved: Vec<Timestamp> = unsaved.into_values().collect();
        let mut past: Vec<(Timestamp, Past)> =
            (rows.into_iter()).map(|(_, at, past)| (at, past)).collect();
        past.extend(unsaved.into_iter().map(|at| (at, Past::Unsaved)));
        past.sort_by_key(|(at, _)| *at);
        Ok(past.into_iter().map(|(_, one)| one).collect())
    }

    fn by(&self, whose: Whose) -> RewindBy {
        match whose {
            Whose::Turns => RewindBy::Turns,
            Whose::Since => RewindBy::Since,
            Whose::Unknown => RewindBy::Unknown,
            Whose::Others(agents) => RewindBy::Others {
                agents: (agents.into_iter())
                    .map(|agent| RewindAgentName {
                        agent,
                        title: self.titles.get(&agent).cloned(),
                    })
                    .collect(),
            },
        }
    }
}

/// When the agent's own turns worked in the checkout with nobody else.
fn alone(past: &[Past]) -> Vec<(Timestamp, Timestamp)> {
    let turn = |past: &Past| match past {
        Past::Turn(turn) if turn.tells_whose() && turn.others.is_empty() => {
            // From once the first save was done until the last one began.
            Some((turn.before.as_ref()?.to, turn.after.as_ref()?.from))
        }
        _ => None,
    };
    past.iter().filter_map(turn).collect()
}

/// `gone` with the items that went earlier, from the conversations the agent
/// left in it. What they did is still there.
fn with_left(db: &Db, agent: AgentId, mut gone: Vec<TimelineItem>) -> Vec<TimelineItem> {
    let mut at = 0;
    while let Some(item) = gone.get(at) {
        if matches!(item.body, ItemBody::Rewind { .. })
            && let Some(left) = db.left_conversation::<TimelineItem>(agent, &item.id.0)
        {
            gone.extend(left);
        }
        at += 1;
    }
    gone
}

/// The path in the checkout at `root` of a file an edit named, or none when
/// it's outside. `cwd` is the agent's folder with no link in its path.
fn in_checkout(root: &Path, cwd: &Path, place: &Edited) -> Option<RelPath> {
    let full = match place {
        Edited::Inside(path) => cwd.join(path),
        Edited::Outside(path) => PathBuf::from(path),
    };
    let parts: Vec<&[u8]> = (full.strip_prefix(root).ok()?.components())
        .map(|part| part.as_os_str().as_encoded_bytes())
        .collect();
    RelPath::new(&parts.join(&b'/'))
}

fn unsaved_list(unsaved: &[(RelPath, Why)]) -> RewindUnsavedList {
    let files = unsaved.iter().take(MAX_LISTED);
    RewindUnsavedList {
        count: count(unsaved.len()),
        files: files
            .map(|(path, why)| RewindUnsaved {
                path: path.shown().into_owned(),
                why: match why {
                    Why::Secret => RewindUnsavedWhy::Secret,
                    Why::TooLarge => RewindUnsavedWhy::TooLarge,
                    Why::Repository => RewindUnsavedWhy::Repository,
                    Why::Ignored => RewindUnsavedWhy::Ignored,
                    Why::Unreadable => RewindUnsavedWhy::Unreadable,
                    Why::Changing => RewindUnsavedWhy::Changing,
                },
            })
            .collect(),
    }
}

fn failed(err: &crate::db::RecordError) -> Stay {
    warn!(%err, "couldn't read the saves of the agent's turns");
    Stay::Failed {
        reason: err.to_string(),
    }
}

/// Runs `work` off the async threads.
async fn off<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Stay> + Send + 'static,
) -> Result<T, Stay> {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|err| {
            Err(Stay::Failed {
                reason: format!("it stopped: {err}"),
            })
        })
}
