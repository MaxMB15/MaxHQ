// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The Android SDK on a Mac, a Linux device or a Windows device, for the
//! emulator step 8's leases boot. Only the pinned builds in
//! [`defs`] differ from one to the next.
//!
//! Google's command-line tools go through the installer into maxd's tools
//! folder, with a JDK from it too when the device has no Java that's new
//! enough. The SDK itself lives beside them in `tools/android`, where
//! `sdkmanager` installs `platform-tools`, `emulator` and one system image
//! for the Mac's CPU, and where detection finds it.
//!
//! On Windows the SDK's programs are `.exe` files and the command-line
//! tools' launchers batch files, as [`program_file`] names them. On Linux
//! the emulator needs `/dev/kvm`, and on Windows the Windows Hypervisor
//! Platform, which the emulator test host's detection checks.
//!
//! `sdkmanager` asks you to accept each licence. MaxHQ answers its
//! prompts one at a time, yes only to a licence whose ID and text you
//! accepted, as [`Licences`] records. Any other licence makes the install
//! wait, showing its text, until you accept it.
//!
//! The `sdkmanager` in command-line tools 23.0 and later asks nothing: it
//! hands off to Google's Android CLI, which accepts the licences itself.
//! MaxHQ pins 22.0. Where it installed 23.0 or later before, the next
//! install puts 22.0 in its place, and the installer keeps the old folder
//! until the new one is whole. Command-line tools MaxHQ didn't install,
//! left as a folder in the SDK's `cmdline-tools/latest`, are never
//! deleted: one that hands off is refused, and one that asks is run.
//!
//! The SDK's `licenses` folder can hold licences nobody showed you, such
//! as those the Android CLI accepted. So `sdkmanager` first reads every
//! licence in a folder of its own where none is accepted, and each text
//! your record doesn't hold waits for you, before anything installs. The
//! SDK's own `licenses` folder is left as it is.

mod licences;
mod sdkmanager;

use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_protocol::hosts::PendingLicence;
use maxhq_protocol::state::{HelperTool, ToolKind, ToolPlace};

pub use licences::Licences;

use super::defs;
use super::install::{InstallError, Installer, Layout, Source};

/// The JDK, as the installer knows it.
pub const JDK: ToolKind = ToolKind::Helper {
    tool: HelperTool::Jdk,
};

/// The Android SDK, as the installer knows it.
pub const SDK: ToolKind = ToolKind::Helper {
    tool: HelperTool::AndroidSdk,
};

/// The oldest Java the command-line tools run on.
const JAVA_MIN: u32 = 17;

/// The API level of the system image MaxHQ installs.
const IMAGE_PLATFORM: &str = "android-36";

/// Why MaxHQ won't run an `sdkmanager` that hands off to the Android CLI.
const HANDS_OFF: &str = "This sdkmanager hands off to Google's Android CLI, which accepts the \
                         SDK's licences without showing them to you, so MaxHQ won't run it.";

/// The first command-line tools whose `sdkmanager` hands off to the
/// Android CLI.
const HANDS_OFF_FROM: u32 = 23;

/// How the Android SDK installs on this device.
#[derive(Clone, Debug)]
pub struct Sdk {
    /// The target the SDK's builds are picked for: this device's, as
    /// [`target_for`](super::install::target_for) gives it.
    pub target: String,
    /// The file that records the licences you accepted, or `None` when
    /// maxd has no data folder.
    pub licences: Option<PathBuf>,
    /// The Java homes to try, in order.
    pub javas: Vec<PathBuf>,
    /// Whether to ask macOS's `java_home` for a Java after them.
    pub ask_macos: bool,
    /// How long one `sdkmanager` run may take.
    pub timeout: Duration,
}

impl Sdk {
    /// This device's, for the user whose home is `home`: the Java maxd's
    /// `JAVA_HOME` names, then Android Studio's and MaxHQ's own.
    pub fn for_host(home: Option<&str>) -> Self {
        let mut javas: Vec<PathBuf> = std::env::var_os("JAVA_HOME")
            .filter(|java| !java.is_empty())
            .map(PathBuf::from)
            .into_iter()
            .collect();
        javas.extend(
            home.map(|home| bundled_javas(Path::new(home)))
                .unwrap_or_default(),
        );
        Self {
            target: super::install::target_for(crate::identity::TARGET),
            licences: maxhq_core::paths::data_dir().map(|dir| dir.join("licences.json")),
            javas,
            ask_macos: cfg!(target_os = "macos"),
            timeout: Duration::from_secs(60 * 60),
        }
    }

    /// The record of the licences you accepted.
    pub fn record(&self) -> Result<Licences, String> {
        self.licences
            .clone()
            .map(Licences::at)
            .ok_or_else(|| "maxd has no data folder to record licences in.".to_owned())
    }
}

