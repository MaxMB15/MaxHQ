// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Answering a run that waits on your review. The answer goes to the
//! device that published the gate: it watches with your sign-in on the
//! gate's forge, so it holds what approves as you, and only it knows the
//! gate. A device whose `maxd` can't answer, or that has lost the sign-in
//! since, gets nothing, and the refusal says why. On GitLab the sign-in is
//! the one to the gate's host, and one that only reads can't answer.

use maxhq_protocol::forge::Forge;
use maxhq_protocol::ids::{IdempotencyKey, RunGateId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::CredentialKind;
use maxhq_protocol::run_gates::{GateAnswer, RunGate};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::ClientMessage;

use crate::devices::Connector;
use crate::fleet::{check_can, Needs};
use crate::pulls::signs_in;
use crate::request::CommandError;
use crate::App;

/// Whether a credential `kind` answers `gate` as you: your sign-in on its
/// forge, and on GitLab at its host.
fn answers_as_you(kind: &CredentialKind, gate: &RunGate) -> bool {
    match kind {
        CredentialKind::GitlabUser { host, .. } if gate.forge == Forge::Gitlab => {
            host.eq_ignore_ascii_case(&gate.host) && signs_in(kind, gate.forge)
        }
        kind => signs_in(kind, gate.forge),
    }
}

/// What to do when the device that watches can't answer `gate` as you.
fn sign_in_first(gate: &RunGate) -> String {
    match gate.forge {
        Forge::Github => "Sign in to GitHub in Settings on the device that watches to approve or reject here.".to_owned(),
        Forge::Gitlab => format!(
            "Sign in to {} in Settings on the device that watches, without Read only, to approve or reject here.",
            gate.host
        ),
    }
}

impl<C: Connector> App<C> {
    /// Approves or rejects gate `gate` as you, with `comment`, on the
    /// device that published it.
    pub async fn answer_run_gate(
        &self,
        gate: RunGateId,
        answer: GateAnswer,
        comment: String,
    ) -> Result<ActionOutcome, CommandError> {
        let device = self.view.read(|merge| {
            let Some(Entity::RunGate(found)) = merge.store().get(&EntityKey::RunGate(gate)) else {
                return Err(CommandError::NotFound {
                    what: "This run's review".to_owned(),
                });
            };
            check_can(merge, found.device, Needs::RunGateAnswers)?;
            let signed_in = merge.store().entities().any(|entity| {
                matches!(entity, Entity::Credential(credential)
                    if credential.device == found.device && answers_as_you(&credential.kind, found))
            });
            if !signed_in {
                return Err(CommandError::Failed {
                    message: sign_in_first(found),
                });
            }
            Ok(found.device)
        })?;
        let action = ClientMessage::AnswerRunGate {
            key: IdempotencyKey::generate(),
            gate,
            answer,
            comment,
        };
        self.devices.act_on(device, action).await
    }
}

#[cfg(test)]
mod tests {
    use maxhq_client::LinkEvent;
    use maxhq_protocol::forge::Forge;
    use maxhq_protocol::ids::{CredentialId, DeviceId};
    use maxhq_protocol::message::Capabilities;
    use maxhq_protocol::model::{Credential, CredentialKind};
    use maxhq_protocol::run_gates::{GateKind, GateRun, RunGate};
    use maxhq_protocol::state::Change;
    use maxhq_protocol::time::Timestamp;

    use super::*;
    use crate::devices::tests::{connect_doing, two_devices, Call, Fake, Harness};
    use crate::tests::{block_on, FakeShell};

    /// The gate devbox ("nl") publishes for run 42.
    fn gate() -> RunGate {
        let device = DeviceId::derive("nl");
        RunGate {
            id: RunGate::id_for(device, "github.com", "octo/app", 42, 1, "macos-signing"),
            device,
            forge: Forge::Github,
            host: "github.com".into(),
            repo: "octo/app".into(),
            kind: GateKind::EnvironmentReview,
            environment: "macos-signing".into(),
            run: GateRun {
                id: 42,
                attempt: 1,
                number: 58,
                workflow: "Release".into(),
                path: None,
                title: "chore(release): v0.1.12".into(),
                sha: "4f1c2a9e".into(),
                ref_name: Some("v0.1.12".into()),
                event: "push".into(),
                actor: Some("octo".into()),
                url: "https://github.com/octo/app/actions/runs/42".into(),
            },
            jobs: vec!["sign-macos".into()],
            job_count: 1,
            since: Timestamp(1),
            you_may_review: true,
            reviewers: vec!["octo".into()],
            url: "https://github.com/octo/app/actions/runs/42".into(),
            held_back: None,
        }
    }

    /// The app over this machine and devbox, where devbox's `maxd` does
    /// `does`, holds your sign-in when `signed_in` says, and published the
    /// gate.
    fn app(does: Capabilities, signed_in: bool) -> (App<Fake>, Fake, maxhq_client::LinkSpec) {
        let (h, local, nl) = two_devices();
        connect_doing(&h, &local, "mac", Capabilities::default());
        connect_doing(&h, &nl, "nl", does);
        let mut changes = vec![Change::Upsert {
            value: Entity::RunGate(gate()),
        }];
        if signed_in {
            changes.push(Change::Upsert {
                value: Entity::Credential(Credential {
                    id: CredentialId::derive("nl"),
                    device: DeviceId::derive("nl"),
                    kind: CredentialKind::GithubUser {
                        login: "octo".into(),
                    },
                    stored_at: Timestamp(1),
                    problem: None,
                }),
            });
        }
        h.report(nl.id, LinkEvent::Changed(changes));
        let Harness {
            devices,
            view,
            fake,
            ..
        } = h;
        drop(fake.calls());
        (App::new(view, devices, FakeShell::default()), fake, nl)
    }

    fn answers() -> Capabilities {
        Capabilities {
            run_gates: true,
            run_gate_answers: true,
            ..Capabilities::default()
        }
    }

    fn answer(app: &App<Fake>, gate: RunGateId) -> Result<ActionOutcome, CommandError> {
        block_on(app.answer_run_gate(gate, GateAnswer::Approve, "Ship it".into()))
    }

    #[test]
    fn an_answer_goes_to_the_device_that_published_the_gate() {
        let (app, fake, nl) = app(answers(), true);
        let id = gate().id;
        let _ = answer(&app, id);
        let sent: Vec<_> = fake
            .calls()
            .into_iter()
            .filter_map(|(link, call)| match call {
                Call::Send(message) => Some((link, message)),
                _ => None,
            })
            .collect();
        let [(
            link,
            ClientMessage::AnswerRunGate {
                gate,
                answer,
                comment,
                ..
            },
        )] = sent.as_slice()
        else {
            panic!("one answer: {sent:?}");
        };
        assert_eq!(*link, nl.id);
        assert_eq!(*gate, id);
        assert_eq!(*answer, GateAnswer::Approve);
        assert_eq!(comment, "Ship it");
    }

    /// Whether anything went to a device.
    fn sent_any(fake: &Fake) -> bool {
        fake.calls()
            .iter()
            .any(|(_, call)| matches!(call, Call::Send(_)))
    }

    #[test]
    fn a_gate_the_view_doesnt_hold_is_refused() {
        let (app, fake, _) = app(answers(), true);
        let other = RunGate::id_for(DeviceId::derive("nl"), "github.com", "octo/app", 7, 1, "qa");
        assert!(matches!(
            answer(&app, other),
            Err(CommandError::NotFound { .. })
        ));
        assert!(!sent_any(&fake));
    }

    #[test]
    fn an_older_maxd_gets_no_answer() {
        let older = Capabilities {
            run_gates: true,
            ..Capabilities::default()
        };
        let (app, fake, _) = app(older, true);
        let Err(CommandError::Failed { message }) = answer(&app, gate().id) else {
            panic!("an older maxd can't answer");
        };
        assert!(message.contains("too old"), "{message}");
        assert!(!sent_any(&fake));
    }

    #[test]
    fn a_gitlab_gate_needs_a_sign_in_to_its_host_that_may_answer() {
        let gitlab = |host: &str, read_only: bool| CredentialKind::GitlabUser {
            host: host.into(),
            url: format!("https://{host}"),
            login: "octo".into(),
            method: maxhq_protocol::gitlab::ForgeSignInMethod::Token,
            read_only,
            client_id: None,
            custom_ca: false,
            version: None,
            expires_at: None,
        };
        let mut found = gate();
        found.forge = Forge::Gitlab;
        found.host = "gitlab.com".into();
        assert!(answers_as_you(&gitlab("gitlab.com", false), &found));
        assert!(
            !answers_as_you(&gitlab("gitlab.com", true), &found),
            "it only reads"
        );
        assert!(
            !answers_as_you(&gitlab("gitlab.example.test", false), &found),
            "another host"
        );
        assert!(!answers_as_you(
            &CredentialKind::GithubUser {
                login: "octo".into()
            },
            &found
        ));
        assert!(sign_in_first(&found).contains("Sign in to gitlab.com"));
    }

    #[test]
    fn a_device_that_lost_the_sign_in_gets_no_answer() {
        let (app, fake, _) = app(answers(), false);
        let Err(CommandError::Failed { message }) = answer(&app, gate().id) else {
            panic!("no sign-in, no answer");
        };
        assert!(message.contains("Sign in to GitHub"), "{message}");
        assert!(!sent_any(&fake));
    }
}
