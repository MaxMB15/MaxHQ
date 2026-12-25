// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The Android SDK's tests. The installer is a fake that puts a fake
//! `sdkmanager` and a fake Java in a temp home, so nothing reaches Google
//! or a JDK vendor. The fake `sdkmanager` asks for the licenses in its
//! fixture folder the way the real one does, and logs each answer. A
//! second one acts like the `sdkmanager` of command-line tools 23.0 and
//! later, which hands off to the Android CLI.
//!
//! The fake finds its fixture folder two folders up from its own file, as
//! the kernel resolves `..`, so beside the versions when it's MaxHQ's.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::future::{BoxFuture, FutureExt};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::state::{
    DeviceTools, Entity, EntityKey, ToolInfo, ToolKind, ToolPlace, ToolState,
};

use super::*;
use crate::testing::TempDir;
use crate::tools::install::{InstallDef, Installed};
use crate::tools::Tools;

/// The fake `sdkmanager`. Its fixture folder sits beside its versions,
/// holding its licenses in `licenses/<id>` and its log in `log`.
const SDKMANAGER: &str = r#"#!/bin/sh
# Stands in for com.android.sdklib.tool.sdkmanager.SdkManagerCli, which
# Google's launcher runs.
fx="$(dirname "$0")/../../fixture"
root=; mode=; pkgs=
for a in "$@"; do
  case "$a" in
    --sdk_root=*) root="${a#--sdk_root=}" ;;
    --licenses) mode=licenses ;;
    --install) mode=install ;;
    *) pkgs="$pkgs $a" ;;
  esac
done
echo "run $mode java=$JAVA_HOME home=$ANDROID_HOME user=$ANDROID_USER_HOME$pkgs" >> "$fx/log"
mkdir -p "$root/licenses"
unaccepted() {
  for f in "$fx"/licenses/*; do
    [ -e "$f" ] || continue
    id="${f##*/}"
    [ "$(cat "$root/licenses/$id" 2>/dev/null)" = "$(cksum < "$f")" ] || echo "$id"
  done
}
ask() {
  printf 'License %s:\n---------------------------------------\n' "$1"
  cat "$fx/licenses/$1"
  printf '\n---------------------------------------\nAccept? (y/N): '
  read ans
  echo "answer $1 $ans" >> "$fx/log"
  if [ "$ans" = y ]; then cksum < "$fx/licenses/$1" > "$root/licenses/$1"; fi
}
todo="$(unaccepted)"
if [ "$mode" = licenses ]; then
  if [ -n "$todo" ]; then
    printf 'Some SDK package licenses not accepted.\nReview licenses that have not been accepted (y/N)? '
    read ans
    echo "review $ans" >> "$fx/log"
    [ "$ans" = y ] || exit 0
    for id in $todo; do ask "$id"; done
  fi
  exit 0
fi
for id in $todo; do ask "$id"; done
if [ -n "$(unaccepted)" ]; then echo "Skipping packages whose license isn't accepted"; exit 1; fi
printf '[=====     ] 50%% Downloading\r[==========] 100%% Done\n'
mkdir -p "$root/platform-tools" "$root/emulator"
printf '#!/bin/sh\n' > "$root/platform-tools/adb"
printf '#!/bin/sh\n' > "$root/emulator/emulator"
chmod 755 "$root/platform-tools/adb" "$root/emulator/emulator"
for p in $pkgs; do
  case "$p" in
    system-images*)
      d="$root/$(printf '%s' "$p" | tr ';' '/')"
      mkdir -p "$d"
      echo "Pkg.Revision=1" > "$d/source.properties"
      ;;
  esac
done
"#;