/// Why MaxHQ won't install `kind` here, when it's the JDK or the Android
/// SDK and there's no build of it for `target`, this device's.
pub fn refusal(kind: &ToolKind, workspace: bool, target: &str) -> Option<String> {
    if *kind != JDK && *kind != SDK {
        return None;
    }
    if workspace {
        return Some("The Android SDK goes on the device, not in a workspace.".to_owned());
    }
    let built = |kind: &ToolKind| {
        matches!(
            defs::plan(kind, false).map(|plan| plan.source),
            Some(Source::Archive { files, .. }) if files.iter().any(|file| file.target == target)
        )
    };
    (!(built(&JDK) && built(&SDK))).then(|| {
        "MaxHQ installs the Android SDK on a Mac, and on a Linux or Windows device with \
         an x86-64 CPU."
            .to_owned()
    })
}

/// The SDK's folder in `layout`, beside the tools the installer keeps.
pub fn sdk_root(layout: &Layout) -> String {
    format!("{}/android", layout.tools())
}

/// The home of the JDK MaxHQ installed in `layout`.
pub fn jdk_home(layout: &Layout) -> String {
    format!("{}/current", layout.dir(&JDK))
}

/// The SDK folder in the home `home`, as detection looks for it.
pub fn sdk_root_in(home: &Path) -> PathBuf {
    PathBuf::from(sdk_root(&Layout::host(&home.to_string_lossy())))
}

/// The Javas that come with Android Studio, and the one MaxHQ installed,
/// for the user whose home is `home`, on this device.
pub fn bundled_javas(home: &Path) -> Vec<PathBuf> {
    bundled_javas_on(std::env::consts::OS, home)
}

/// [`bundled_javas`] on `os`, as [`std::env::consts::OS`] names it: where
/// Android Studio's installer puts it for everyone and for you, then the
/// one MaxHQ installed.
pub fn bundled_javas_on(os: &str, home: &Path) -> Vec<PathBuf> {
    let studio = if os == "windows" {
        vec![
            PathBuf::from(r"C:\Program Files\Android\Android Studio\jbr"),
            home.join("AppData")
                .join("Local")
                .join("Programs")
                .join("Android Studio")
                .join("jbr"),
        ]
    } else {
        vec![
            PathBuf::from("/Applications/Android Studio.app/Contents/jbr/Contents/Home"),
            home.join("Applications/Android Studio.app/Contents/jbr/Contents/Home"),
            PathBuf::from("/opt/android-studio/jbr"),
            home.join("android-studio/jbr"),
        ]
    };
    let ours = PathBuf::from(jdk_home(&Layout::host(&home.to_string_lossy())));
    studio.into_iter().chain([ours]).collect()
}

/// The files of the SDK's programs on Windows: its own programs and Java
/// are `.exe`, and the command-line tools' launchers are batch files. A
/// Mac and Linux name each as it is.
const WINDOWS_FILES: [(&str, &str); 5] = [
    ("java", "java.exe"),
    ("adb", "adb.exe"),
    ("emulator", "emulator.exe"),
    ("sdkmanager", "sdkmanager.bat"),
    ("avdmanager", "avdmanager.bat"),
];

/// The file of the SDK's program `name`, such as `adb`, on this device.
pub fn program_file(name: &str) -> String {
    program_file_on(std::env::consts::OS, name)
}

/// [`program_file`] on `os`, as [`std::env::consts::OS`] names it.
pub fn program_file_on(os: &str, name: &str) -> String {
    let windows = (os == "windows")
        .then(|| WINDOWS_FILES.iter().find(|(program, _)| *program == name))
        .flatten();
    windows.map_or(name, |(_, file)| *file).to_owned()
}

/// The packages `sdkmanager` installs for a device of `target`: the
/// emulator's tools and one system image for its CPU.
pub fn packages(target: &str) -> Vec<String> {
    let abi = if target.starts_with("aarch64") {
        "arm64-v8a"
    } else {
        "x86_64"
    };
    vec![
        "platform-tools".to_owned(),
        "emulator".to_owned(),
        format!("system-images;{IMAGE_PLATFORM};google_apis;{abi}"),
    ]
}

