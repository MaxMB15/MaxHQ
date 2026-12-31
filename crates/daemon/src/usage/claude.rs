// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Usage for Claude logins, per decision P-4.
//!
//! Each config folder is an account. A check asks `claude auth status` who
//! is logged in, then takes the usage Claude Code cached in the login's
//! state file when that's under an hour old, and runs the usage probe when
//! it isn't. Checks run every 5 minutes and whenever a client sends
//! `RefreshUsage`, which always runs the probe, so a limit you just refilled
//! shows at once.
//!
//! The probe also lists the CLI's models, so a new one shows before any
//! agent starts. The first check runs it for that, and so does the first
//! after another version of the CLI is installed.

mod cache;
pub(crate) mod cli;
mod windows;

use std::time::Duration;

use maxhq_protocol::ids::DeviceId;
use maxhq_protocol::model::{Account, LoginKind, Tool, Usage, UsageFailure, Vendor};
use maxhq_protocol::state::{Change, Entity};
use maxhq_protocol::time::Timestamp;
use tokio::sync::broadcast::error::RecvError;
use tokio::time::MissedTickBehavior;

use crate::hub::{Command, Hub};
use crate::model_lists::ModelList;
use crate::observe::claude::config::{self, ConfigDir};
use crate::observe::once_found;
use cli::{Auth, Cli, Identity, Probed};

pub use cli::is_probe;

/// How often each login is checked.
const EVERY: Duration = Duration::from_secs(5 * 60);

/// The label an account gets until you name it.
const LABEL: &str = "Claude";

/// Keeps this vendor's account entities current until the process exits.
/// It waits while this device has no Claude config folder yet.
pub async fn run(hub: Hub) {
    let configs = once_found(config::config_dirs).await;
    let mut commands = hub.commands();
    let device = hub.device().id;
    let mut logins: Vec<Login> = configs
        .into_iter()
        .map(|config| Login::new(device, config))
        .collect();
    // The accounts show up before their first check ends.
    hub.apply(logins.iter().map(Login::change));

    let mut listening = true;
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        let wanted = tokio::select! {
            _ = tick.tick() => Some(None),
            command = commands.recv(), if listening => match command {
                Ok(Command::RefreshUsage(account)) => {
                    for login in &mut logins {
                        login.asked |= account.is_none_or(|id| id == login.account.id);
                    }
                    Some(account)
                }
                Ok(Command::CliChanged(Tool::Claude)) => {
                    for login in &mut logins {
                        login.listed = false;
                    }
                    Some(None)
                }
                // Claude banks no resets to list.
                Ok(Command::UsageOpened | Command::CliChanged(_)) => None,
                // Requests went missing, and checking every login covers them.
                Err(RecvError::Lagged(_)) => Some(None),
                Err(RecvError::Closed) => {
                    listening = false;
                    None
                }
            },
        };
        let Some(wanted) = wanted else {
            continue;
        };
        // Looked up each time, so a `claude` installed later is found.
        let claude = Cli::find();
        for login in &mut logins {
            if wanted.is_none_or(|id| id == login.account.id) {
                let models = login.check(claude.as_ref(), Timestamp::now()).await;
                if let Some(models) = models {
                    hub.set_models(login.account.id, models);
                }
                hub.apply([login.change()]);
            }
        }
    }
}

/// One config folder's login and the account it shows as.
struct Login {
    /// The config folder.
    config: ConfigDir,
    /// The account as the hub has it.
    account: Account,
    /// Whether the CLI installed now was asked for its models.
    listed: bool,
    /// Whether you asked for the next check, so it doesn't take the reading
    /// Claude Code cached.
    asked: bool,
}

