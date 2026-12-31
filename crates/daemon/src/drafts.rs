// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Has a model write a draft of a commit message or a pull request's text.
//! The app cuts the change down and says what to write, and this makes one
//! short run of the account it names: the account's own CLI on its smallest
//! model, or a request to its model server. The run has no tools and starts
//! in an empty folder, so what a diff says can't make it do anything, and
//! it leaves no session behind.

use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_core::mask::mask_text;
use maxhq_protocol::drafts::{DraftAsk, MAX_DRAFT_SYSTEM, MAX_DRAFT_TEXT};
use maxhq_protocol::ids::AccountId;
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Account, LoginKind, Vendor};
use maxhq_protocol::state::{Entity, EntityKey};
use tokio::sync::Semaphore;

use crate::hub::Hub;
use crate::local_models;
use crate::observe::claude::config::{config_dirs, ConfigDir};
use crate::usage::claude::cli::Cli;
use crate::usage::codex;

/// How long a CLI has to write one.
const WITHIN: Duration = Duration::from_secs(90);

/// How many drafts are written at once. More wait their turn.
static AT_ONCE: Semaphore = Semaphore::const_new(2);

/// The CLIs a draft can run, so tests can put stand-ins in their place.
struct Clis {
    claude: Option<Cli>,
    configs: Vec<ConfigDir>,
    codex: Option<PathBuf>,
}

/// Writes what `ask` says with `account`.
pub async fn write(hub: Hub, account: AccountId, ask: DraftAsk) -> ActionOutcome {
    let found = || Clis {
        claude: Cli::find().map(|cli| cli.within(WITHIN)),
        configs: config_dirs(),
        codex: codex::account::find_codex(),
    };
    write_with(&hub, account, &ask, found).await
}

async fn write_with(
    hub: &Hub,
    account: AccountId,
    ask: &DraftAsk,
    clis: impl FnOnce() -> Clis,
) -> ActionOutcome {
    if ask.system.len() > MAX_DRAFT_SYSTEM || ask.text.len() > MAX_DRAFT_TEXT {
        return refused("That's too much to write a draft from.");
    }
    let Some(Entity::Account(account)) = hub.get(&EntityKey::Account(account)) else {
        return refused("maxd doesn't know that account.");
    };
    if account.device != hub.device().id {
        return refused("That account is on another device, whose own maxd writes its drafts.");
    }
    let Ok(_turn) = AT_ONCE.acquire().await else {
        return refused("maxd is stopping.");
    };
    // A secret can stand anywhere in it: in a diff, in what the agent said,
    // in a commit's title. The account may be one the agent never used.
    let ask = DraftAsk {
        text: mask_text(&ask.text).into_owned(),
        ..ask.clone()
    };
    match run(&account, &ask, clis).await {
        Ok(text) => ActionOutcome::Drafted { text },
        Err(reason) => {
            tracing::debug!(account = %account.id, %reason, "a draft failed");
            refused(&reason)
        }
    }
}

async fn run(
    account: &Account,
    ask: &DraftAsk,
    clis: impl FnOnce() -> Clis,
) -> Result<String, String> {
    match (account.login, account.vendor) {
        (LoginKind::ModelServer, _) => local_models::write(account.id, ask).await,
        (LoginKind::ConfigDir, Vendor::Claude) => {
            let Clis {
                claude, configs, ..
            } = clis();
            let config = configs
                .iter()
                .find(|config| config.account(account.device) == account.id)
                .ok_or("This account's folder is gone.")?;
            claude
                .ok_or("Couldn't find claude on this device.")?
                .write(config, ask)
                .await
        }
        (LoginKind::ConfigDir, Vendor::Codex) => {
            let program = clis().codex.ok_or("Couldn't find codex on this device.")?;
            codex::draft::write(&program, Path::new(&account.config_dir), ask, WITHIN).await
        }
        _ => Err("This account can't write drafts.".to_owned()),
    }
}

