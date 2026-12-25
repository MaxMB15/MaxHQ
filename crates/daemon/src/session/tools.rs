// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Running the calls agents make to MaxHQ's own tools. A driver names a
//! call in its effects, the manager runs it off the loop, and its outcome
//! goes back to the same driver, which answers the CLI. A Cursor agent's
//! calls come over its own `maxd mcp` instead, which gets the answer.

use std::path::Component;

use maxhq_core::attached::clean_name;
use maxhq_core::excerpt;
use maxhq_core::fs_ext;
use maxhq_core::quote_span::Quote;
use maxhq_core::tools::{
    projects, status, stretches, visual_name, Call, Open, Opened, Read, Send, Show, Target, Visual,
};
use maxhq_protocol::agents::Actor;
use maxhq_protocol::context::InlineRef;
use maxhq_protocol::ids::{AgentId, IdempotencyKey, SessionId};
use maxhq_protocol::timeline::{Delivery, ItemBody, ItemId, ItemStatus, TimelineItem};
use tokio::sync::mpsc;
use tracing::warn;

use super::agent_tools::{Later, Reply};
use super::loading::Later as Waiting;
use super::lookups::{Take, Taken};
use super::{Input, Manager};
use crate::drive::{Effects, Place, ToolCall, ToolDone, ToolResult};

/// What the agent reads when `maxd` no longer holds it.
const UNKNOWN_AGENT: &str = "MaxHQ doesn't hold this agent any more.";

/// Why the read tool refuses an agent the user didn't attach or quote.
const NOT_ATTACHED: &str = "You can read only the agents the user attached to one of your \
     messages and the items the user quoted in them. None of those agents has that id or \
     title. Ask the user to attach the agent.";

/// Why a read under a permission can't find the agent it names.
const NOT_AN_ID: &str = "Name the agent by the id list_agents gives.";

/// Why the read tool can't tell which attached or quoted agent a title
/// means.
const SAME_TITLE: &str =
    "More than one attached or quoted agent has that title. Name it by its id.";

/// Why the read tool refuses a page of an agent the user only quoted.
const QUOTED_PAGE: &str =
    "The user quoted this agent but didn't attach it, so you can't read its timeline by page.";

/// Why the show tool refuses a `replaces` that names no visual it showed.
const NOT_A_VISUAL: &str = "`replaces` names no visual you showed in this conversation. Give \
     the id an earlier show_visual call returned, or leave `replaces` out to show a new one.";

/// Why the read tool refuses an item the user didn't quote, of an agent
/// the user only quoted.
const NOT_QUOTED: &str =
    "The user quoted other items of this agent, not that one, and didn't attach it.";

/// What the read tool lets the caller read of an agent the user only
/// quoted. The quoted items follow it.
const QUOTED_ITEMS: &str =
    "You can read each item the user quoted with `item`, and the messages around it with `around`:";

/// How the caller gets to read more of an agent the user only quoted.
const ATTACH_FOR_MORE: &str = "To read more of the agent, ask the user to attach it.";

/// Why an agent in a container can't add a project.
const IN_A_CONTAINER: &str = "You run in a container, whose folders aren't on this device. Tell \
     the user to add the project themselves.";

impl Manager {
    /// Starts a tool call from `session`'s driver. The dispatcher's calls
    /// run in [`super::dispatcher`], a read of what the user attached and a
    /// send of files run off the loop here, and the agent tools run in
    /// [`super::agent_tools`].
    pub(super) fn run_tool(&mut self, session: SessionId, call: ToolCall) {
        if self.is_dispatcher(call.agent) {
            return self.dispatcher_call(session, call);
        }
        match call.call {
            Call::SendAttachments(_) | Call::OpenFile(_) | Call::ShowVisual(_) => {
                let reply = Reply::Driver {
                    session,
                    key: call.key,
                };
                self.show(reply, call.call_id, call.agent, call.call);
            }
            Call::ReadAgent(read) if !self.reads_widely(call.agent, &read) => {
                let read_target = self.read_target(Some(call.agent), &read);
                self.note_read(Some(call.agent), read_target);
                let reply = Reply::Driver {
                    session,
                    key: call.key,
                };
                self.read_agent(reply, Some(call.agent), read, false);
            }
            Call::PostUpdate(update) => {
                self.post_update(session, call.key, call.call_id, call.agent, update);
            }
            Call::RequestAction(asked) => {
                let reply = Reply::Driver {
                    session,
                    key: call.key,
                };
                self.request_action(reply, Some(call.agent), call.call_id, asked);
            }
            Call::ReadCommand(_) | Call::WaitOn(_) => {
                let reply = Reply::Driver {
                    session,
                    key: call.key,
                };
                self.command_call(reply, call.agent, call.call);
            }
            Call::AddProject { folder } => {
                let reply = Reply::Driver {
                    session,
                    key: call.key,
                };
                self.add_project(reply, call.agent, &folder);
            }
            _ => self.agent_tool(session, call),
        }
    }

