// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files of an agent that goes back to one of your messages: which ones
//! aren't as they were just before it, who changed each, and so which go
//! back unless you say otherwise.
//!
//! They come from the saves around the agent's turns ([`crate::saves`]), and
//! not from the edits in its timeline, which miss what commands change. The
//! edits only tell a file the agent named from one that a command changed,
//! or you did by hand during a turn.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use maxhq_core::fs_ext;
use maxhq_core::rewind::{self, Edited, EditedFile};
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::rewind::{
    RewindAgentName, RewindBy, RewindChange, RewindFile, RewindFileList, RewindFiles,
    RewindFilesStay as Stay, RewindStays, RewindUnsaved, RewindUnsavedList, RewindUnsavedWhy,
    MAX_LISTED,
};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemBody, TimelineItem, TurnId};
use tokio::sync::oneshot;
use tracing::warn;
use uuid::Uuid;

use super::held::{is_busy, Held};
use super::rewind::edited;
use super::saves::top_of;
use super::timeline::is_tool;
use super::Manager;
use crate::checkout::{RelPath, Why};
use crate::db::Db;
use crate::drive::Place;
use crate::saves::{may_change, Limits, Past, Save, Saves, Side, Whose, READ_WITHIN};

/// How long the read waits for the saves after the agent's last turn.
const LANDS_WITHIN: Duration = Duration::from_secs(10);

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
            stays: None,
        }
    }
}

impl Manager {
    /// What reading the files of `held` needs, for when it goes back to just
    /// before the message that started `turn`.
    pub(super) fn files_ask(&self, agent: AgentId, held: &Held, turn: &TurnId) -> FilesAsk {
        let limits = if held.guest.is_some() {
            Err(Stay::Container)
        } else {
            self.saves_limits(held.agent.workspace).ok_or(Stay::Off)
        };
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
        let named: HashSet<&RelPath> = edits.iter().filter_map(|(_, path)| path.as_ref()).collect();

        let (mut back, mut ask) = (RewindFileList::default(), RewindFileList::default());
        let mut unsaved: Vec<(RelPath, Why)> = Vec::new();
        let mut goes: HashSet<RelPath> = HashSet::new();
        let mut seen: HashSet<RelPath> = HashSet::new();
        for (id, one) in (0..).zip(traced) {
            let path = one.differs.path;
            let edited = named.contains(&path);
            seen.insert(path.clone());
            let change = match (&one.differs.before, &one.differs.after) {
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
        let stays = (edits.into_iter())
            .filter(|(_, path)| match path {
                // A file outside the checkout stays, and so does one that's
                // neither back on its own nor about to go back.
                None => true,
                Some(path) => !goes.contains(path) && (seen.contains(path) || never.contains(path)),
            })
            .map(|(edit, _)| edit)
            .collect();
        Ok(FilesRead {
            files: RewindFiles::Changed {
                list: Uuid::now_v7().to_string(),
                back,
                ask,
                unsaved: unsaved_list(&unsaved),
            },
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
        let known: HashSet<&TurnId> = (rows.iter())
            .flat_map(|(turn, _, saves)| [turn].into_iter().chain(&saves.joined))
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
        let mut past: Vec<(Timestamp, Past)> = (rows.into_iter())
            .map(|(_, at, saves)| (at, Past::Turn(Box::new(saves))))
            .collect();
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
        count: u32::try_from(unsaved.len()).unwrap_or(u32::MAX),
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