/// Installs the Android SDK in `layout`. It answers
/// `Ok(Some(pending))` when it stopped at licences you haven't accepted,
/// and `Ok(None)` once the SDK is whole. `say` hears each step.
pub async fn install(
    sdk: &Sdk,
    installer: &dyn Installer,
    layout: &Layout,
    say: &(dyn Fn(String) + Sync),
) -> Result<Option<Vec<PendingLicence>>, InstallError> {
    let record = sdk.record().map_err(InstallError::Failed)?;
    let java = match find_java(sdk).await {
        Some(java) => java,
        None => {
            say("Installing Java for the Android SDK".to_owned());
            let def = defs::plan(&JDK, false).ok_or(InstallError::NotBuilt)?;
            installer
                .ensure(&def, defs::pin(&JDK, false), &ToolPlace::Host)
                .await?;
            PathBuf::from(jdk_home(layout))
        }
    };
    let dir = layout.dir(&SDK);
    match installed_tools(&dir) {
        // The installer downloads the pinned version into a folder of its
        // own and only then makes it current, so the old one stays in use
        // if the download fails, and stays beside the new one after.
        Some(old) if hands_off(&old) => {
            tracing::info!(
                from = %old,
                to = defs::ANDROID_TOOLS_VERSION,
                "replacing the Android command-line tools MaxHQ installed, whose sdkmanager \
                 hands off to the Android CLI"
            );
            say(format!(
                "Replacing the Android command-line tools {old} with {}",
                defs::ANDROID_TOOLS_VERSION
            ));
        }
        _ => say("Installing the Android command-line tools".to_owned()),
    }
    let def = defs::plan(&SDK, false).ok_or(InstallError::NotBuilt)?;
    installer
        .ensure(&def, defs::pin(&SDK, false), &ToolPlace::Host)
        .await?;
    let root = sdk_root(layout);
    let ours = link_tools(&root, &dir).map_err(|err| {
        InstallError::Failed(format!("MaxHQ couldn't set up the SDK folder: {err}"))
    })?;

    let latest = format!("{root}/cmdline-tools/latest");
    let program = format!("{latest}/bin/{}", program_file("sdkmanager"));
    let launcher = std::fs::read(&program)
        .map_err(|err| InstallError::Failed(format!("MaxHQ couldn't read sdkmanager: {err}")))?;
    if !sdkmanager::asks_for_licences(&String::from_utf8_lossy(&launcher)) {
        return Err(InstallError::Failed(if ours {
            HANDS_OFF.to_owned()
        } else {
            not_ours(&latest)
        }));
    }

    let user_home = sdkmanager::user_home(&root);
    let run = |root: String, args: Vec<String>| {
        let accepted = record.read();
        let java = java.clone();
        let program = program.clone();
        let user_home = user_home.clone();
        async move {
            sdkmanager::run(sdkmanager::Run {
                program,
                root,
                user_home,
                java_home: java,
                args,
                accepted,
                timeout: sdk.timeout,
                progress: &|percent| say(format!("Installing Android SDK packages, {percent}%")),
            })
            .await
        }
    };
    say("Reading the Android SDK's licences".to_owned());
    // On an SDK folder of its own, where it shows every licence.
    let review = format!("{user_home}/licence-review");
    let _ = std::fs::remove_dir_all(&review);
    std::fs::create_dir_all(&review).map_err(|err| {
        InstallError::Failed(format!("MaxHQ couldn't set up the SDK folder: {err}"))
    })?;
    let ran = run(review.clone(), vec!["--licenses".to_owned()]).await;
    let _ = std::fs::remove_dir_all(&review);
    let ran = ran?;
    if !ran.declined.is_empty() {
        return Ok(Some(ran.declined));
    }
    // A fresh folder always has licences to show. None means sdkmanager
    // didn't get Google's package lists, and the install would go by
    // the SDK's licenses folder alone.
    if ran.shown == 0 {
        return Err(InstallError::Failed(format!(
            "sdkmanager didn't show the Android SDK's licences: {}",
            ran.tail
        )));
    }
    say("Installing the emulator and a system image".to_owned());
    let mut args = vec!["--install".to_owned()];
    args.extend(packages(&layout.target));
    let ran = run(root.clone(), args).await?;
    if !ran.declined.is_empty() {
        return Ok(Some(ran.declined));
    }
    let whole = [("platform-tools", "adb"), ("emulator", "emulator")]
        .iter()
        .all(|(dir, program)| {
            Path::new(&root)
                .join(dir)
                .join(program_file(program))
                .is_file()
        });
    if !ran.success || !whole {
        return Err(InstallError::Failed(format!(
            "sdkmanager didn't install the emulator: {}",
            ran.tail
        )));
    }
    Ok(None)
}

/// The version of the command-line tools MaxHQ installed in `dir`, as the
/// installer's record of the current one says, if it installed any.
fn installed_tools(dir: &str) -> Option<String> {
    let record = std::fs::read_to_string(format!("{dir}/current/.install-complete")).ok()?;
    record
        .lines()
        .find_map(|line| line.strip_prefix("version "))
        .map(|version| version.trim().to_owned())
}

/// Whether the command-line tools of `version` hand off to the Android
/// CLI.
fn hands_off(version: &str) -> bool {
    version
        .split('.')
        .next()
        .and_then(|major| major.parse::<u32>().ok())
        .is_some_and(|major| major >= HANDS_OFF_FROM)
}