    /// Puts the project of `folder` in your sidebar for `agent`, which you
    /// asked for it, off the loop. A sub-agent's shows as its lead's.
    pub(super) fn add_project(&self, reply: Reply, agent: AgentId, folder: &str) {
        let lead = self.lead_of(agent);
        let Some(held) = self.held.get(&lead) else {
            return shown(&self.tx, reply, Err(UNKNOWN_AGENT.to_owned()));
        };
        if held.guest.is_some() {
            return shown(&self.tx, reply, Err(IN_A_CONTAINER.to_owned()));
        }
        let folder = held.cwd.join(folder);
        let (hub, db, tx) = (self.hub.clone(), self.db.clone(), self.tx.clone());
        tokio::task::spawn_blocking(move || {
            // One folder is one workspace, so a path through `..` goes by
            // the disk's own.
            let climbs = folder.components().any(|part| part == Component::ParentDir);
            let real = climbs.then(|| fs_ext::canonicalize(&folder).ok()).flatten();
            let folder = real.unwrap_or(folder);
            let by = Some(Actor::Agent { agent: lead });
            let result = crate::own_projects::add_folder(&hub, &db, &folder, by)
                .map(|(_, name)| ToolResult::Text(projects::added(&name)));
            shown(&tx, reply, result);
        });
    }

    /// Runs a call to one of the showing tools for `agent`, off the loop.
    /// `call_id` names the copies it keeps, so the same call run again
    /// keeps the same ones.
    fn show(&self, reply: Reply, call_id: String, agent: AgentId, call: Call) {
        // A sub-agent works in its lead's folders.
        let lead = self.lead_of(agent);
        let Some(place) = self.held.get(&lead).map(|held| self.place(held)) else {
            return shown(&self.tx, reply, Err(UNKNOWN_AGENT.to_owned()));
        };
        match call {
            Call::SendAttachments(send) => self.send_attachments(reply, call_id, place, send),
            Call::OpenFile(open) => self.open_file(reply, place, open),
            Call::ShowVisual(show) => match &show.replaces {
                Some(id) if !self.showed(agent, lead, id) => {
                    shown(&self.tx, reply, Err(NOT_A_VISUAL.to_owned()));
                }
                _ => self.show_visual(reply, call_id, place, show),
            },
            _ => {}
        }
    }

    /// Runs a call to one of the showing tools that came over `agent`'s
    /// own `maxd mcp`, as a Cursor agent's do. Its driver can't tell the
    /// call is MaxHQ's, so the manager puts the card on the timeline.
    pub(super) fn show_for_key(&self, key: IdempotencyKey, agent: AgentId, call: Call) {
        let reply = Reply::Own {
            key,
            agent,
            message: call.message(),
        };
        let keyed = (self.held.get(&agent)).is_some_and(|held| held.tools_key.is_some());
        if !keyed || self.is_dispatcher(agent) {
            return shown(&self.tx, reply, Err(UNKNOWN_AGENT.to_owned()));
        }
        self.show(reply, key.to_string(), agent, call);
    }

    /// Puts the card of a call from `agent`'s own `maxd mcp` on its
    /// timeline, after the newest item. It's kept the way a `!` run is,
    /// since the vendor's history doesn't have it.
    pub(super) fn show_card(&mut self, agent: AgentId, id: ItemId, body: ItemBody) {
        if !self.held.contains_key(&agent) {
            return;
        }
        let at = self.clock.wall();
        let item = TimelineItem {
            id,
            agent,
            turn: None,
            parent: None,
            ordinal: 0,
            status: ItemStatus::Completed,
            started_at: Some(at),
            completed_at: Some(at),
            body,
        };
        if !self.loading.waits(agent) {
            return self.add_kept(item, at);
        }
        if let Err(err) = self.db.put_user_run(agent, &item.id.0, None, at, &item) {
            warn!(%err, %agent, "couldn't keep a card");
        }
        self.wait_for(agent, Waiting::Run(item.id));
    }