/// A fake of the `sdkmanager` in command-line tools 23.0 and later, which
/// hands every command to the Android CLI: `--licenses` alone does
/// nothing, and an install accepts the licenses itself, unasked.
const HANDS_OFF_TO_THE_CLI: &str = r#"#!/bin/sh
fx="$(dirname "$0")/../../fixture"
echo "run $*" >> "$fx/log"
echo "WARNING: The SDK Manager CLI tool (sdkmanager) is deprecated. Android CLI will be used instead." >&2
root=; pkgs=
for a in "$@"; do
  case "$a" in
    --sdk_root=*) root="${a#--sdk_root=}" ;;
    --licenses) echo "Warning: The --licenses option is no longer needed." >&2; exit 0 ;;
    --install) ;;
    *) pkgs="$pkgs $(printf '%s' "$a" | tr ';' '/')" ;;
  esac
done
# LEGACY_SDKMANAGER=1 "$SCRIPT_DIR/android" --sdk="$SDK_ROOT" sdk install --no-downgrade $pkgs
mkdir -p "$root/licenses" "$root/platform-tools" "$root/emulator"
echo accepted > "$root/licenses/android-sdk-license"
printf '#!/bin/sh\n' > "$root/platform-tools/adb"
printf '#!/bin/sh\n' > "$root/emulator/emulator"
"#;

