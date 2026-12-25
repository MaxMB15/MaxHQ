// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Pills outside a message: in an answer to an agent, and in what a
//! dispatcher sends the agents it starts and messages. An answer's text
//! gets the markers and block a message gets. The dispatcher sees its
//! request's markers, and a marker it copies into a message hands that
//! agent the pill, with the file that goes with it.

use std::collections::HashMap;

use maxhq_protocol::attention::AttentionAnswer;
use maxhq_protocol::context::{InlineRef, REF_MARK};
use maxhq_protocol::ids::{AgentId, AttachmentId, ProjectId};
use maxhq_protocol::message::UserInput;
use maxhq_protocol::timeline::AttachmentRef;
use serde::{Deserialize, Serialize};

use crate::context;

/// The text `to` gets for a typed answer with pills: a marker for each
/// U+FFFC and the block, as [`context::encode`] writes for a message.
/// Without refs it's the text as typed. When the refs don't fit the text,
/// or name a file, which an answer can't carry, each pill goes as the
/// words it shows.
pub fn encode(text: &str, refs: &[InlineRef], to: AgentId) -> String {
    if refs.is_empty() {
        return text.to_owned();
    }
    if context::check(text, refs, &[]).is_ok() {
        return context::encode(text, refs, &[], to).text;
    }
    let shown = context::plain(text, refs, |_| None);
    let git: Vec<InlineRef> = refs
        .iter()
        .filter(|one| !one.is_placed())
        .cloned()
        .collect();
    context::encode(&shown, &git, &[], to).text
}

/// An answer as `to` gets it, with [`encode`] for what you typed. In
/// answers to questions, each value takes the placed refs for its U+FFFCs
/// in turn, and the pull requests and issues it names. A picked option
/// has no text.
pub fn answer(answer: AttentionAnswer, refs: &[InlineRef], to: AgentId) -> AttentionAnswer {
    if refs.is_empty() {
        return answer;
    }
    match answer {
        AttentionAnswer::Text { text } => AttentionAnswer::Text {
            text: encode(&text, refs, to),
        },
        AttentionAnswer::Questions { mut answers } => {
            let mut placed = refs.iter().filter(|one| one.is_placed());
            for value in answers.iter_mut().flat_map(|one| one.values.iter_mut()) {
                let marks = value.matches(REF_MARK).count();
                let mut own: Vec<InlineRef> = placed.by_ref().take(marks).cloned().collect();
                own.extend(
                    refs.iter()
                        .filter(|one| context::named_at(value, one).is_some())
                        .cloned(),
                );
                *value = encode(value, &own, to);
            }
            AttentionAnswer::Questions { answers }
        }
        other @ (AttentionAnswer::Option { .. }
        | AttentionAnswer::Dismiss
        | AttentionAnswer::Action { .. }) => other,
    }
}

/// The most pills a [`Carried`] keeps, so a long conversation's record
/// stays small. The oldest go first.
const MAX_CARRIED: usize = 200;

/// The pills in the requests a dispatcher got, so the messages it writes
/// carry the ones it copies.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Carried {
    /// Each placed pill with the marker the dispatcher saw, newest first. A
    /// numbered one is there under its short marker too, which its entry in
    /// the block opens with.
    placed: Vec<(String, InlineRef)>,
    /// The pull requests and issues, newest first.
    git: Vec<InlineRef>,
}

impl Carried {
    /// Keeps a request's pills, whose files are `files`. A pill with the
    /// marker an older one has takes its place, as does a newer look at the
    /// same pull request.
    pub fn keep(&mut self, refs: &[InlineRef], files: &[AttachmentRef]) {
        let mut placed: Vec<(String, InlineRef)> = Vec::new();
        let marked = context::markers(refs, files)
            .into_iter()
            .zip(refs.iter().filter(|one| one.is_placed()));
        for (marker, one) in marked {
            for marker in [context::short_marker(&marker), Some(marker)]
                .into_iter()
                .flatten()
            {
                if !marker.is_empty() && !placed.iter().any(|(seen, _)| *seen == marker) {
                    placed.push((marker, one.clone()));
                }
            }
        }
        self.placed
            .retain(|(old, _)| !placed.iter().any(|(new, _)| new == old));
        placed.append(&mut self.placed);
        placed.truncate(MAX_CARRIED);
        self.placed = placed;

        let mut git: Vec<InlineRef> = refs
            .iter()
            .filter(|one| !one.is_placed())
            .cloned()
            .collect();
        self.git
            .retain(|old| !git.iter().any(|new| item_key(new) == item_key(old)));
        git.append(&mut self.git);
        git.truncate(MAX_CARRIED);
        self.git = git;
    }