    /// Copies the files a send names and shows them on the timeline.
    fn send_attachments(&self, reply: Reply, call_id: String, place: Place, send: Send) {
        let tx = self.tx.clone();
        let files = self.files.clone();
        tokio::spawn(async move {
            let result = match send.to {
                // Sending to another agent's timeline goes here, once
                // there's a target for it.
                Target::Own => files
                    .collect(&place, &call_id, send.paths)
                    .await
                    .map(ToolResult::Sent),
            };
            shown(&tx, reply, result);
        });
    }

    /// Copies the files an update names, marks the agent with the update
    /// until you look at it, and shows its card on the timeline.
    fn post_update(
        &self,
        session: SessionId,
        key: String,
        call_id: String,
        agent: AgentId,
        update: status::Update,
    ) {
        let tx = self.tx.clone();
        // A sub-agent works in its lead's folders, and its update marks the
        // lead, which is the row you see.
        let lead = self.lead_of(agent);
        let Some(place) = self.held.get(&lead).map(|held| self.place(held)) else {
            let done = ToolDone {
                key,
                result: Err(UNKNOWN_AGENT.to_owned()),
            };
            let _ = tx.send(Input::ToolDone { session, done });
            return;
        };
        let files = self.files.clone();
        let hub = self.hub.clone();
        tokio::spawn(async move {
            let attachments = if update.paths.is_empty() {
                Ok(Vec::new())
            } else {
                files.collect(&place, &call_id, update.paths).await
            };
            let result = attachments.map(|attachments| {
                hub.post_update(lead, update.message.clone());
                ToolResult::Posted(status::Posted {
                    message: update.message,
                    attachments,
                })
            });
            let _ = tx.send(Input::ToolDone {
                session,
                done: ToolDone { key, result },
            });
        });
    }

    /// Copies the page a show names into the agent's attachments, so its
    /// card can go on the timeline.
    fn show_visual(&self, reply: Reply, call_id: String, place: Place, show: Show) {
        let tx = self.tx.clone();
        let files = self.files.clone();
        tokio::spawn(async move {
            let from_file = matches!(show.page, maxhq_core::tools::Page::Path(_));
            let name = visual_name(&show.title);
            let result =
                files
                    .show(&place, &call_id, show.page, name)
                    .await
                    .map(|(attachment, text)| {
                        ToolResult::Visual(Visual {
                            title: show.title,
                            attachment,
                            replaces: show.replaces.map(ItemId),
                            from_file,
                            stretches: stretches(&text),
                        })
                    });
            shown(&tx, reply, result);
        });
    }

    /// Whether `id` names a visual on the timeline of `agent` or its lead.
    fn showed(&self, agent: AgentId, lead: AgentId, id: &str) -> bool {
        let id = ItemId(id.to_owned());
        [agent, lead]
            .iter()
            .filter_map(|whose| self.timelines.get(whose))
            .filter_map(|timeline| timeline.get(&id))
            .any(|item| matches!(item.body, ItemBody::AgentVisual { .. }))
    }

    /// Checks the file an open names, so its card can go on the timeline.
    /// The file itself is never read.
    fn open_file(&self, reply: Reply, place: Place, open: Open) {
        let tx = self.tx.clone();
        let files = self.files.clone();
        tokio::spawn(async move {
            let result = files.look(&place, open.path).await.map(|looked| {
                ToolResult::Opened(Opened {
                    path: looked.path,
                    line: open.line,
                    outside: looked.outside,
                })
            });
            shown(&tx, reply, result);
        });
    }