/// A Java that says it's `version`.
fn java(version: &str) -> String {
    format!("#!/bin/sh\necho 'openjdk version \"{version}\" 2025-10-21' >&2\n")
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A home, with what the installer would put there.
struct Home {
    dir: TempDir,
    layout: Layout,
}

impl Home {
    fn new() -> Self {
        let dir = TempDir::new();
        let layout = Layout::host(&dir.path().to_string_lossy());
        Self { dir, layout }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.dir.path().join(rel)
    }

    /// The fixture folder the fake `sdkmanager` reads.
    fn fixture(&self) -> PathBuf {
        PathBuf::from(format!("{}/android-sdk/fixture", self.layout.tools()))
    }

    fn license(&self, id: &str, text: &str) {
        let path = self.fixture().join("licenses").join(id);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// Accepts the license `id` in the SDK's `licenses` folder without
    /// asking, as the Android CLI does, so the fake `sdkmanager` takes it
    /// as accepted there.
    fn accepted_unasked(&self, id: &str) -> PathBuf {
        let file = Path::new(&sdk_root(&self.layout)).join("licenses").join(id);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let status = std::process::Command::new("sh")
            .args(["-c", r#"cksum < "$1" > "$2""#, "sh"])
            .arg(self.fixture().join("licenses").join(id))
            .arg(&file)
            .status()
            .unwrap();
        assert!(status.success());
        file
    }

    fn log(&self) -> Vec<String> {
        fs::read_to_string(self.fixture().join("log"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    fn sdk(&self, javas: Vec<PathBuf>) -> Sdk {
        Sdk {
            target: crate::tools::install::target_for(crate::identity::TARGET),
            licenses: Some(self.path("data/licenses.json")),
            javas,
            ask_macos: false,
            timeout: Duration::from_secs(30),
        }
    }

    /// A Java of `version` outside the installer's folders.
    fn own_java(&self, version: &str) -> PathBuf {
        let home = self.path(&format!("java-{version}"));
        write(&home.join("bin/java"), &java(version));
        home
    }
}

/// An installer that puts the fake `sdkmanager` and a fake JDK where the
/// real one would, and says what it was asked.
struct Placed {
    layout: Layout,
    asked: Mutex<Vec<ToolKind>>,
    /// The `sdkmanager` it puts there.
    sdkmanager: &'static str,
}

impl Placed {
    fn new(home: &Home) -> Arc<Self> {
        Self::with(home, SDKMANAGER)
    }

    /// One that puts `sdkmanager` there instead of [`SDKMANAGER`].
    fn with(home: &Home, sdkmanager: &'static str) -> Arc<Self> {
        Arc::new(Self {
            layout: home.layout.clone(),
            asked: Mutex::new(Vec::new()),
            sdkmanager,
        })
    }

    fn asked(&self) -> Vec<ToolKind> {
        self.asked.lock().unwrap().clone()
    }
}

impl Installer for Placed {
    fn ensure<'a>(
        &'a self,
        def: &'a InstallDef,
        version: Option<&'a str>,
        place: &'a ToolPlace,
    ) -> BoxFuture<'a, Result<Installed, InstallError>> {
        assert_eq!(*place, ToolPlace::Host);
        self.asked.lock().unwrap().push(def.kind.clone());
        let version = version.unwrap_or("1").to_owned();
        let dir = self.layout.dir(&def.kind);
        let root = format!("{dir}/{version}");
        let (entry, text) = if def.kind == SDK {
            ("bin/sdkmanager", self.sdkmanager.to_owned())
        } else {
            ("bin/java", java("21.0.13"))
        };
        write(&Path::new(&root).join(entry), &text);
        fs::write(
            format!("{root}/.install-complete"),
            format!("version {version}\nentry {entry}\n"),
        )
        .unwrap();
        let current = format!("{dir}/current");
        let _ = fs::remove_file(&current);
        std::os::unix::fs::symlink(&version, &current).unwrap();
        async move {
            Ok(Installed {
                version,
                path: format!("{current}/{entry}"),
                root,
            })
        }
        .boxed()
    }

    fn remove<'a>(
        &'a self,
        kind: &'a ToolKind,
        _place: &'a ToolPlace,
    ) -> BoxFuture<'a, Result<(), InstallError>> {
        let _ = fs::remove_dir_all(self.layout.dir(kind));
        async { Ok(()) }.boxed()
    }
}

/// Tools for `home`, installing through `placed`.
fn tools(home: &Home, sdk: Sdk, placed: Arc<Placed>) -> Arc<Tools> {
    let mut tools = Tools::new(
        crate::secrets::testing::hub(),
        crate::db::Db::open_in_memory().unwrap(),
        None,
        Arc::new(crate::tools::Npm::new()),
        Some(home.path("bin").into_os_string()),
    );
    tools.home = Some(home.dir.path().to_string_lossy().into_owned());
    tools.android = sdk;
    let tools = Arc::new(tools);
    tools.set_installer(placed);
    tools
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

/// Waits until the host's SDK entry passes `done`, and gives it.
async fn until(tools: &Tools, done: impl Fn(&ToolInfo) -> bool) -> ToolInfo {
    let deadline = tokio::time::Instant::now() + crate::testing::PROGRAM_WITHIN;
    loop {
        let found = published(tools);
        if let Some(info) = found.tools.iter().find(|info| info.kind == SDK)
            && done(info)
        {
            return info.clone();
        }
        assert!(tokio::time::Instant::now() < deadline, "{found:?}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn pending(info: &ToolInfo) -> Vec<PendingLicense> {
    match &info.state {
        ToolState::Licenses { pending } => pending.clone(),
        _ => Vec::new(),
    }
}

#[tokio::test]
async fn the_sdk_waits_on_each_license_and_says_yes_only_to_those_accepted() {
    let home = Home::new();
    home.license("android-sdk-license", "Terms and Conditions\n\nOne.");
    home.license("android-sdk-preview-license", "Preview terms.");
    let java = home.own_java("17.0.2");
    let placed = Placed::new(&home);
    let tools = tools(&home, home.sdk(vec![java.clone()]), placed.clone());

    assert_eq!(
        tools.install(SDK, ToolPlace::Host, None),
        ActionOutcome::Done
    );
    let waiting = until(&tools, |info| !pending(info).is_empty()).await;
    let shown = pending(&waiting);
    let ids: Vec<&str> = shown.iter().map(|license| license.id.as_str()).collect();
    assert_eq!(ids, ["android-sdk-license", "android-sdk-preview-license"]);
    assert_eq!(shown[0].text, "Terms and Conditions\n\nOne.");
    // The Java found was new enough, so no JDK was installed.
    assert_eq!(placed.asked(), [SDK]);
    let root = sdk_root(&home.layout);
    // Its own files go in the SDK's folder, not in your ~/.android, and it
    // reads the licenses in a folder of its own.
    let user = sdkmanager::user_home(&root);
    let review = format!("{user}/license-review");
    assert_eq!(
        home.log(),
        [
            format!(
                "run licenses java={} home={review} user={user}",
                java.display()
            ),
            "review y".to_owned(),
            "answer android-sdk-license n".to_owned(),
            "answer android-sdk-preview-license n".to_owned(),
        ]
    );

    // A text you didn't read isn't accepted, nor a license nothing waits on.
    let changed = tools.accept_license("android-sdk-license", &"0".repeat(64));
    assert!(
        matches!(&changed, ActionOutcome::Refused { reason } if reason.contains("changed")),
        "{changed:?}"
    );
    let unknown = tools.accept_license("someone-elses-license", &shown[0].text_sha256);
    assert!(
        matches!(&unknown, ActionOutcome::Refused { reason } if reason.contains("No install")),
        "{unknown:?}"
    );

    // One accepted, and it still waits on the other.
    assert_eq!(
        tools.accept_license(&shown[0].id, &shown[0].text_sha256),
        ActionOutcome::Done
    );
    let left = pending(&until(&tools, |info| pending(info).len() == 1).await);
    assert_eq!(left, [shown[1].clone()]);
    let recorded = home.sdk(Vec::new()).record().unwrap().read();
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].id, "android-sdk-license");
    assert_eq!(recorded[0].text_sha256, shown[0].text_sha256);
    assert_eq!(recorded[0].accepted_on.len(), "2026-11-02".len());

    // The last one goes on with the install.
    assert_eq!(
        tools.accept_license(&shown[1].id, &shown[1].text_sha256),
        ActionOutcome::Done
    );
    let installed = until(&tools, |info| info.state == ToolState::Idle).await;
    assert_eq!(installed.path.as_deref(), Some(root.as_str()));
    assert_eq!(
        installed.version.as_deref(),
        Some(defs::ANDROID_TOOLS_VERSION)
    );
    let abi = if home.layout.target.starts_with("aarch64") {
        "arm64-v8a"
    } else {
        "x86_64"
    };
    for program in ["platform-tools/adb", "emulator/emulator"] {
        assert!(Path::new(&root).join(program).is_file(), "{program}");
    }
    let image = format!("{root}/system-images/android-36/google_apis/{abi}/source.properties");
    assert!(Path::new(&image).is_file());
    assert!(Path::new(&format!("{root}/cmdline-tools/latest/bin/sdkmanager")).is_file());
    assert_eq!(sdk_root_in(home.dir.path()), PathBuf::from(&root));
    // The review and then the install asked, and each heard yes from
    // the record.
    let log = home.log();
    let yes: Vec<&String> = log.iter().filter(|line| line.ends_with(" y")).collect();
    assert_eq!(
        yes,
        [
            "review y",
            "review y",
            "answer android-sdk-license y",
            "answer android-sdk-preview-license y",
            "answer android-sdk-license y",
            "answer android-sdk-preview-license y",
        ]
    );
    let run = log.iter().find(|line| line.starts_with("run install"));
    assert!(
        run.is_some_and(|run| run.contains(&format!(" home={root} ")) && run.contains(abi)),
        "{log:?}"
    );
    assert!(!Path::new(&review).exists());

    // A changed license asks again, with its new text.
    home.license("android-sdk-preview-license", "Preview terms, changed.");
    assert_eq!(
        tools.install(SDK, ToolPlace::Host, None),
        ActionOutcome::Done
    );
    let again = pending(&until(&tools, |info| !pending(info).is_empty()).await);
    assert_eq!(again.len(), 1);
    assert_eq!(again[0].text, "Preview terms, changed.");
    assert_ne!(again[0].text_sha256, shown[1].text_sha256);
    assert_eq!(
        home.log().last().map(String::as_str),
        Some("answer android-sdk-preview-license n")
    );

    // Removing the SDK takes its packages too.
    assert_eq!(tools.remove(SDK, ToolPlace::Host), ActionOutcome::Done);
    let deadline = tokio::time::Instant::now() + crate::testing::PROGRAM_WITHIN;
    while Path::new(&root).exists() || published(&tools).tools.iter().any(|info| info.kind == SDK) {
        assert!(tokio::time::Instant::now() < deadline, "{root} stayed");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn a_jdk_is_installed_only_when_none_is_new_enough() {
    let home = Home::new();
    home.license("android-sdk-license", "Terms.");
    let old = home.own_java("1.8.0_392");
    let sdk = home.sdk(vec![old, PathBuf::from(jdk_home(&home.layout))]);
    let placed = Placed::new(&home);
    let quiet = |_: String| {};

    let waits = install(&sdk, &*placed, &home.layout, &quiet).await.unwrap();
    assert_eq!(waits.map(|pending| pending.len()), Some(1));
    assert_eq!(placed.asked(), [JDK, SDK]);
    let user = sdkmanager::user_home(&sdk_root(&home.layout));
    assert_eq!(
        home.log()[0],
        format!(
            "run licenses java={} home={user}/license-review user={user}",
            jdk_home(&home.layout),
        )
    );

    // Next time MaxHQ's own JDK is found.
    install(&sdk, &*placed, &home.layout, &quiet).await.unwrap();
    assert_eq!(placed.asked(), [JDK, SDK, SDK]);
}

#[tokio::test]
async fn an_sdkmanager_that_hands_off_to_the_android_cli_never_runs() {
    let home = Home::new();
    home.license("android-sdk-license", "Terms.");
    let sdk = home.sdk(vec![home.own_java("21.0.13")]);
    let placed = Placed::with(&home, HANDS_OFF_TO_THE_CLI);
    let quiet = |_: String| {};

    let refused = install(&sdk, &*placed, &home.layout, &quiet).await;
    assert!(
        matches!(&refused, Err(InstallError::Failed(reason)) if reason == HANDS_OFF),
        "{refused:?}"
    );
    // It was put in place and never run, so it accepted nothing.
    assert_eq!(placed.asked(), [SDK]);
    assert!(home.log().is_empty(), "{:?}", home.log());
    let root = sdk_root(&home.layout);
    assert!(!Path::new(&root).join("licenses").exists());
    assert!(!Path::new(&root).join("platform-tools").exists());

    // Run by hand, it asks nothing and accepts the licenses itself.
    let progress = |_: u8| {};
    let run = |args: &[&str]| {
        sdkmanager::run(sdkmanager::Run {
            program: format!("{root}/cmdline-tools/latest/bin/sdkmanager"),
            root: root.clone(),
            user_home: sdkmanager::user_home(&root),
            java_home: sdk.javas[0].clone(),
            args: args.iter().map(|arg| (*arg).to_owned()).collect(),
            accepted: Vec::new(),
            timeout: Duration::from_secs(30),
            progress: &progress,
        })
    };
    let ran = run(&["--licenses"]).await.unwrap();
    assert!(ran.success && ran.declined.is_empty(), "{ran:?}");
    assert!(ran.tail.contains("no longer needed"), "{ran:?}");
    let ran = run(&["--install", "platform-tools"]).await.unwrap();
    assert!(ran.success && ran.declined.is_empty(), "{ran:?}");
    assert!(Path::new(&root)
        .join("licenses/android-sdk-license")
        .is_file());
}

#[tokio::test]
async fn tools_maxhq_installed_that_hand_off_give_way_to_the_pinned_ones() {
    let home = Home::new();
    home.license("android-sdk-license", "Terms and Conditions\n\nOne.");
    let sdk = home.sdk(vec![home.own_java("21.0.13")]);
    // What an install with 23.0 left: those tools current and linked, and
    // a license the Android CLI accepted without showing it.
    let def = defs::plan(&SDK, false).unwrap();
    let earlier = Placed::with(&home, HANDS_OFF_TO_THE_CLI);
    earlier
        .ensure(&def, Some("23.0"), &ToolPlace::Host)
        .await
        .unwrap();
    let root = sdk_root(&home.layout);
    let dir = home.layout.dir(&SDK);
    assert!(link_tools(&root, &dir).unwrap());
    let unasked = home.accepted_unasked("android-sdk-license");
    let was = fs::read(&unasked).unwrap();

    let heard = Mutex::new(Vec::new());
    let say = |line: String| heard.lock().unwrap().push(line);
    let placed = Placed::new(&home);
    let waits = install(&sdk, &*placed, &home.layout, &say).await.unwrap();
    assert!(
        heard
            .lock()
            .unwrap()
            .contains(&"Replacing the Android command-line tools 23.0 with 22.0".to_owned()),
        "{heard:?}"
    );
    assert_eq!(
        fs::read_link(format!("{dir}/current")).unwrap(),
        PathBuf::from(defs::ANDROID_TOOLS_VERSION)
    );
    // The license waits for you though the SDK's folder says it's
    // accepted, and that folder is left as it was.
    let waits = waits.unwrap();
    assert_eq!(waits.len(), 1);
    assert_eq!(waits[0].id, "android-sdk-license");
    assert_eq!(waits[0].text, "Terms and Conditions\n\nOne.");
    assert_eq!(fs::read(&unasked).unwrap(), was);
    assert!(
        !home
            .log()
            .iter()
            .any(|line| line.starts_with("run install")),
        "{:?}",
        home.log()
    );

    // Once you accept it, the install goes on.
    sdk.record()
        .unwrap()
        .accept(&waits[0].id, &waits[0].text_sha256)
        .unwrap();
    heard.lock().unwrap().clear();
    let done = install(&sdk, &*placed, &home.layout, &say).await.unwrap();
    assert_eq!(done, None);
    assert_eq!(
        heard.lock().unwrap().first().map(String::as_str),
        Some("Installing the Android command-line tools")
    );
    let log = home.log();
    assert!(
        log.contains(&"answer android-sdk-license y".to_owned()),
        "{log:?}"
    );
    // The SDK's folder held the text you accepted, so the install
    // itself asked nothing.
    assert!(log.last().unwrap().starts_with("run install"), "{log:?}");
    assert_eq!(fs::read(&unasked).unwrap(), was);
}

#[tokio::test]
async fn command_line_tools_maxhq_didn_t_install_stay_where_they_are() {
    let home = Home::new();
    home.license("android-sdk-license", "Terms.");
    let sdk = home.sdk(vec![home.own_java("21.0.13")]);
    let placed = Placed::new(&home);
    let quiet = |_: String| {};
    let root = sdk_root(&home.layout);
    let latest = format!("{root}/cmdline-tools/latest");
    let launcher = format!("{latest}/bin/sdkmanager");
    // A later version Android Studio's SDK Manager put in the SDK's folder.
    write(Path::new(&launcher), HANDS_OFF_TO_THE_CLI);

    let refused = install(&sdk, &*placed, &home.layout, &quiet).await;
    let Err(InstallError::Failed(reason)) = &refused else {
        panic!("{refused:?}")
    };
    assert!(reason.starts_with(HANDS_OFF), "{reason}");
    assert!(
        reason.contains(&latest) && reason.contains("move that folder out of the SDK"),
        "{reason}"
    );
    assert!(home.log().is_empty(), "{:?}", home.log());
    assert_eq!(fs::read_to_string(&launcher).unwrap(), HANDS_OFF_TO_THE_CLI);

    // One that asks for each license is run where it is.
    write(Path::new(&launcher), SDKMANAGER);
    std::os::unix::fs::symlink(home.fixture(), format!("{root}/cmdline-tools/fixture")).unwrap();
    let waits = install(&sdk, &*placed, &home.layout, &quiet).await.unwrap();
    assert_eq!(waits.map(|pending| pending.len()), Some(1));
    assert!(fs::symlink_metadata(&latest).unwrap().is_dir());
    assert_eq!(fs::read_to_string(&launcher).unwrap(), SDKMANAGER);

    // Once it's moved out, MaxHQ's own take its place.
    fs::rename(&latest, format!("{root}/cmdline-tools/moved")).unwrap();
    install(&sdk, &*placed, &home.layout, &quiet).await.unwrap();
    assert_eq!(
        maxhq_os::link::resolve(Path::new(&latest)).unwrap(),
        PathBuf::from(format!("{}/current", home.layout.dir(&SDK)))
    );
}

#[tokio::test]
async fn nothing_installs_when_no_license_was_shown() {
    let home = Home::new();
    fs::create_dir_all(home.fixture()).unwrap();
    let sdk = home.sdk(vec![home.own_java("21.0.13")]);
    let placed = Placed::new(&home);
    let quiet = |_: String| {};
    let failed = install(&sdk, &*placed, &home.layout, &quiet).await;
    assert!(
        matches!(&failed, Err(InstallError::Failed(reason))
            if reason.starts_with("sdkmanager didn't show the Android SDK's licenses")),
        "{failed:?}"
    );
    assert_eq!(home.log().len(), 1, "{:?}", home.log());
}

#[test]
fn tools_from_23_0_on_hand_off() {
    for (version, off) in [
        ("19.0", false),
        ("22.0", false),
        ("23.0", true),
        ("24.0", true),
        ("100.1", true),
        ("latest", false),
    ] {
        assert_eq!(hands_off(version), off, "{version}");
    }
    assert!(!hands_off(defs::ANDROID_TOOLS_VERSION));
}

#[tokio::test]
async fn the_sdk_and_its_jdk_install_where_there_s_a_build() {
    let home = Home::new();
    let mut sdk = home.sdk(Vec::new());
    sdk.target = "aarch64-unknown-linux-musl".to_owned();
    let placed = Placed::new(&home);
    let tools = tools(&home, sdk, placed.clone());
    for kind in [SDK, JDK] {
        assert_eq!(
            tools.install(kind, ToolPlace::Host, None),
            ActionOutcome::Refused {
                reason: "MaxHQ installs the Android SDK on a Mac, and on a Linux or Windows \
                         device with an x86-64 CPU."
                    .into()
            }
        );
    }
    assert_eq!(
        refusal(&SDK, true, "x86_64-unknown-linux-musl"),
        Some("The Android SDK goes on the device, not in a workspace.".into())
    );
    for target in [
        "aarch64-apple-darwin",
        "x86_64-apple-darwin",
        "x86_64-unknown-linux-musl",
        "x86_64-pc-windows-msvc",
    ] {
        assert_eq!(refusal(&JDK, false, target), None);
        assert_eq!(refusal(&SDK, false, target), None);
    }
    assert!(refusal(&SDK, false, "aarch64-pc-windows-msvc").is_some());
    assert!(placed.asked().is_empty());
}

#[test]
fn java_versions_read_plainly() {
    assert_eq!(
        java_version("openjdk version \"21.0.13\" 2025-10-21"),
        Some(21)
    );
    assert_eq!(java_version("java version \"1.8.0_392\""), Some(8));
    assert_eq!(java_version("openjdk version \"17\" 2021-09-14"), Some(17));
    assert_eq!(java_version("no Java here"), None);
    assert_eq!(
        packages("aarch64-apple-darwin")[2],
        "system-images;android-36;google_apis;arm64-v8a"
    );
    assert_eq!(
        packages("x86_64-apple-darwin")[2],
        "system-images;android-36;google_apis;x86_64"
    );
}
