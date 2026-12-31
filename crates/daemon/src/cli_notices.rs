// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The notices about agent CLIs' updates, which come out almost daily: one
//! when an update brings models an account didn't have, whoever installed
//! it, and one when an update that ran by itself failed. Any other is
//! nobody's news. Each is a row in the log and a push, once for each CLI
//! and version on this device, however many logins it has.

use std::collections::HashMap;

use maxhq_core::cli_versions;
use maxhq_core::notify::{cli_update_notice, cli_update_target};
use maxhq_protocol::clis::CliUpdateNotice;
use maxhq_protocol::ids::{AccountId, DeviceId};
use maxhq_protocol::model::{Account, LoginKind, Tool, Vendor};
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::state::{Change, Entity};
use maxhq_protocol::time::Timestamp;
use tokio::sync::broadcast::error::RecvError;
use tracing::{info, warn};

use crate::db::Db;
use crate::hub::{Hub, Start};
use crate::notices::{self, Raised};

/// Tells you that `tool` couldn't update to `version` by itself.
pub fn failed(hub: &Hub, db: &Db, tool: Tool, version: &str, reason: &str) {
    let update = CliUpdateNotice {
        tool,
        version: version.to_owned(),
        new_models: Vec::new(),
        failed: Some(reason.to_owned()),
    };
    raise(hub, db, update);
}

/// Logs and pushes a notice, unless the log has it.
fn raise(hub: &Hub, db: &Db, update: CliUpdateNotice) {
    let device = hub.device();
    let notification = cli_update_notice(device, &update);
    info!(tool = ?update.tool, version = %update.version, said = %notification.body, "a CLI's update");
    let raised = Raised::cli_update(
        &notification.title,
        &notification.body,
        update.clone(),
        Timestamp::now(),
    );
    let kept = {
        let conn = db.lock();
        notices::has_cli_update(&conn, &update).and_then(|known| {
            if !known {
                notices::record(&conn, &raised)?;
            }
            Ok(!known)
        })
    };
    match kept {
        Ok(true) => crate::push::announce(
            &notification,
            cli_update_target(device.id),
            PushKind::Update,
        ),
        Ok(false) => {}
        Err(err) => warn!(%err, "couldn't keep a CLI update's notice in the log"),
    }
}

/// What an account's CLI last listed: its version, and what it calls each
/// model. The same ID can name a newer model on a newer CLI, so the names
/// tell them apart.
struct Listed {
    version: Option<String>,
    names: Vec<String>,
}

/// The accounts' lists as they were, to tell what an update brought.
struct Models {
    me: DeviceId,
    listed: HashMap<AccountId, Listed>,
}

impl Models {
    /// Nothing seen yet, for the device `me`.
    fn new(me: DeviceId) -> Self {
        Self {
            me,
            listed: HashMap::new(),
        }
    }

    /// Takes in an account as it is now, and says what its CLI's update
    /// brought, if it did. The first list of an account brings nothing, and
    /// neither does one that changed under the same CLI. An account that
    /// stands for one on another device is that device's news.
    fn take(&mut self, account: &Account) -> Option<CliUpdateNotice> {
        let tool = match account.vendor {
            Vendor::Claude => Tool::Claude,
            Vendor::Codex => Tool::Codex,
            Vendor::Cursor | Vendor::Acp => return None,
        };
        let mine = account.device == self.me
            && account.origin.is_none()
            && account.login != LoginKind::ModelServer;
        if !mine || account.models.is_empty() {
            return None;
        }
        let now = Listed {
            version: account.models_version.clone(),
            names: (account.models.iter())
                .map(|model| model.label.clone())
                .collect(),
        };
        let version = now.version.clone();
        let names = now.names.clone();
        let before = self.listed.insert(account.id, now)?;
        let version = version?;
        let newer = (before.version).is_none_or(|old| cli_versions::is_newer(&version, &old));
        let new_models: Vec<String> = names
            .into_iter()
            .filter(|name| !before.names.contains(name))
            .collect();
        (newer && !new_models.is_empty()).then_some(CliUpdateNotice {
            tool,
            version,
            new_models,
            failed: None,
        })
    }
}