fn refused(reason: &str) -> ActionOutcome {
    ActionOutcome::Refused {
        reason: reason.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::state::Change;

    use super::*;
    use crate::observe::claude::tests::{scratch, Scratch};
    use crate::usage::claude::cli::tests::{fake_claude, DRAFTS};

    fn ask() -> DraftAsk {
        DraftAsk {
            system: "Write a commit message.".into(),
            text: "The change:\nthe menu open\n".into(),
            model: None,
        }
    }

    /// The Claude login in `dir`, known to `hub` as `over` changes it.
    fn login(hub: &Hub, dir: &Scratch, over: impl FnOnce(&mut Account)) -> AccountId {
        let config = ConfigDir::custom(dir.join("claude"));
        let mut account = Account {
            id: config.account(hub.device().id),
            device: hub.device().id,
            vendor: Vendor::Claude,
            label: "Claude".into(),
            config_dir: config.path.to_string_lossy().into_owned(),
            email: None,
            organization: None,
            plan: None,
            models: Vec::new(),
            usage: None,
            usage_failure: None,
            acp: None,
            login: LoginKind::ConfigDir,
            origin: None,
            model_server: None,
            reset_notice: None,
            models_version: None,
            by_use: None,
        };
        over(&mut account);
        let id = account.id;
        hub.apply([Change::Upsert {
            value: Entity::Account(account),
        }]);
        id
    }

    async fn written(hub: &Hub, dir: &Scratch, account: AccountId, ask: &DraftAsk) -> String {
        let clis = || Clis {
            claude: Some(fake_claude(
                &dir.join("bin"),
                "cli/auth-status.json",
                DRAFTS,
            )),
            configs: vec![ConfigDir::custom(dir.join("claude"))],
            codex: None,
        };
        match write_with(hub, account, ask, clis).await {
            ActionOutcome::Drafted { text } => text,
            ActionOutcome::Refused { reason } => format!("refused: {reason}"),
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn a_claude_login_writes_with_its_own_cli() {
        let (hub, dir) = (crate::secrets::testing::hub(), scratch());
        let account = login(&hub, &dir, |_| {});
        let text = written(&hub, &dir, account, &ask()).await;
        assert_eq!(text, "Keep the menu open");
    }

    #[tokio::test]
    async fn a_secret_goes_to_no_model_wherever_it_stands() {
        let (hub, dir) = (crate::secrets::testing::hub(), scratch());
        let account = login(&hub, &dir, |_| {});
        // The stand-in repeats the last line it reads.
        for (line, kept) in [
            (
                "I set DB_PASSWORD=hunter2hunter2 in the config",
                "Keep I set DB_PASSWORD=[hidden] in the config",
            ),
            (
                "The branch is called fix/npm_0123456789abcdefghijABCDEFGHIJ012345.",
                "Keep The branch is called fix/[hidden].",
            ),
        ] {
            let ask = DraftAsk {
                text: format!("The change:\n{line}\n"),
                ..ask()
            };
            assert_eq!(written(&hub, &dir, account, &ask).await, kept);
        }
    }

    #[tokio::test]
    async fn an_account_that_cant_write_one_says_so_and_runs_nothing() {
        let (hub, dir) = (crate::secrets::testing::hub(), scratch());
        let unknown = AccountId::derive("gone");
        let text = written(&hub, &dir, unknown, &ask()).await;
        assert_eq!(text, "refused: maxd doesn't know that account.");
        let cursor = login(&hub, &dir, |account| account.vendor = Vendor::Cursor);
        let text = written(&hub, &dir, cursor, &ask()).await;
        assert_eq!(text, "refused: This account can't write drafts.");
        let token = login(&hub, &dir, |account| account.login = LoginKind::SetupToken);
        let text = written(&hub, &dir, token, &ask()).await;
        assert_eq!(text, "refused: This account can't write drafts.");
        let long = DraftAsk {
            text: "x".repeat(MAX_DRAFT_TEXT + 1),
            ..ask()
        };
        let account = login(&hub, &dir, |_| {});
        let text = written(&hub, &dir, account, &long).await;
        assert_eq!(text, "refused: That's too much to write a draft from.");
    }
}