    /// The message for `text`, which the dispatcher wrote: each marker it
    /// copied from a request is that pill again, with its file, and each
    /// pull request or issue it names comes along. A note of `project`, the
    /// one the agent it goes to works in, goes without its copy, since that
    /// agent reads the note itself. A U+FFFC the dispatcher wrote goes, so
    /// the marks stay one for one with the refs.
    pub fn input(&self, text: &str, project: Option<ProjectId>) -> UserInput {
        let typed = text.replace(REF_MARK, "");
        let mut rest = typed.as_str();
        let mut out = String::with_capacity(typed.len());
        let mut refs = Vec::new();
        // The marker that comes first, and the newest on a tie.
        while let Some((at, marker, one)) = self
            .placed
            .iter()
            .filter_map(|(marker, one)| rest.find(marker.as_str()).map(|at| (at, marker, one)))
            .min_by_key(|(at, _, _)| *at)
        {
            out.push_str(&rest[..at]);
            out.push(REF_MARK);
            refs.push(match one {
                InlineRef::Note {
                    project: of,
                    note,
                    title,
                    ..
                } if project == Some(*of) => InlineRef::Note {
                    project: *of,
                    note: *note,
                    title: title.clone(),
                    copy: None,
                },
                one => one.clone(),
            });
            rest = &rest[at + marker.len()..];
        }
        out.push_str(rest);
        let mut git: Vec<(usize, &InlineRef)> = self
            .git
            .iter()
            .filter_map(|one| context::named_at(&out, one).map(|at| (at, one)))
            .collect();
        git.sort_by_key(|(at, _)| *at);
        refs.extend(git.into_iter().map(|(_, one)| one.clone()));
        let mut attachments: Vec<AttachmentId> = Vec::new();
        for id in refs.iter().filter_map(InlineRef::file) {
            if !attachments.contains(&id) {
                attachments.push(id);
            }
        }
        UserInput {
            text: out,
            attachments,
            refs,
        }
    }
}

/// Has a message name `copies` of its files instead, each by the ID of the
/// file it's a copy of.
pub fn name_copies(input: &mut UserInput, copies: &HashMap<AttachmentId, AttachmentId>) {
    for id in input
        .attachments
        .iter_mut()
        .chain(input.refs.iter_mut().filter_map(InlineRef::file_mut))
    {
        if let Some(copy) = copies.get(id) {
            *id = *copy;
        }
    }
}