/// Tells you of the models each CLI's update brings, until the hub stops.
pub async fn watch(hub: Hub, db: Db) {
    let mut models = Models::new(hub.device().id);
    loop {
        let subscription = hub.subscribe(None);
        let entities = match subscription.start {
            Start::Snapshot(snapshot) => snapshot.entities,
            Start::Deltas(_) => Vec::new(),
        };
        let mut brought: Vec<CliUpdateNotice> = accounts(&entities)
            .filter_map(|account| models.take(account))
            .collect();
        drop(entities);
        let mut deltas = subscription.deltas;
        loop {
            for update in brought.drain(..) {
                raise(&hub, &db, update);
            }
            match deltas.recv().await {
                Ok(delta) => brought.extend(delta.changes.iter().filter_map(|change| {
                    let Change::Upsert {
                        value: Entity::Account(account),
                    } = change
                    else {
                        return None;
                    };
                    models.take(account)
                })),
                // Missed deltas: start again from the whole state.
                Err(RecvError::Lagged(_)) => break,
                Err(RecvError::Closed) => return,
            }
        }
    }
}

/// The accounts among `entities`.
fn accounts(entities: &[Entity]) -> impl Iterator<Item = &Account> {
    entities.iter().filter_map(|entity| match entity {
        Entity::Account(account) => Some(account),
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::message::{ActionOutcome, CLI_UPDATES_SINCE};
    use maxhq_protocol::notices::{NoticeCall, NoticeKind, NoticePage};

    use super::*;
    use crate::model_lists::tests::listed;

    /// An account of `vendor` here with what its CLI at `version` listed.
    fn account(name: &str, vendor: Vendor, version: Option<&str>, models: &[&str]) -> Account {
        Account {
            id: AccountId::derive(name),
            device: DeviceId::derive("test"),
            vendor,
            label: name.into(),
            config_dir: format!("/home/dev/{name}"),
            email: None,
            organization: None,
            plan: None,
            models: listed(version, models).models,
            usage: None,
            usage_failure: None,
            acp: None,
            login: LoginKind::ConfigDir,
            origin: None,
            model_server: None,
            reset_notice: None,
            models_version: version.map(str::to_owned),
            by_use: None,
        }
    }

    #[test]
    fn only_an_update_that_brings_a_model_is_news() {
        let mut models = Models::new(DeviceId::derive("test"));
        let claude = |version, names: &[&str]| account("max", Vendor::Claude, version, names);
        let old = Some("2.1.352");
        let new = Some("2.1.358");
        assert_eq!(models.take(&claude(old, &["Opus 5.5"])), None, "the first");
        // The same CLI lists another, as when a plan changes.
        let both = ["Opus 5.5", "Haiku 5.5"];
        assert_eq!(models.take(&claude(old, &both)), None);
        // An update without a new model.
        assert_eq!(models.take(&claude(Some("2.1.353"), &["Opus 5.5"])), None);
        let brought = models.take(&claude(new, &["Opus 5.6", "Sonnet 5.6", "Opus 5.5"]));
        assert_eq!(
            brought,
            Some(CliUpdateNotice {
                tool: Tool::Claude,
                version: "2.1.358".into(),
                new_models: vec!["Opus 5.6".into(), "Sonnet 5.6".into()],
                failed: None,
            })
        );
        // Going back to an older one takes some away and brings none.
        assert_eq!(models.take(&claude(old, &["Opus 5.5", "Opus 5"])), None);

        // A usage check that names no models changes nothing.
        assert_eq!(models.take(&claude(None, &[])), None);
        // One stored before versions were kept counts as older.
        let codex = |version, names: &[&str]| account("pro", Vendor::Codex, version, names);
        assert_eq!(models.take(&codex(None, &["GPT-6.1 Sol"])), None);
        let brought = models.take(&codex(Some("0.180.0"), &["GPT-6.2", "GPT-6.1 Sol"]));
        assert_eq!(brought.unwrap().new_models, ["GPT-6.2"]);
    }

    #[test]
    fn another_devices_login_and_a_local_model_are_no_news_here() {
        let mut models = Models::new(DeviceId::derive("test"));
        let elsewhere = |mut account: Account| {
            account.origin = Some(AccountId::derive("origin"));
            account
        };
        let local = |mut account: Account| {
            account.login = LoginKind::ModelServer;
            account
        };
        for change in [&elsewhere as &dyn Fn(Account) -> Account, &local] {
            let before = change(account("a", Vendor::Claude, Some("1.0.0"), &["One"]));
            let after = change(account("a", Vendor::Claude, Some("2.0.0"), &["Two"]));
            assert_eq!(models.take(&before), None);
            assert_eq!(models.take(&after), None);
        }
    }

    async fn log(hub: &Hub, db: &Db) -> NoticePage {
        let me = hub.device().id;
        let call = NoticeCall::List { limit: 20 };
        match notices::answer(db.clone(), me, me, call, CLI_UPDATES_SINCE).await {
            ActionOutcome::Notices { page } => page,
            other => panic!("no notices: {other:?}"),
        }
    }

    #[tokio::test]
    async fn each_update_is_logged_once_however_many_logins_or_places_it_has() {
        let hub = crate::secrets::testing::hub();
        let db = Db::open_in_memory().unwrap();
        let update = CliUpdateNotice {
            tool: Tool::Claude,
            version: "2.1.358".into(),
            new_models: vec!["Opus 5.6".into()],
            failed: None,
        };
        raise(&hub, &db, update.clone());
        raise(&hub, &db, update.clone());
        failed(
            &hub,
            &db,
            Tool::Codex,
            "0.180.0",
            "The download was cut off.",
        );
        failed(&hub, &db, Tool::Codex, "0.180.0", "Update timed out.");
        let page = log(&hub, &db).await;
        assert_eq!(page.total, 2);
        let [codex, claude] = &page.notices[..] else {
            panic!("two notices: {page:?}");
        };
        assert_eq!(claude.kind, NoticeKind::CliUpdate);
        assert_eq!(claude.cli_update, Some(update));
        assert_eq!(
            claude.summary.as_deref(),
            Some("Updated to 2.1.358, with Opus 5.6.")
        );
        assert!(claude.title.starts_with("Claude on "), "{}", claude.title);
        assert_eq!(
            codex.summary.as_deref(),
            Some("Couldn't update to 0.180.0: The download was cut off.")
        );
        // The same version that failed and then went through is news again.
        let went = CliUpdateNotice {
            tool: Tool::Codex,
            version: "0.180.0".into(),
            new_models: vec!["GPT-6.2".into()],
            failed: None,
        };
        raise(&hub, &db, went);
        assert_eq!(log(&hub, &db).await.total, 3);
    }

    #[tokio::test]
    async fn the_watch_hears_of_a_new_list() {
        let hub = crate::secrets::testing::hub();
        let db = Db::open_in_memory().unwrap();
        let task = tokio::spawn(watch(hub.clone(), db.clone()));
        // It listens before anything is listed.
        tokio::task::yield_now().await;
        let mut account = account("max", Vendor::Claude, None, &[]);
        account.device = hub.device().id;
        hub.set_models(account.id, listed(Some("2.1.352"), &["Opus 5.5"]));
        hub.apply([Change::Upsert {
            value: Entity::Account(account.clone()),
        }]);
        hub.set_models(account.id, listed(Some("2.1.358"), &["Opus 5.6"]));
        // An agent still on the old CLI answers last.
        hub.set_models(account.id, listed(Some("2.1.352"), &["Opus 5.5"]));
        for _ in 0..200 {
            if log(&hub, &db).await.total == 1 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let page = log(&hub, &db).await;
        assert_eq!(page.total, 1);
        let update = page.notices[0].cli_update.as_ref().unwrap();
        assert_eq!(update.new_models, ["Opus 5.6"]);
        task.abort();
    }
}