    /// Reads a page of another agent's timeline, if the user attached
    /// that agent to one of the caller's messages, or of the caller's
    /// own. Reads one item whole, with the messages around it when the
    /// call asks, if the user attached the agent or quoted that item. A
    /// `wide` read, under a permission to act on this device, may also
    /// read any agent here by its id.
    pub(super) fn read_agent(&self, reply: Reply, caller: Option<AgentId>, read: Read, wide: bool) {
        let what = match (&read.item, read.around) {
            (None, _) => Take::All,
            (Some(item), None) => Take::Item(ItemId(item.clone())),
            (Some(item), Some(_)) => Take::Around(ItemId(item.clone())),
        };
        let attached = match caller {
            Some(agent) if self.held.contains_key(&self.lead_of(agent)) => {
                self.attached(agent, &read.agent, what.item())
            }
            _ => Err(UNKNOWN_AGENT.to_owned()),
        };
        let target = match attached {
            Err(_) if wide => unmarked(&read.agent)
                .parse::<AgentId>()
                .map(|id| (id, true, Vec::new()))
                .map_err(|_| NOT_AN_ID.to_owned()),
            attached => attached,
        };
        let reading = target.and_then(|(target, pageable, quotes)| {
            let quote = match (what.item(), read.position) {
                (Some(item), Some(position)) => Some(starting(&quotes, item, position)?),
                _ => None,
            };
            Ok((self.reading(target, &what)?, pageable, quotes, quote))
        });
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let result = match reading {
                Ok(((named, from), pageable, quotes, quote)) => {
                    from.taken(named.agent).await.map(|taken| {
                        let whose = named.whose();
                        let id = read.item.as_deref().unwrap_or_default();
                        ToolResult::Text(match taken {
                            Taken::All(entries) => {
                                excerpt::page(whose, &entries, read.before, read.limit)
                            }
                            Taken::Item(entry) => match &quote {
                                Some(quote) => excerpt::window(
                                    whose,
                                    id,
                                    entry.as_ref(),
                                    &quotes,
                                    quote,
                                    read.context,
                                ),
                                None => excerpt::item(whose, id, entry.as_ref(), &quotes),
                            },
                            Taken::Around(near) => {
                                let count = read.around.unwrap_or_default();
                                excerpt::around(whose, id, &near, count, pageable, &quotes)
                            }
                        })
                    })
                }
                Err(reason) => Err(reason),
            };
            let later = Later::Answer {
                reply,
                result,
                release: None,
            };
            let _ = tx.send(Input::Agents(Box::new(later)));
        });
    }

    /// The agent a wide read reaches by its id, or none for one the user
    /// attached or quoted, the caller's own, or a name that isn't an id.
    pub(super) fn read_by_id(&self, caller: Option<AgentId>, read: &Read) -> Option<AgentId> {
        let item = read.item.clone().map(ItemId);
        let attached = caller.is_some_and(|agent| {
            self.held.contains_key(&self.lead_of(agent))
                && self.attached(agent, &read.agent, item.as_ref()).is_ok()
        });
        if attached {
            return None;
        }
        unmarked(&read.agent).parse().ok()
    }

    /// The agent a read reaches: one the user attached or quoted, or one
    /// it names by id, but not the caller's own conversation.
    pub(super) fn read_target(&self, caller: Option<AgentId>, read: &Read) -> Option<AgentId> {
        let item = read.item.clone().map(ItemId);
        let target = caller
            .filter(|agent| self.held.contains_key(&self.lead_of(*agent)))
            .and_then(|agent| self.attached(agent, &read.agent, item.as_ref()).ok())
            .map(|(target, ..)| target)
            .or_else(|| unmarked(&read.agent).parse().ok())?;
        let own = caller.is_some_and(|agent| self.lead_of(agent) == self.lead_of(target));
        (!own).then_some(target)
    }

    /// The agent `name` means among those the user attached to a message
    /// `caller` has, or quoted in one: by id, or else by the title the
    /// attachment or quote gave it. With it comes whether the user
    /// attached it, so the caller may page through it, and what they
    /// quoted of `item`, to mark when it's read. Of an agent the
    /// user only quoted, the caller reads only a quoted `item`, and the
    /// messages around it. A sub-agent has its lead's messages. A message
    /// the agent hasn't had, queued or taken back, doesn't count.
    fn attached(
        &self,
        caller: AgentId,
        name: &str,
        item: Option<&ItemId>,
    ) -> Result<(AgentId, bool, Vec<Quote>), String> {
        let lead = self.lead_of(caller);
        // An agent reads its own conversation, as a handoff tells it to
        // for what didn't fit.
        if unmarked(name).parse::<AgentId>().is_ok_and(|id| id == lead) {
            return Ok((lead, true, Vec::new()));
        }
        // Each agent the messages name, once for each title they give it.
        let mut seen: Vec<(AgentId, &str)> = Vec::new();
        let mut whole: Vec<AgentId> = Vec::new();
        let mut quoted: Vec<(AgentId, &ItemId)> = Vec::new();
        let mut quotes: Vec<(AgentId, Quote)> = Vec::new();
        let whose: &[AgentId] = if lead == caller {
            &[caller]
        } else {
            &[caller, lead]
        };
        for timeline in whose.iter().filter_map(|agent| self.timelines.get(agent)) {
            // Messages with pills stay in memory.
            for message in timeline.kept() {
                let ItemBody::UserMessage { refs, delivery, .. } = &message.body else {
                    continue;
                };
                if !matches!(delivery, Delivery::Sent | Delivery::Steer) {
                    continue;
                }
                for inline in refs {
                    let (agent, title) = match inline {
                        InlineRef::Agent { agent, title, .. } => {
                            whole.push(*agent);
                            (*agent, title)
                        }
                        InlineRef::Quote {
                            agent,
                            agent_title,
                            item: quoted_item,
                            text,
                            position,
                            ..
                        } => {
                            if !quoted.contains(&(*agent, quoted_item)) {
                                quoted.push((*agent, quoted_item));
                            }
                            if item == Some(quoted_item) {
                                let quote = Quote {
                                    text: text.clone(),
                                    position: *position,
                                };
                                if !quotes.contains(&(*agent, quote.clone())) {
                                    quotes.push((*agent, quote));
                                }
                            }
                            (*agent, agent_title)
                        }
                        _ => continue,
                    };
                    if !seen.contains(&(agent, title.as_str())) {
                        seen.push((agent, title));
                    }
                }
            }
        }
        let target = named(&seen, unmarked(name))?;
        let quotes: Vec<Quote> = quotes
            .into_iter()
            .filter(|(agent, _)| *agent == target)
            .map(|(_, quote)| quote)
            .collect();
        if whole.contains(&target) {
            return Ok((target, true, quotes));
        }
        let items: Vec<&ItemId> = quoted
            .iter()
            .filter(|(agent, _)| *agent == target)
            .map(|(_, item)| *item)
            .collect();
        match item {
            Some(item) if items.contains(&item) => Ok((target, false, quotes)),
            Some(_) => Err(quoted_only(NOT_QUOTED, &items)),
            None => Err(quoted_only(QUOTED_PAGE, &items)),
        }
    }

    /// Hands a finished tool call back to the driver that asked for it.
    pub(super) async fn tool_done(&mut self, session: SessionId, done: ToolDone) {
        let Some(hold) = self.holds.get_mut(&session) else {
            return;
        };
        let mut fx = Effects::default();
        hold.driver.tool_done(done, &mut fx);
        self.apply_fx(session, fx).await;
    }
}