/// Why MaxHQ won't run the command-line tools in `latest`, a folder it
/// didn't put there, and how to fix it.
fn not_ours(latest: &str) -> String {
    format!(
        "{HANDS_OFF} MaxHQ didn't install the command-line tools in {latest}. To fix it, \
         move that folder out of the SDK and install the Android SDK again: MaxHQ then \
         puts its own command-line tools {} there.",
        defs::ANDROID_TOOLS_VERSION
    )
}

/// Points the SDK's `cmdline-tools/latest` at the installer's current
/// command-line tools, in `dir`, and answers whether it did. A folder
/// there, not a link, is someone else's, such as tools Android Studio's
/// SDK Manager put there, and stays as it is.
fn link_tools(root: &str, dir: &str) -> std::io::Result<bool> {
    let tools = Path::new(root).join("cmdline-tools");
    std::fs::create_dir_all(&tools)?;
    let latest = tools.join("latest");
    let target = PathBuf::from(format!("{dir}/current"));
    match maxhq_os::link::resolve(&latest) {
        Ok(found) if found == target => return Ok(true),
        Err(_) if latest.is_dir() => return Ok(false),
        _ => {}
    }
    maxhq_os::link::point(&latest, &target)?;
    Ok(true)
}

/// The first of [`Sdk::javas`] new enough for the command-line tools, or
/// else what macOS's `java_home` names.
async fn find_java(sdk: &Sdk) -> Option<PathBuf> {
    for java in &sdk.javas {
        if new_enough(java).await {
            return Some(java.clone());
        }
    }
    if !sdk.ask_macos {
        return None;
    }
    let java = macos_java().await?;
    new_enough(&java).await.then_some(java)
}

/// Whether the Java in `java_home` runs and is new enough.
async fn new_enough(java_home: &Path) -> bool {
    java_major(java_home)
        .await
        .is_some_and(|major| major >= JAVA_MIN)
}

/// What macOS's `java_home` names for a Java new enough, if any.
async fn macos_java() -> Option<PathBuf> {
    let min = format!("{JAVA_MIN}+");
    let output = quick(Path::new("/usr/libexec/java_home"), &["-v", &min]).await?;
    let path = PathBuf::from(output.trim());
    path.is_dir().then_some(path)
}

/// The major version of the Java in `java_home`, if it runs.
async fn java_major(java_home: &Path) -> Option<u32> {
    let java = java_home.join("bin").join(program_file("java"));
    if !java.is_file() {
        return None;
    }
    java_version(&quick(&java, &["-version"]).await?)
}

/// The major version in what `java -version` prints, where an old Java
/// says `1.8.0` for 8.
fn java_version(text: &str) -> Option<u32> {
    let quoted = text.split_once("version \"")?.1.split('"').next()?;
    let mut parts = quoted.split(['.', '_', '-', '+']);
    let first: u32 = parts.next()?.parse().ok()?;
    if first == 1 {
        parts.next()?.parse().ok()
    } else {
        Some(first)
    }
}

/// Runs `program` briefly and gives what it printed on both streams.
async fn quick(program: &Path, args: &[&str]) -> Option<String> {
    let mut command = super::HostExec.command(&program.to_string_lossy()).ok()?;
    command.args(args).kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(30), command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    Some(text)
}

// The fake SDK tools are sh scripts.
#[cfg(all(test, unix))]
mod tests;

#[cfg(test)]
mod names {
    use super::*;

    #[test]
    fn windows_names_the_sdk_s_programs_by_their_files() {
        for (name, file) in [
            ("java", "java.exe"),
            ("adb", "adb.exe"),
            ("emulator", "emulator.exe"),
            ("sdkmanager", "sdkmanager.bat"),
            ("avdmanager", "avdmanager.bat"),
            ("node", "node"),
        ] {
            assert_eq!(program_file_on("windows", name), file);
            assert_eq!(program_file_on("macos", name), name);
            assert_eq!(program_file_on("linux", name), name);
        }
    }

    #[test]
    fn each_os_looks_for_android_studio_s_java_then_maxhq_s() {
        let home = Path::new("/home/someone");
        let ours = PathBuf::from(jdk_home(&Layout::host("/home/someone")));
        let mac = bundled_javas_on("macos", home);
        assert_eq!(
            mac[0],
            PathBuf::from("/Applications/Android Studio.app/Contents/jbr/Contents/Home")
        );
        assert_eq!(mac.len(), 5);
        assert_eq!(bundled_javas_on("linux", home), mac);
        let windows = bundled_javas_on("windows", home);
        assert_eq!(
            windows,
            [
                PathBuf::from(r"C:\Program Files\Android\Android Studio\jbr"),
                home.join("AppData")
                    .join("Local")
                    .join("Programs")
                    .join("Android Studio")
                    .join("jbr"),
                ours.clone(),
            ]
        );
        assert_eq!(mac.last(), Some(&ours));
    }
}
