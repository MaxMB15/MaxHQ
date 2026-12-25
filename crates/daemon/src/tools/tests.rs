// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::fs;
use std::os::unix::fs::PermissionsExt;

use maxhq_protocol::clis::{CliUpdateMode, CliUpdates};
use maxhq_protocol::model::{DeviceSettingChange, Tool};

use super::*;
use crate::testing::TempDir;

/// A registry that knows one version of every package.
struct Fixed(&'static str);

impl Registry for Fixed {
    fn latest<'a>(&'a self, _package: &'a str) -> BoxFuture<'a, Option<String>> {
        let version = self.0.to_owned();
        async move { Some(version) }.boxed()
    }
}

/// A home with a fake native Claude at `~/.local/bin/claude`. Its update
/// moves it to 2.2.0, and its installer to the version it's given.
fn home() -> (TempDir, OsString) {
    home_with("echo 'Updating to 2.2.0'; echo 2.2.0 > \"$V\"")
}

/// [`home`] with a Claude whose update runs `update`, a shell script that
/// gets the file its version is in as `$V`.
fn home_with(update: &str) -> (TempDir, OsString) {
    let dir = TempDir::new();
    let bin = dir.path().join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    let version = dir.path().join("version");
    fs::write(&version, "2.1.0\n").unwrap();
    let claude = bin.join("claude");
    fs::write(
        &claude,
        format!(
            "#!/bin/sh\nV={v}\n\
             if [ \"$1\" = --version ]; then printf '%s (Claude Code)\\n' \"$(cat \"$V\")\"; exit 0; fi\n\
             if [ \"$1\" = install ]; then echo \"$2\" > \"$V\"; fi\n\
             if [ \"$1\" = update ]; then {update}\nfi\n",
            v = version.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).unwrap();
    let search = bin.into_os_string();
    (dir, search)
}

fn tools(search: OsString) -> Arc<Tools> {
    tools_at(None, Db::open_in_memory().unwrap(), search)
}

/// [`tools`] over `db`, for a device whose home is `home`, if it has one.
fn tools_at(home: Option<&Path>, db: Db, search: OsString) -> Arc<Tools> {
    let mut tools = Tools::new(
        crate::secrets::testing::hub(),
        db,
        None,
        Arc::new(Fixed("2.2.0")),
        Some(search),
    );
    // Never this machine's own installs.
    tools.home = home.map(|home| home.to_string_lossy().into_owned());
    tools.android = android::Sdk {
        target: "riscv64".to_owned(),
        licenses: None,
        javas: Vec::new(),
        ask_macos: false,
        timeout: Duration::from_secs(30),
    };
    Arc::new(tools)
}

fn published(tools: &Tools) -> DeviceTools {
    match tools
        .hub
        .get(&EntityKey::DeviceTools(tools.hub.device().id))
    {
        Some(Entity::DeviceTools(found)) => found,
        other => panic!("no tools entity: {other:?}"),
    }
}

/// Sets how Claude Code updates on the device.
fn set_mode(tools: &Tools, claude: CliUpdateMode) {
    let mut settings = crate::hub::default_settings(tools.hub.device());
    settings.change(DeviceSettingChange::CliUpdates {
        value: CliUpdates {
            claude,
            ..CliUpdates::default()
        },
    });
    // As the session manager does, the store comes first.
    tools.db.set_device_settings(&settings).unwrap();
    tools.hub.apply([Change::Upsert {
        value: Entity::DeviceSettings(settings),
    }]);
}

/// Claude Code on the device itself.
const CLAUDE_HERE: ToolTarget = ToolTarget {
    tool: Tool::Claude,
    place: ToolPlace::Host,
};

/// Claude Code's entry, as published.
fn claude(tools: &Tools) -> ToolInfo {
    let found = published(tools).tools;
    let claude = found
        .into_iter()
        .find(|info| info.tool() == Some(Tool::Claude));
    claude.expect("an entry for Claude Code")
}

/// Waits until Claude Code's entry passes `done`.
async fn claude_until(tools: &Tools, done: impl Fn(&ToolInfo) -> bool) {
    let kind = ToolKind::Agent { tool: Tool::Claude };
    until(tools, &kind, |info| info.is_some_and(&done)).await;
}

#[tokio::test]
async fn the_device_s_cli_is_found_and_stays_put_while_its_updates_are_off() {
    let (_dir, search) = home();
    let tools = tools(search);
    set_mode(&tools, CliUpdateMode::Off);
    tools.check_latest().await;
    tools.scan().await;

    let found = published(&tools);
    assert_eq!(found.tools.len(), 1, "{:?}", found.tools);
    let claude = &found.tools[0];
    assert_eq!(claude.tool(), Some(Tool::Claude));
    assert_eq!(claude.place, ToolPlace::Host);
    assert_eq!(claude.version.as_deref(), Some("2.1.0"));
    assert_eq!(claude.latest.as_deref(), Some("2.2.0"));
    assert_eq!(claude.owner, ToolOwner::User);
    assert_eq!(claude.method, "native");
    assert_eq!(claude.update, ToolUpdate::NeedsTick);

    let target = ToolTarget {
        tool: Tool::Claude,
        place: ToolPlace::Host,
    };
    let outcome = tools.update(vec![target]).await;
    assert!(
        matches!(outcome, ActionOutcome::Refused { .. }),
        "{outcome:?}"
    );
}

#[tokio::test]
async fn a_cli_updates_and_shows_its_new_version() {
    let (_dir, search) = home();
    let tools = tools(search);
    set_mode(&tools, CliUpdateMode::Ask);
    tools.check_latest().await;
    tools.scan().await;
    assert_eq!(published(&tools).tools[0].update, ToolUpdate::Allowed);

    let target = ToolTarget {
        tool: Tool::Claude,
        place: ToolPlace::Host,
    };
    assert_eq!(tools.update(vec![target]).await, ActionOutcome::Done);
    let deadline = tokio::time::Instant::now() + crate::testing::PROGRAM_WITHIN;
    loop {
        let claude = published(&tools).tools[0].clone();
        if claude.version.as_deref() == Some("2.2.0") {
            assert_eq!(claude.state, ToolState::Idle);
            break;
        }
        assert!(
            !matches!(claude.state, ToolState::Failed { .. }),
            "{claude:?}"
        );
        assert!(tokio::time::Instant::now() < deadline, "{claude:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn a_new_mode_lets_a_cli_update_without_a_scan() {
    let (_dir, search) = home();
    let tools = tools(search);
    set_mode(&tools, CliUpdateMode::Off);
    tools.follow();
    tools.scan().await;
    assert_eq!(published(&tools).tools[0].update, ToolUpdate::NeedsTick);

    set_mode(&tools, CliUpdateMode::Ask);
    let deadline = tokio::time::Instant::now() + crate::testing::PROGRAM_WITHIN;
    while published(&tools).tools[0].update != ToolUpdate::Allowed {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the mode wasn't followed"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn a_new_version_installs_by_itself_and_rolls_back_for_good() {
    /// Keeps the version to skip, as the session manager does.
    struct Skips(Arc<Tools>);
    impl Follower for Skips {
        fn installed(&self) {}
        fn skip(&self, tool: Tool, version: String) {
            let mut settings = crate::hub::default_settings(self.0.hub.device());
            settings.cli_updates.skip(tool, version);
            self.0.db.set_device_settings(&settings).unwrap();
        }
    }
    let (_dir, search) = home();
    let db = Db::open_in_memory().unwrap();
    let tools = tools_at(None, db.clone(), search.clone());
    assert!(tools
        .follower
        .set(Arc::new(Skips(Arc::clone(&tools))))
        .is_ok());
    tools.scan().await;
    assert_eq!(claude(&tools).checked_at, None, "nothing was looked up yet");
    tools.update_due().await;
    assert_eq!(claude(&tools).version.as_deref(), Some("2.1.0"));

    tools.check_latest().await;
    tools.update_due().await;
    let updated = claude(&tools);
    assert_eq!(updated.version.as_deref(), Some("2.2.0"));
    assert_eq!(updated.previous.as_deref(), Some("2.1.0"));
    assert_eq!(updated.state, ToolState::Idle);
    assert!(updated.checked_at.is_some());

    // The version before outlives a restart of maxd.
    let restarted = tools_at(None, db.clone(), search);
    restarted.scan().await;
    assert_eq!(claude(&restarted).previous.as_deref(), Some("2.1.0"));

    assert_eq!(tools.roll_back(CLAUDE_HERE).await, ActionOutcome::Done);
    claude_until(&tools, |info| {
        info.version.as_deref() == Some("2.1.0") && info.previous.is_none()
    })
    .await;
    tools.update_due().await;
    assert_eq!(claude(&tools).version.as_deref(), Some("2.1.0"));
    // Only that version is left out.
    let now = Timestamp::now();
    assert_eq!(tools.due(CLAUDE_HERE, now), None);
    lock(&tools.known)
        .latest
        .insert(Tool::Claude, "2.3.0".into());
    assert_eq!(tools.due(CLAUDE_HERE, now).as_deref(), Some("2.3.0"));
    let again = tools.roll_back(CLAUDE_HERE).await;
    assert!(matches!(again, ActionOutcome::Refused { .. }), "{again:?}");
}

#[tokio::test]
async fn nothing_installs_by_itself_unless_its_mode_says_so_and_it_can() {
    let (_dir, search) = home();
    let tools = tools(search);
    tools.check_latest().await;
    tools.scan().await;
    let now = Timestamp::now();
    for mode in [CliUpdateMode::Ask, CliUpdateMode::Off] {
        set_mode(&tools, mode);
        assert_eq!(tools.due(CLAUDE_HERE, now), None, "{mode:?}");
    }
    set_mode(&tools, CliUpdateMode::Automatic);
    assert!(tools.due(CLAUDE_HERE, now).is_some());

    // An update runs.
    tools.set_state(CLAUDE_HERE, ToolState::running("Updating".into()));
    assert_eq!(tools.due(CLAUDE_HERE, now), None);
    lock(&tools.known).states.clear();

    // One that needs root or that something else installed.
    let manual = ToolUpdate::Manual {
        command: "claude update".into(),
    };
    lock(&tools.known).tools[0].update = manual;
    assert_eq!(tools.due(CLAUDE_HERE, now), None);
}

/// How many notices of CLI updates the log has.
async fn notices(tools: &Tools) -> u32 {
    use maxhq_protocol::message::CLI_UPDATES_SINCE;
    use maxhq_protocol::notices::NoticeCall;

    let me = tools.hub.device().id;
    let call = NoticeCall::List { limit: 20 };
    match crate::notices::answer(tools.db.clone(), me, me, call, CLI_UPDATES_SINCE).await {
        ActionOutcome::Notices { page } => page.total,
        other => panic!("no notices: {other:?}"),
    }
}

#[tokio::test]
async fn an_automatic_update_that_fails_says_so_once_and_waits_a_day() {
    let (_dir, search) = home_with("echo 'no space left' >&2; exit 3");
    let tools = tools(search);
    tools.check_latest().await;
    tools.scan().await;
    tools.update_due().await;
    let reason = "Update command exited with code 3: no space left";
    let state = ToolState::Failed {
        reason: reason.into(),
    };
    assert_eq!(claude(&tools).state, state);
    assert_eq!(notices(&tools).await, 1);

    let hours = |hours: u64| Timestamp(Timestamp::now().0 + hours * 60 * 60 * 1000);
    assert_eq!(tools.due(CLAUDE_HERE, hours(23)), None);
    assert!(tools.due(CLAUDE_HERE, hours(25)).is_some());
    // The next version doesn't wait for it.
    lock(&tools.known)
        .latest
        .insert(Tool::Claude, "2.3.0".into());
    assert!(tools.due(CLAUDE_HERE, hours(0)).is_some());
}

#[tokio::test]
async fn an_updater_content_with_an_older_version_is_no_failure() {
    let (_dir, search) = home_with("echo 'Up to date'");
    let tools = tools(search);
    tools.check_latest().await;
    tools.scan().await;
    tools.update_due().await;
    assert_eq!(claude(&tools).state, ToolState::Idle);
    assert_eq!(notices(&tools).await, 0);
    assert_eq!(tools.due(CLAUDE_HERE, Timestamp::now()), None, "it waits");

    // Pressed by you, it says what became of it.
    assert_eq!(tools.update(vec![CLAUDE_HERE]).await, ActionOutcome::Done);
    claude_until(&tools, |info| {
        matches!(&info.state, ToolState::Failed { reason } if reason.contains("still at version 2.1.0"))
    })
    .await;
    assert_eq!(notices(&tools).await, 0);
}

#[tokio::test]
async fn check_now_installs_what_it_finds() {
    let (_dir, search) = home();
    let tools = tools(search);
    assert_eq!(tools.check_now().await, ActionOutcome::Done);
    assert_eq!(claude(&tools).latest.as_deref(), Some("2.2.0"));
    claude_until(&tools, |info| info.version.as_deref() == Some("2.2.0")).await;
}

#[tokio::test]
async fn another_version_asks_the_cli_for_its_models_and_tells_the_manager() {
    let (_dir, search) = home();
    let tools = tools(search);
    let mut commands = tools.hub.commands();
    tools.check_latest().await;
    tools.scan().await;
    assert!(commands.try_recv().is_err(), "the first look is no change");
    tools.update_due().await;
    assert_eq!(
        commands.try_recv().unwrap(),
        HubCommand::CliChanged(Tool::Claude)
    );
    tools.scan().await;
    assert!(commands.try_recv().is_err(), "nothing changed since");
}

#[tokio::test]
async fn the_other_copies_of_a_cli_are_listed_once_each() {
    let (_first, search) = home();
    let (second, other) = home();
    let links = second.path().join("links");
    fs::create_dir_all(&links).unwrap();
    let copy = Path::new(&other).join("claude");
    std::os::unix::fs::symlink(&copy, links.join("claude")).unwrap();
    let path = std::env::join_paths([&search, &other, &links.into_os_string()]).unwrap();
    let tools = tools(path);
    tools.scan().await;
    let found = claude(&tools);
    let first = Path::new(&search).join("claude");
    assert_eq!(found.path.as_deref(), first.to_str());
    assert_eq!(
        found.others,
        [ToolCopy {
            path: copy.to_string_lossy().into_owned(),
            version: Some("2.1.0".into()),
        }]
    );
}

#[tokio::test]
async fn a_codex_maxhq_unpacked_updates_through_its_installer() {
    let dir = TempDir::new();
    // With links resolved, as a home folder's path is.
    let home = fs::canonicalize(dir.path()).unwrap();
    let layout = install::Layout::host(&home.to_string_lossy());
    let kind = ToolKind::Agent { tool: Tool::Codex };
    let release = PathBuf::from(layout.dir(&kind)).join("0.179.0");
    fs::create_dir_all(&release).unwrap();
    let binary = release.join("codex");
    fs::write(&binary, "#!/bin/sh\necho codex-cli 0.179.0\n").unwrap();
    fs::set_permissions(&binary, fs::Permissions::from_mode(0o755)).unwrap();
    let bin = PathBuf::from(layout.bin());
    fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink(&binary, bin.join("codex")).unwrap();

    let db = Db::open_in_memory().unwrap();
    let tools = tools_at(Some(&home), db, bin.into_os_string());
    let asked = Arc::new(Asked::default());
    tools.set_installer(asked.clone());
    tools.check_latest().await;
    tools.scan().await;
    let found = published(&tools).tools;
    let codex = found.iter().find(|info| info.kind == kind).unwrap();
    assert_eq!(codex.owner, ToolOwner::MaxHq);
    assert_eq!(codex.update, ToolUpdate::Auto);
    tools.update_due().await;
    assert_eq!(
        lock(&asked.calls).as_slice(),
        [(kind, ToolPlace::Host, Some("2.2.0".into()), true)]
    );
}

#[tokio::test]
async fn a_cli_in_a_workspace_that_isnt_ours_is_refused() {
    let (_dir, search) = home();
    let tools = tools(search);
    let target = ToolTarget {
        tool: Tool::Codex,
        place: ToolPlace::Workspace {
            workspace: maxhq_protocol::ids::WorkspaceId::derive("w"),
        },
    };
    let outcome = tools.update(vec![target]).await;
    assert!(
        matches!(&outcome, ActionOutcome::Refused { reason } if reason.contains("isn't one MaxHQ made")),
        "{outcome:?}"
    );
}

#[tokio::test]
async fn host_exec_never_runs_as_root() {
    let refused = HostExec.run(&["true"], ExecUser::Root, None).await;
    assert!(
        matches!(refused, Err(ExecError::Conflict(_))),
        "{refused:?}"
    );
    let sudo = HostExec.run(&["sudo", "true"], ExecUser::Agent, None).await;
    assert!(matches!(sudo, Err(ExecError::Conflict(_))), "{sudo:?}");
    let ran = HostExec
        .run(
            &["sh", "-c", "cat; echo out"],
            ExecUser::Agent,
            Some(b"in "),
        )
        .await
        .unwrap();
    assert!(ran.success());
    assert_eq!(ran.stdout, b"in out\n");
}

/// One call: the tool, the place, the version, and true for an install.
type Call = (ToolKind, ToolPlace, Option<String>, bool);

/// An installer that says what it was asked and fails when told to.
#[derive(Default)]
struct Asked {
    calls: Mutex<Vec<Call>>,
    fail: bool,
}

impl install::Installer for Asked {
    fn ensure<'a>(
        &'a self,
        def: &'a install::InstallDef,
        version: Option<&'a str>,
        place: &'a ToolPlace,
    ) -> BoxFuture<'a, Result<install::Installed, install::InstallError>> {
        lock(&self.calls).push((def.kind.clone(), *place, version.map(str::to_owned), true));
        let fail = self.fail;
        async move {
            if fail {
                return Err(install::InstallError::NoTarget("riscv64".into()));
            }
            Ok(install::Installed {
                version: "1.0.0".into(),
                path: "/nowhere/gh".into(),
                root: "/nowhere".into(),
            })
        }
        .boxed()
    }

    fn remove<'a>(
        &'a self,
        kind: &'a ToolKind,
        place: &'a ToolPlace,
    ) -> BoxFuture<'a, Result<(), install::InstallError>> {
        lock(&self.calls).push((kind.clone(), *place, None, false));
        async { Ok(()) }.boxed()
    }
}

/// Waits until the published entry for `kind` on the host passes `done`.
async fn until(tools: &Tools, kind: &ToolKind, done: impl Fn(Option<&ToolInfo>) -> bool) {
    let deadline = tokio::time::Instant::now() + crate::testing::PROGRAM_WITHIN;
    loop {
        let found = published(tools);
        if done(found.tools.iter().find(|info| info.kind == *kind)) {
            return;
        }
        assert!(tokio::time::Instant::now() < deadline, "{found:?}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn a_named_version_that_isnt_one_never_reaches_the_installer() {
    let (_dir, search) = home();
    let tools = tools(search);
    let asked = Arc::new(Asked::default());
    tools.set_installer(asked.clone());
    let gh = ToolKind::Helper {
        tool: maxhq_protocol::state::HelperTool::Gh,
    };
    for version in [
        "../../../../../Documents",
        "..",
        "1.0/../..",
        "https://example.invalid/tool.tgz",
        "github:someone/tool",
        "$(touch nope)",
        "1.0\"; touch nope; \"",
        "",
    ] {
        assert!(
            matches!(
                tools.install(gh.clone(), ToolPlace::Host, Some(version.into())),
                ActionOutcome::Refused { .. }
            ),
            "{version}"
        );
    }
    assert!(lock(&asked.calls).is_empty());
    for version in ["1.2.3", "v1.2.3", "0.116.0-beta.1"] {
        assert_eq!(
            tools.install(gh.clone(), ToolPlace::Host, Some(version.into())),
            ActionOutcome::Done,
            "{version}"
        );
        until(&tools, &gh, |info| info.is_none()).await;
    }
    assert_eq!(lock(&asked.calls).len(), 3);
}

#[tokio::test]
async fn an_install_shows_while_it_runs_and_goes_through_the_installer() {
    let (_dir, search) = home();
    let tools = tools(search);
    let asked = Arc::new(Asked::default());
    tools.set_installer(asked.clone());
    let gh = ToolKind::Helper {
        tool: maxhq_protocol::state::HelperTool::Gh,
    };
    assert_eq!(
        tools.install(gh.clone(), ToolPlace::Host, Some("2.0.0".into())),
        ActionOutcome::Done
    );
    until(&tools, &gh, |info| info.is_none()).await;
    assert_eq!(
        lock(&asked.calls).as_slice(),
        [(gh.clone(), ToolPlace::Host, Some("2.0.0".into()), true)]
    );
    assert_eq!(
        tools.remove(gh.clone(), ToolPlace::Host),
        ActionOutcome::Done
    );
    until(&tools, &gh, |info| info.is_none()).await;
    assert!(!lock(&asked.calls)[1].3);
}

#[tokio::test]
async fn a_failed_install_says_why_and_others_are_refused() {
    let (_dir, search) = home();
    let tools = tools(search);
    let unset = tools.install(
        ToolKind::Helper {
            tool: maxhq_protocol::state::HelperTool::Gh,
        },
        ToolPlace::Host,
        None,
    );
    assert!(matches!(unset, ActionOutcome::Refused { .. }), "{unset:?}");
    tools.set_installer(Arc::new(Asked {
        fail: true,
        ..Asked::default()
    }));
    let uv = ToolKind::Helper {
        tool: maxhq_protocol::state::HelperTool::Uv,
    };
    assert_eq!(
        tools.install(uv.clone(), ToolPlace::Host, None),
        ActionOutcome::Done
    );
    until(&tools, &uv, |info| {
        info.is_some_and(|info| {
            info.state
                == ToolState::Failed {
                    reason: "There's no build for riscv64.".into(),
                }
                && info.owner == ToolOwner::MaxHq
        })
    })
    .await;

    let android = ToolKind::Helper {
        tool: maxhq_protocol::state::HelperTool::AndroidSdk,
    };
    assert_eq!(
        tools.install(android, ToolPlace::Host, None),
        refused(
            "MaxHQ installs the Android SDK on a Mac, and on a Linux or Windows device with \
             an x86-64 CPU."
                .to_owned()
        )
    );
    let agent_device = ToolKind::Helper {
        tool: maxhq_protocol::state::HelperTool::AgentDevice,
    };
    assert_eq!(
        tools.install(agent_device, ToolPlace::Host, None),
        refused("MaxHQ can't install that yet.".to_owned())
    );
    let elsewhere = ToolPlace::Workspace {
        workspace: maxhq_protocol::ids::WorkspaceId::derive("ws-alpha"),
    };
    assert!(matches!(
        tools.install(uv, elsewhere, None),
        ActionOutcome::Refused { .. }
    ));
}

/// What `npm` does, as far as the updates here go. It takes the CLI in the
/// prefix away, downloads what its cache lacks and puts the new one in
/// place, or the old one back when it's asked to end. Beside it are its
/// `log`, its `cache`, the `prefix` whose CLI it says is there while it
/// downloads, and `dies`, which has it killed with the CLI gone.
const FAKE_NPM: &str = r#"#!/bin/sh
me=$(cd "$(dirname "$0")" && pwd)
while [ $# -gt 0 ]; do
  if [ "$1" = --prefix ]; then prefix=$2; shift; fi
  last=$1; shift
done
version=${last##*@}
if [ "$version" = latest ]; then version=2.2.0; fi
package=$prefix/lib/node_modules/@openai/codex
link=$prefix/bin/codex
back() { rm -rf "$package"; mv "$package.old" "$package"; ln -sf "$package/bin/codex" "$link"; exit 1; }
if [ -d "$package" ]; then mv "$package" "$package.old"; rm -f "$link"; trap back TERM; fi
if [ ! -e "$me/cache/$version" ]; then
  if [ -x "$(cat "$me/prefix")/bin/codex" ]; then there=there; else there=gone; fi
  echo "downloads $version while the CLI is $there" >> "$me/log"
  mkdir -p "$me/cache"; touch "$me/cache/$version"
fi
if [ -e "$me/dies" ] && [ "$prefix" = "$(cat "$me/prefix")" ]; then rm "$me/dies"; kill -9 $$; fi
mkdir -p "$package/bin" "$prefix/bin"
printf '#!/bin/sh\necho codex-cli %s\n' "$version" > "$package/bin/codex"
chmod +x "$package/bin/codex"
ln -sf "$package/bin/codex" "$link"
rm -rf "$package.old"
"#;

/// Codex on the device itself.
const CODEX_HERE: ToolTarget = ToolTarget {
    tool: Tool::Codex,
    place: ToolPlace::Host,
};

/// A Codex 2.1.0 that npm installed, and an npm that knows 2.2.0.
struct NpmCodex {
    dir: TempDir,
    tools: Arc<Tools>,
    db: Db,
}

impl NpmCodex {
    async fn new() -> Self {
        let dir = TempDir::new();
        // With links resolved, as npm's prefix is found through one.
        let root = fs::canonicalize(dir.path()).unwrap();
        let prefix = root.join("prefix");
        let npm = root.join("npm/npm");
        fs::create_dir_all(npm.parent().unwrap()).unwrap();
        fs::write(&npm, FAKE_NPM).unwrap();
        fs::set_permissions(&npm, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(root.join("npm/prefix"), prefix.to_str().unwrap()).unwrap();
        let first = std::process::Command::new(&npm)
            .args(["install", "--prefix", prefix.to_str().unwrap()])
            .arg("@openai/codex@2.1.0")
            .status()
            .unwrap();
        assert!(first.success());
        fs::write(root.join("npm/log"), "").unwrap();
        let db = Db::open_in_memory().unwrap();
        let this = Self {
            tools: tools_at(None, db.clone(), prefix.join("bin").into_os_string()),
            db,
            dir,
        };
        this.tools.check_latest().await;
        this.look().await;
        this
    }

    /// Scans, and has what it found run the npm here instead of the
    /// machine's own.
    async fn look(&self) {
        self.tools.scan().await;
        let mut known = lock(&self.tools.known);
        let codex = known.host.get_mut(&Tool::Codex).expect("Codex is found");
        let Action::Run(command) = &mut codex.action else {
            panic!("npm installed it: {:?}", codex.action);
        };
        command.program = self.npm("npm").to_string_lossy().into_owned();
    }

    fn npm(&self, file: &str) -> PathBuf {
        self.dir.path().join("npm").join(file)
    }

    /// The version the CLI in the prefix says, or none when it's gone.
    fn version(&self) -> Option<String> {
        let codex = self.dir.path().join("prefix/bin/codex");
        let said = std::process::Command::new(codex).output().ok()?.stdout;
        let said = String::from_utf8(said).unwrap();
        Some(said.trim().trim_start_matches("codex-cli ").to_owned())
    }

    /// Codex's entry, as published.
    fn info(&self) -> Option<ToolInfo> {
        let mut found = published(&self.tools).tools.into_iter();
        found.find(|info| info.tool() == Some(Tool::Codex))
    }

    /// Shows an agent on Codex that does `activity`.
    fn agent_does(&self, activity: maxhq_protocol::model::Activity) {
        let mut value = crate::server::tests::agent("codex", activity);
        if let Entity::Agent(agent) = &mut value {
            agent.vendor = Vendor::Codex;
        }
        self.tools.hub.apply([Change::Upsert { value }]);
    }
}

#[tokio::test]
async fn a_cli_from_npm_stays_until_the_new_one_is_downloaded() {
    let codex = NpmCodex::new().await;
    codex.tools.update_due().await;
    assert_eq!(codex.version().as_deref(), Some("2.2.0"));
    assert_eq!(
        fs::read_to_string(codex.npm("log")).unwrap(),
        "downloads 2.2.0 while the CLI is there\n"
    );
    let info = codex.info().unwrap();
    assert_eq!(info.version.as_deref(), Some("2.2.0"));
    assert_eq!(info.previous.as_deref(), Some("2.1.0"));
}

#[tokio::test]
async fn an_update_that_loses_the_cli_puts_the_one_before_back() {
    let codex = NpmCodex::new().await;
    fs::write(codex.npm("dies"), "").unwrap();
    codex.tools.update_due().await;
    assert_eq!(codex.version().as_deref(), Some("2.1.0"));
    let info = codex.info().unwrap();
    assert!(
        matches!(&info.state, ToolState::Failed { reason } if reason.contains("2.1.0 is back")),
        "{info:?}"
    );
    assert_eq!(notices(&codex.tools).await, 1);
    let now = Timestamp::now();
    assert_eq!(codex.tools.due(CODEX_HERE, now), None, "it waits a day");
}

#[tokio::test]
async fn a_cli_lost_as_maxd_stopped_is_back_after_its_next_start() {
    let codex = NpmCodex::new().await;
    // What an update keeps while it has the CLI away.
    let command = {
        let known = lock(&codex.tools.known);
        let Action::Run(command) = &known.host[&Tool::Codex].action else {
            panic!("npm installed it");
        };
        serde_json::json!({
            "program": command.program,
            "args": command.args,
            "env": command.env,
            "lock": command.lock,
            "own": false,
        })
    };
    let bin = codex.dir.path().join("prefix/bin");
    let path = bin.join("codex");
    let row = serde_json::json!({
        "target": CODEX_HERE,
        "swap": { "back_to": "2.1.0", "command": command, "path": path },
    });
    codex.db.put_cli_update("codex here", &row).unwrap();
    fs::remove_file(&path).unwrap();

    let restarted = tools_at(None, codex.db.clone(), bin.into_os_string());
    restarted.scan().await;
    assert!(published(&restarted).tools.is_empty());
    restarted.update_due().await;
    assert_eq!(codex.version().as_deref(), Some("2.1.0"));
    let found = published(&restarted).tools;
    assert_eq!(found[0].version.as_deref(), Some("2.1.0"), "{found:?}");
    assert_eq!(found[0].state, ToolState::Idle);

    // Once it's back, one you take away yourself stays away.
    fs::remove_file(&path).unwrap();
    restarted.update_due().await;
    assert_eq!(codex.version(), None);
}

#[tokio::test]
async fn an_update_that_takes_the_cli_away_waits_for_agents_to_end_their_turn() {
    use maxhq_protocol::model::Activity;

    let codex = NpmCodex::new().await;
    for activity in [
        Activity::Starting,
        Activity::Busy,
        Activity::BusyInSubagents,
    ] {
        codex.agent_does(activity.clone());
        codex.tools.update_due().await;
        assert_eq!(codex.version().as_deref(), Some("2.1.0"), "{activity:?}");
    }
    assert_eq!(notices(&codex.tools).await, 0);
    assert_eq!(codex.info().unwrap().state, ToolState::Idle);

    codex.agent_does(Activity::Idle);
    codex.tools.update_due().await;
    assert_eq!(codex.version().as_deref(), Some("2.2.0"));
}

/// [`home`] with a Claude whose 2.2.0 doesn't start, not even to install
/// another version, and the 2.1.0 its updater keeps beside it.
fn home_of_a_broken_release() -> (TempDir, OsString) {
    let (dir, search) = home();
    let claude = Path::new(&search).join("claude");
    let script = fs::read_to_string(&claude).unwrap();
    let versions = dir.path().join(".local/share/claude/versions");
    fs::create_dir_all(&versions).unwrap();
    fs::write(versions.join("2.1.0"), &script).unwrap();
    fs::set_permissions(versions.join("2.1.0"), fs::Permissions::from_mode(0o755)).unwrap();
    let broken = "\nif grep -q 2.2.0 \"$V\" && [ -e \"$V.broken\" ]; then exit 1; fi\n";
    let start = script.find("\nif").unwrap();
    fs::write(
        &claude,
        format!("{}{broken}{}", &script[..start], &script[start..]),
    )
    .unwrap();
    (dir, search)
}

#[tokio::test]
async fn a_version_that_cant_say_what_it_is_stays_away_once_you_rolled_back() {
    let (dir, search) = home_of_a_broken_release();
    let tools = tools(search);
    let skipped = Arc::new(Skipped::default());
    assert!(tools.follower.set(skipped.clone()).is_ok());
    tools.check_latest().await;
    tools.scan().await;
    tools.update_due().await;
    assert_eq!(claude(&tools).version.as_deref(), Some("2.2.0"));

    fs::write(dir.path().join("version.broken"), "").unwrap();
    tools.scan().await;
    assert_eq!(claude(&tools).version, None);
    // A newer one came out since, which may well work.
    lock(&tools.known)
        .latest
        .insert(Tool::Claude, "2.3.0".into());
    assert_eq!(tools.roll_back(CLAUDE_HERE).await, ActionOutcome::Done);
    claude_until(&tools, |info| info.version.as_deref() == Some("2.1.0")).await;
    assert_eq!(
        lock(&skipped.0).as_slice(),
        [(Tool::Claude, "2.2.0".to_owned())]
    );
}

#[tokio::test]
async fn an_update_whose_version_doesnt_start_goes_back_by_itself() {
    let (dir, search) = home_of_a_broken_release();
    fs::write(dir.path().join("version.broken"), "").unwrap();
    let tools = tools(search);
    tools.check_latest().await;
    tools.scan().await;
    tools.update_due().await;
    let info = claude(&tools);
    assert_eq!(info.version.as_deref(), Some("2.1.0"), "{info:?}");
    assert!(
        matches!(&info.state, ToolState::Failed { reason } if reason.contains("2.1.0 is back")),
        "{info:?}"
    );
    assert_eq!(tools.due(CLAUDE_HERE, Timestamp::now()), None);
}

/// Keeps each version it's told to skip.
#[derive(Default)]
struct Skipped(Mutex<Vec<(Tool, String)>>);

impl Follower for Skipped {
    fn installed(&self) {}
    fn skip(&self, tool: Tool, version: String) {
        lock(&self.0).push((tool, version));
    }
}