/// Sends the loop how a showing tool's call went.
pub(super) fn shown(
    tx: &mpsc::UnboundedSender<Input>,
    reply: Reply,
    result: Result<ToolResult, String>,
) {
    let later = Later::Answer {
        reply,
        result,
        release: None,
    };
    let _ = tx.send(Input::Agents(Box::new(later)));
}

/// The agent `name` means among those `seen` holds: by id, or else by a
/// title they give it.
fn named(seen: &[(AgentId, &str)], name: &str) -> Result<AgentId, String> {
    if let Ok(id) = name.parse::<AgentId>()
        && seen.iter().any(|(agent, _)| *agent == id)
    {
        return Ok(id);
    }
    let mut titled: Vec<AgentId> = Vec::new();
    for (agent, title) in seen {
        if title.trim().eq_ignore_ascii_case(name) && !titled.contains(agent) {
            titled.push(*agent);
        }
    }
    match titled.as_slice() {
        [agent] => Ok(*agent),
        [] => Err(NOT_ATTACHED.to_owned()),
        _ => Err(SAME_TITLE.to_owned()),
    }
}

/// The quote of `item` among `quotes` that starts at `position`, or why
/// the read tool refuses it, with where the item's quotes do start.
fn starting(quotes: &[Quote], item: &ItemId, position: u32) -> Result<Quote, String> {
    if let Some(quote) = quotes.iter().find(|quote| quote.position == position) {
        return Ok(quote.clone());
    }
    let mut starts: Vec<u32> = quotes.iter().map(|quote| quote.position).collect();
    starts.sort_unstable();
    starts.dedup();
    let starts: Vec<String> = starts.iter().map(u32::to_string).collect();
    let only = match starts.split_last() {
        None => String::new(),
        Some((last, [])) => format!(", only at {last}"),
        Some((last, rest)) => format!(", only at {} and {last}", rest.join(", ")),
    };
    Err(format!(
        "No quote of item {} starts at position {position}{only}.",
        clean_name(&item.0)
    ))
}

/// Why the read tool refuses more of an agent than the user quoted, then
/// what the caller can read of it instead.
fn quoted_only(why: &str, items: &[&ItemId]) -> String {
    let items: Vec<_> = items.iter().map(|item| clean_name(&item.0)).collect();
    format!(
        "{why} {QUOTED_ITEMS} {}. {ATTACH_FOR_MORE}",
        items.join(", ")
    )
}

/// A name as the model may copy it from the context entry, with the
/// marker's `[Agent: ` and `]` around it, or a quote entry's double quotes.
fn unmarked(name: &str) -> &str {
    let name = name.trim();
    let name = name
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
        .unwrap_or(name);
    let name = name.strip_prefix("Agent:").unwrap_or(name).trim();
    name.strip_prefix('"')
        .and_then(|inner| inner.strip_suffix('"'))
        .unwrap_or(name)
        .trim()
}