/// The repo, in lowercase, and number a pull request or an issue has.
fn item_key(one: &InlineRef) -> Option<(String, u32)> {
    match one {
        InlineRef::GitItem { repo, number, .. } => Some((repo.to_ascii_lowercase(), *number)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::context::{GitItemKind, GitItemState, QuoteSource};
    use maxhq_protocol::ids::{DeviceId, NoteId, ProjectId};
    use maxhq_protocol::model::Vendor;
    use maxhq_protocol::time::Timestamp;
    use maxhq_protocol::timeline::{AttachmentKind, ItemId, QuestionAnswer};

    use super::*;

    fn to() -> AgentId {
        AgentId::derive("answered")
    }

    fn agent(title: &str) -> InlineRef {
        InlineRef::Agent {
            agent: AgentId::derive(title),
            title: title.to_owned(),
            vendor: Vendor::Claude,
            device: DeviceId::derive("mac"),
            excerpt: None,
            level: Default::default(),
        }
    }

    fn quote(text: &str) -> InlineRef {
        InlineRef::Quote {
            agent: AgentId::derive("quoted"),
            agent_title: "api refactor".to_owned(),
            item: ItemId("claude:msg_01".to_owned()),
            text: text.to_owned(),
            position: 0,
            source: QuoteSource::Reply,
            from: None,
        }
    }

    fn note(title: &str) -> InlineRef {
        InlineRef::Note {
            project: ProjectId::derive("project"),
            note: NoteId::derive(title),
            title: title.to_owned(),
            copy: None,
        }
    }

    fn pr(number: u32, title: &str) -> InlineRef {
        InlineRef::GitItem {
            repo: "owner/repo".to_owned(),
            number,
            kind: GitItemKind::PullRequest,
            title: title.to_owned(),
            state: GitItemState::Open,
            url: format!("https://github.com/owner/repo/pull/{number}"),
            head: None,
            base: None,
            body: String::new(),
            checked_at: Timestamp(1_793_368_931_000),
        }
    }

    #[test]
    fn a_typed_answer_gets_the_markers_and_block_a_message_gets() {
        let refs = vec![agent("cache fix"), pr(12, "Fix cache")];
        let text = "Do what \u{FFFC} did in #12";
        let sent = encode(text, &refs, to());
        assert_eq!(sent, context::encode(text, &refs, &[], to()).text);
        assert!(sent.starts_with("Do what [Agent: cache fix] did in #12\n\n<maxhq_context>\n"));
        assert!(sent.contains("[PR #12] owner/repo, open"));
        assert!(sent.ends_with("</maxhq_context>"));
    }

    #[test]
    fn an_answer_without_pills_goes_as_typed() {
        let text = "Use <maxhq_context> as is";
        assert_eq!(encode(text, &[], to()), text);
        let typed = AttentionAnswer::Text {
            text: text.to_owned(),
        };
        assert_eq!(answer(typed.clone(), &[], to()), typed);
    }

    #[test]
    fn pills_that_dont_fit_go_as_the_words_they_show() {
        let shown = encode("Like \u{FFFC} and \u{FFFC}", &[agent("cache fix")], to());
        assert_eq!(shown, "Like cache fix and ");
        let file = InlineRef::Attachment {
            id: maxhq_protocol::ids::AttachmentId::derive("/path/to/shot.png"),
        };
        assert_eq!(encode("See \u{FFFC}", &[file], to()), "See ");
    }

    #[test]
    fn each_typed_answer_to_a_question_takes_its_own_pills() {
        let refs = vec![
            agent("first"),
            quote("the cache never expires"),
            pr(7, "Seven"),
        ];
        let questions = AttentionAnswer::Questions {
            answers: vec![
                QuestionAnswer {
                    id: "how".to_owned(),
                    values: vec!["Fast".to_owned(), "Like \u{FFFC}".to_owned()],
                },
                QuestionAnswer {
                    id: "why".to_owned(),
                    values: vec!["Because \u{FFFC}, see #7".to_owned()],
                },
            ],
        };
        let AttentionAnswer::Questions { answers } = answer(questions, &refs, to()) else {
            panic!("still answers to questions");
        };
        assert_eq!(answers[0].values[0], "Fast");
        assert_eq!(
            answers[0].values[1],
            context::encode("Like \u{FFFC}", &refs[..1], &[], to()).text
        );
        let why = &answers[1].values[0];
        assert!(why.starts_with(
            "Because [Quote 1: \"the cache never expires\"], see #7\n\n<maxhq_context>"
        ));
        assert!(why.contains("[PR #7] owner/repo"));
        assert!(!why.contains("[Agent: first]"));
    }

    #[test]
    fn a_picked_option_stays_as_it_is() {
        let picked = AttentionAnswer::Option {
            id: "allow".to_owned(),
        };
        assert_eq!(answer(picked.clone(), &[agent("a")], to()), picked);
    }

    #[test]
    fn a_marker_the_dispatcher_copies_is_the_pill_again() {
        let mut carried = Carried::default();
        carried.keep(
            &[agent("cache fix"), note("Plan"), pr(12, "Fix cache")],
            &[],
        );
        let first = carried.input(
            "Read [Note 1: Plan], then finish [Agent: cache fix] and #12.",
            None,
        );
        assert_eq!(first.text, "Read \u{FFFC}, then finish \u{FFFC} and #12.");
        assert_eq!(
            first.refs,
            vec![note("Plan"), agent("cache fix"), pr(12, "Fix cache")]
        );
        assert!(first.attachments.is_empty());
        assert!(context::check(&first.text, &first.refs, &first.attachments).is_ok());
    }

    #[test]
    fn text_without_markers_starts_as_plain_text() {
        let mut carried = Carried::default();
        carried.keep(&[agent("cache fix"), pr(12, "Fix cache")], &[]);
        let first = carried.input("Tidy up \u{FFFC}the docs", None);
        assert_eq!(first.text, "Tidy up the docs");
        assert!(first.refs.is_empty());
    }

    #[test]
    fn a_newer_request_takes_over_its_markers() {
        let older = agent("cache fix");
        let newer = InlineRef::Agent {
            agent: AgentId::derive("another"),
            title: "cache fix".to_owned(),
            vendor: Vendor::Codex,
            device: DeviceId::derive("mac"),
            excerpt: None,
            level: Default::default(),
        };
        let mut carried = Carried::default();
        carried.keep(&[older, quote("old words"), pr(3, "Old title")], &[]);
        let latest = [newer.clone(), quote("new words"), pr(3, "New title")];
        carried.keep(&latest, &[]);
        let first = carried.input(
            "[Agent: cache fix] and [Quote 1: \"old words\"], #3 [Quote 1: \"new",
            None,
        );
        assert_eq!(first.text, "\u{FFFC} and \u{FFFC}, #3 [Quote 1: \"new");
        assert_eq!(
            first.refs,
            vec![newer, quote("old words"), pr(3, "New title")]
        );
        let mut again = carried.clone();
        again.keep(&latest, &[]);
        assert_eq!(again, carried);
    }

    fn file(name: &str, kind: AttachmentKind) -> AttachmentRef {
        AttachmentRef {
            id: AttachmentId::derive(name),
            name: name.to_owned(),
            kind,
            bytes: 9,
            mime: None,
            path: format!("/attachments/{name}"),
            thumbnail: None,
            fitted: None,
        }
    }

    #[test]
    fn a_file_goes_with_each_marker_the_dispatcher_copies() {
        let shot = file("shot.png", AttachmentKind::Image);
        let log = file("build.log", AttachmentKind::File);
        let copy = file("Plan.md", AttachmentKind::File);
        let InlineRef::Note {
            project,
            note,
            title,
            ..
        } = note("Plan")
        else {
            unreachable!();
        };
        let plan = InlineRef::Note {
            project,
            note,
            title,
            copy: Some(copy.id),
        };
        let mut carried = Carried::default();
        carried.keep(
            &[
                InlineRef::Attachment { id: shot.id },
                InlineRef::Attachment { id: log.id },
                plan.clone(),
            ],
            &[shot.clone(), log.clone(), copy.clone()],
        );

        // Only what the text names goes, once each, by either marker.
        let one = carried.input("Fix what [Image 1: shot.png] shows. See [Image 1].", None);
        assert_eq!(one.text, "Fix what \u{FFFC} shows. See \u{FFFC}.");
        assert_eq!(one.attachments, vec![shot.id]);
        let rest = carried.input("Read [File: build.log] and [Note 1: Plan]", None);
        assert_eq!(rest.attachments, vec![log.id, copy.id]);
        assert_eq!(rest.refs[1], plan);
        assert!(context::check(&rest.text, &rest.refs, &rest.attachments).is_ok());

        // An agent in the note's own project reads the note itself.
        let live = carried.input("Read [Note 1]", Some(project));
        assert!(live.attachments.is_empty());
        assert!(matches!(
            live.refs[..],
            [InlineRef::Note { copy: None, .. }]
        ));
    }

    #[test]
    fn a_message_names_the_copies_made_for_its_agent() {
        let shot = AttachmentId::derive("shot.png");
        let other = AttachmentId::derive("other.png");
        let copy = AttachmentId::derive("copy");
        let mut input = UserInput {
            text: "\u{FFFC} \u{FFFC}".to_owned(),
            attachments: vec![shot, other],
            refs: vec![
                InlineRef::Attachment { id: shot },
                InlineRef::Attachment { id: other },
            ],
        };
        name_copies(&mut input, &HashMap::from([(shot, copy)]));
        assert_eq!(input.attachments, vec![copy, other]);
        assert_eq!(input.refs[0], InlineRef::Attachment { id: copy });
        assert_eq!(input.refs[1], InlineRef::Attachment { id: other });
    }
}