impl Login {
    /// The login in `config` on `device`, not checked yet.
    fn new(device: DeviceId, config: ConfigDir) -> Self {
        let account = Account {
            id: config.account(device),
            device,
            vendor: Vendor::Claude,
            label: LABEL.to_owned(),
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
        Self {
            config,
            account,
            listed: false,
            asked: false,
        }
    }

    /// The change that puts this account in the hub.
    fn change(&self) -> Change {
        Change::Upsert {
            value: Entity::Account(self.account.clone()),
        }
    }

    /// Checks who's logged in and reads the usage, running `claude` when
    /// there's one to run. `now` is when the check started. Gives the
    /// models the CLI listed, when it was asked.
    async fn check(&mut self, claude: Option<&Cli>, now: Timestamp) -> Option<ModelList> {
        let Probed { usage, models } = self.read(claude, now).await;
        let failed_at = Timestamp::now();
        if let Err(reason) = &usage {
            tracing::debug!(%reason, config = %self.config.path.display(), "a Claude usage check failed");
        }
        record(&mut self.account, usage, failed_at);
        models
    }

    /// The usage of this login: the cached reading when it's fresh, and the
    /// probe's otherwise. The probe runs for the models too, until it
    /// answered once, and for a check you asked for, which falls back on
    /// the cached reading only when the probe can't answer.
    async fn read(&mut self, claude: Option<&Cli>, now: Timestamp) -> Probed {
        let asked = std::mem::take(&mut self.asked);
        if let Some(claude) = claude {
            match claude.auth_status(&self.config).await {
                Ok(Auth::LoggedIn(identity)) => self.identify(identity),
                Ok(Auth::LoggedOut) => {
                    self.identify(Identity::default());
                    return Probed::failed("logged out".to_owned());
                }
                // Who's logged in stays as last read, and the usage can
                // still be read.
                Err(reason) => tracing::debug!(%reason, "couldn't read a Claude login"),
            }
        }
        let state = tokio::fs::read(&self.config.state_file).await.ok();
        let cached = state.and_then(|state| cache::cached(&state, now));
        let claude = match (claude, cached.is_some()) {
            (Some(claude), false) => claude,
            (Some(claude), true) if asked || !self.listed => claude,
            _ => {
                return Probed {
                    usage: cached.ok_or_else(|| "claude not found".to_owned()),
                    models: None,
                }
            }
        };
        let mut probed = claude.probe(&self.config).await;
        // Decision P-4: a failed check tries again at once.
        if let (Err(reason), None) = (&probed.usage, &cached) {
            tracing::debug!(%reason, "the Claude usage probe failed, so it runs again");
            let again = claude.probe(&self.config).await;
            probed = Probed {
                usage: again.usage,
                models: again.models.or(probed.models),
            };
        }
        // A CLI that answers but lists no models isn't asked again.
        self.listed |= probed.usage.is_ok() || probed.models.is_some();
        if let Some(cached) = cached {
            probed.usage = probed.usage.or(Ok(cached));
        }
        probed
    }

    /// Takes in who's logged in now. A different email is a different
    /// login, and the last one's numbers don't describe it.
    fn identify(&mut self, identity: Identity) {
        let account = &mut self.account;
        if account.email.is_some() && identity.email.is_some() && account.email != identity.email {
            account.usage = None;
            account.usage_failure = None;
        }
        account.email = identity.email;
        account.organization = identity.organization;
        account.plan = identity.plan;
        account.by_use = identity.by_use;
    }
}

/// Folds a check's result into `account`. A reading replaces the one held
/// unless it's older. A failure at `now` keeps the last good reading beside
/// it, and shows only while it's newer than that reading.
fn record(account: &mut Account, result: Result<Usage, String>, now: Timestamp) {
    match result {
        Ok(usage) => {
            let newer = account
                .usage
                .as_ref()
                .is_none_or(|held| usage.checked_at >= held.checked_at);
            if newer {
                account.usage = Some(usage);
            }
            if let Some(held) = &account.usage {
                let checked_at = held.checked_at;
                account.usage_failure = account
                    .usage_failure
                    .take()
                    .filter(|failure| failure.at > checked_at);
            }
        }
        Err(reason) => {
            account.usage_failure = Some(UsageFailure { at: now, reason });
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::fs;
    use std::path::Path;

    use maxhq_protocol::ids::BootId;
    use maxhq_protocol::model::{Device, UsagePeriod, UsageSource, UsageWindow};

    use super::*;
    use crate::observe::claude::tests::{fixture, scratch, Scratch};
    use cli::tests::{fake_claude, ANSWERS, FAILS};

    fn device() -> DeviceId {
        DeviceId::derive("test")
    }

    /// A config folder whose state file holds the fixture's cached reading,
    /// fetched `age` ago.
    fn folder(age: Duration) -> (Scratch, Login) {
        let dir = scratch();
        let path = dir.join("claude");
        fs::create_dir_all(&path).unwrap();
        let fetched = Timestamp::now().0 - age.as_millis() as u64;
        let state = fs::read_to_string(fixture("config/.claude.json"))
            .unwrap()
            .replace("1792889000000", &fetched.to_string());
        fs::write(path.join(".claude.json"), state).unwrap();
        (dir, Login::new(device(), ConfigDir::custom(path)))
    }

    fn reading(checked_at: u64) -> Usage {
        Usage {
            checked_at: Timestamp(checked_at),
            source: UsageSource::ClaudeProbe,
            windows: vec![UsageWindow {
                scope: None,
                name: None,
                window_minutes: 300,
                used_percent: 10.0,
                resets_at: None,
                period: UsagePeriod::Rolling,
                spend: None,
            }],
            reset_credits: None,
            reset_credit_expiry: None,
        }
    }

    const FRESH: Duration = Duration::from_secs(10 * 60);
    const STALE: Duration = Duration::from_secs(2 * 60 * 60);

    #[tokio::test]
    async fn a_fresh_cache_comes_first() {
        let (dir, mut login) = folder(FRESH);
        // The probe would fail, so a good reading has to be the cache.
        let claude = fake_claude(&dir.join("bin"), "cli/auth-status.json", FAILS);
        login.check(Some(&claude), Timestamp::now()).await;
        let account = &login.account;
        let usage = account.usage.as_ref().expect("a reading");
        assert_eq!(usage.source, UsageSource::ClaudeCache);
        assert_eq!(usage.windows.len(), 3);
        assert_eq!(account.usage_failure, None);
        assert_eq!(account.email.as_deref(), Some("max@example.com"));
        assert_eq!(account.organization.as_deref(), Some("Example Org"));
        assert_eq!(account.plan.as_deref(), Some("max"));
        assert_eq!(account.label, "Claude");
        assert_eq!(account.vendor, Vendor::Claude);
        assert_eq!(account.config_dir, dir.join("claude").to_string_lossy());
    }

    #[tokio::test]
    async fn the_models_are_listed_once_for_each_cli() {
        let (dir, mut login) = folder(FRESH);
        let claude = fake_claude(&dir.join("bin"), "cli/auth-status.json", ANSWERS);
        let listed = login.check(Some(&claude), Timestamp::now()).await;
        let listed = listed.expect("the first check lists them");
        assert_eq!(listed.version.as_deref(), Some("2.1.358"));
        assert_eq!(listed.models[0].label, "Opus 5.6");

        // The cached usage is fresh, so nothing else needs the probe.
        let again = login.check(Some(&claude), Timestamp::now()).await;
        assert_eq!(again, None);

        // Another version is installed.
        login.listed = false;
        let again = login.check(Some(&claude), Timestamp::now()).await;
        assert!(again.is_some());

        // One that can't be asked costs the usage nothing, and is asked
        // again at the next check.
        login.listed = false;
        let fails = fake_claude(&dir.join("fails"), "cli/auth-status.json", FAILS);
        assert_eq!(login.check(Some(&fails), Timestamp::now()).await, None);
        assert_eq!(login.account.usage_failure, None);
        assert!(!login.listed);
    }

    #[tokio::test]
    async fn a_stale_cache_runs_the_probe() {
        let (dir, mut login) = folder(STALE);
        let claude = fake_claude(&dir.join("bin"), "cli/auth-status.json", ANSWERS);
        let before = Timestamp::now();
        login.check(Some(&claude), Timestamp::now()).await;
        let usage = login.account.usage.as_ref().expect("a reading");
        assert_eq!(usage.source, UsageSource::ClaudeProbe);
        assert!(usage.checked_at >= before);
        assert_eq!(login.account.usage_failure, None);
    }

    #[tokio::test]
    async fn a_check_you_asked_for_runs_the_probe() {
        let (dir, mut login) = folder(FRESH);
        let answers = fake_claude(&dir.join("bin"), "cli/auth-status.json", ANSWERS);
        login.asked = true;
        login.check(Some(&answers), Timestamp::now()).await;
        let probed = login.account.usage.clone().expect("a reading");
        assert_eq!(probed.source, UsageSource::ClaudeProbe);

        // Only that check, so the next takes the cache, whose older reading
        // changes nothing.
        let fails = fake_claude(&dir.join("fails"), "cli/auth-status.json", FAILS);
        login.check(Some(&fails), Timestamp::now()).await;
        assert_eq!(login.account.usage, Some(probed));
        assert_eq!(login.account.usage_failure, None);
    }

    #[tokio::test]
    async fn a_check_you_asked_for_falls_back_on_the_cache() {
        let (dir, mut login) = folder(FRESH);
        let fails = fake_claude(&dir.join("fails"), "cli/auth-status.json", FAILS);
        for claude in [Some(&fails), None] {
            login.asked = true;
            login.check(claude, Timestamp::now()).await;
            let usage = login.account.usage.take().expect("a reading");
            assert_eq!(usage.source, UsageSource::ClaudeCache);
        }
    }

    #[tokio::test]
    async fn a_failed_probe_keeps_the_last_good_reading() {
        let (dir, mut login) = folder(STALE);
        let good = reading(Timestamp::now().0 - 60_000);
        login.account.usage = Some(good.clone());
        let fails = fake_claude(&dir.join("fails"), "cli/auth-status.json", FAILS);
        login.check(Some(&fails), Timestamp::now()).await;
        assert_eq!(login.account.usage, Some(good.clone()));
        let failure = login.account.usage_failure.clone().expect("a failure");
        assert_eq!(
            failure.reason,
            "claude exited without answering the usage request"
        );
        assert!(failure.at > good.checked_at);

        let answers = fake_claude(&dir.join("answers"), "cli/auth-status.json", ANSWERS);
        login.check(Some(&answers), Timestamp::now()).await;
        let usage = login.account.usage.as_ref().unwrap();
        assert_eq!(usage.source, UsageSource::ClaudeProbe);
        assert!(usage.checked_at >= failure.at);
        assert_eq!(login.account.usage_failure, None);
    }

    #[tokio::test]
    async fn a_logged_out_login_keeps_its_last_reading() {
        let (dir, mut login) = folder(FRESH);
        let claude = fake_claude(&dir.join("bin"), "cli/auth-status.json", FAILS);
        login.check(Some(&claude), Timestamp::now()).await;
        let good = login.account.usage.clone().expect("a reading");

        let logged_out = fake_claude(&dir.join("out"), "cli/auth-logged-out.json", ANSWERS);
        login.check(Some(&logged_out), Timestamp::now()).await;
        assert_eq!(login.account.usage, Some(good));
        assert_eq!(login.account.email, None);
        assert_eq!(login.account.plan, None);
        assert_eq!(
            login.account.usage_failure.map(|failure| failure.reason),
            Some("logged out".to_owned())
        );
    }

    #[tokio::test]
    async fn without_claude_only_the_cache_is_read() {
        let (_dir, mut fresh) = folder(FRESH);
        fresh.check(None, Timestamp::now()).await;
        assert_eq!(
            fresh.account.usage.map(|usage| usage.source),
            Some(UsageSource::ClaudeCache)
        );

        let (_dir, mut stale) = folder(STALE);
        stale.check(None, Timestamp::now()).await;
        assert_eq!(stale.account.usage, None);
        assert_eq!(
            stale.account.usage_failure.map(|failure| failure.reason),
            Some("claude not found".to_owned())
        );
    }

    #[test]
    fn a_newer_reading_always_wins() {
        let mut account = Login::new(device(), ConfigDir::custom("/srv/claude".into())).account;
        record(&mut account, Ok(reading(2_000)), Timestamp(2_100));
        record(&mut account, Ok(reading(1_000)), Timestamp(2_200));
        assert_eq!(
            account.usage,
            Some(reading(2_000)),
            "an older one is ignored"
        );

        record(&mut account, Err("offline".into()), Timestamp(3_000));
        assert_eq!(account.usage, Some(reading(2_000)));
        assert_eq!(account.usage_failure.as_ref().unwrap().at, Timestamp(3_000));

        // A cached reading fetched before the failure leaves it showing.
        record(&mut account, Ok(reading(2_500)), Timestamp(3_100));
        assert_eq!(account.usage, Some(reading(2_500)));
        assert!(account.usage_failure.is_some());

        record(&mut account, Ok(reading(3_000)), Timestamp(3_200));
        assert_eq!(account.usage, Some(reading(3_000)));
        assert_eq!(account.usage_failure, None);
    }

    #[test]
    fn another_login_drops_the_last_ones_reading() {
        let mut login = Login::new(device(), ConfigDir::custom("/srv/claude".into()));
        let max = Identity {
            email: Some("max@example.com".into()),
            organization: None,
            plan: Some("max".into()),
            by_use: Some(false),
        };
        login.identify(max.clone());
        login.account.usage = Some(reading(1_000));
        login.identify(max);
        assert!(login.account.usage.is_some(), "the same login keeps it");
        login.identify(Identity {
            email: Some("sam@example.com".into()),
            organization: None,
            plan: Some("pro".into()),
            by_use: None,
        });
        assert_eq!(login.account.usage, None);
        assert_eq!(login.account.plan.as_deref(), Some("pro"));
    }

    /// Hides who a login is, so the output can be shared.
    fn masked(value: &Option<String>) -> &'static str {
        if value.is_some() {
            "<set>"
        } else {
            "<none>"
        }
    }

    /// Checks this device's real Claude logins once, the cached reading
    /// first, and prints the accounts the hub ends up with. Emails and
    /// organizations are masked.
    #[tokio::test]
    #[ignore = "reads this device's real Claude config folders and may run claude"]
    async fn real_logins() {
        let hub = Hub::new(
            Device {
                id: device(),
                name: "this device".into(),
                os: std::env::consts::OS.into(),
                boot_id: BootId("test".into()),
                maxd_version: env!("CARGO_PKG_VERSION").into(),
                winding_down_until: None,
                restart: None,
                workspace_host: None,
                build: None,
                target: None,
                wsl: None,
                mac_service: None,
                low_disks: Vec::new(),
                limits: None,
            },
            HashMap::new(),
        );
        let claude = Cli::find();
        println!("claude: {:?}", claude.as_ref().map(|_| "found"));
        for config in config::config_dirs() {
            let mut login = Login::new(device(), config);
            login.check(claude.as_ref(), Timestamp::now()).await;
            hub.apply([login.change()]);
        }
        for entity in hub.snapshot().entities {
            let Entity::Account(account) = entity else {
                continue;
            };
            println!(
                "account {} label={} email={} organization={} plan={:?}",
                Path::new(&account.config_dir).display(),
                account.label,
                masked(&account.email),
                masked(&account.organization),
                account.plan,
            );
            println!("  usage: {:?}", account.usage);
            println!("  failure: {:?}", account.usage_failure);
        }
    }

    /// Runs the usage probe once against this device's default login and
    /// prints the reading.
    #[tokio::test]
    #[ignore = "runs this device's real claude"]
    async fn real_probe() {
        let claude = Cli::find().expect("claude on this device");
        let home = maxhq_os::home::home_dir().expect("a home folder");
        let config = ConfigDir::default_in(&home);
        let started = std::time::Instant::now();
        let probed = claude.probe(&config).await;
        println!("probe took {:?}: {probed:?}", started.elapsed());
        assert!(probed.usage.is_ok() && probed.models.is_some());
    }
}
