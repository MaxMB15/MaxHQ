// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What MaxHQ knows about each agent CLI: its binary, its npm package, how
//! its own updater runs and how its version reads. A CLI with neither a
//! package nor an updater is one MaxHQ never updates. The recipe's install
//! steps and the tools updater both read these.
//!
//! [`plan`] says how the installer puts each tool in place: the agent CLIs,
//! the helpers Node, uv and gh, and on a device the JDK and the Android
//! SDK's command-line tools. On Windows each comes from its vendor's own
//! installer: Claude Code's and Cursor's PowerShell scripts, npm for
//! Codex, and winget for Node, uv, gh and Git for Windows, whose Git Bash
//! runs bash skills.

use maxhq_protocol::model::Tool;
use maxhq_protocol::state::{HelperTool, ToolKind};

use super::install::releases::Feed;
use super::install::{ArchiveFile, InstallDef, Source};
use crate::drive::programs::Cli;
use crate::recipe::steps::{
    Version, CODEX_BUILDS, CODEX_RELEASE, CURSOR_DOWNLOADS, CURSOR_VERSION,
};
use crate::recipe::{self, ExecUser};

/// One agent CLI.
#[derive(Debug)]
pub struct Def {
    /// Which CLI.
    pub tool: Tool,
    /// The command's name on PATH.
    pub binary: &'static str,
    /// Which Windows install folders it may be in.
    pub cli: Cli,
    /// Its npm package, which also gives its latest version. None for a
    /// CLI MaxHQ never updates.
    pub package: Option<&'static str>,
    /// Where the recipe puts it in a container workspace.
    pub container_path: &'static str,
    /// How it's installed there: `native` for one whose own updater runs in
    /// the container, `maxhq` for one that MaxHQ's installer updates, and
    /// `pinned` for one that keeps the recipe's release.
    pub container_method: &'static str,
    /// Who runs it in a container workspace.
    pub container_user: ExecUser,
    /// What prints its version.
    pub version_args: &'static [&'static str],
    /// What its own updater takes, when it has one.
    pub self_update: Option<&'static [&'static str]>,
    /// The command of its own that takes a version to install, when it has
    /// one.
    pub self_install: Option<&'static str>,
}

/// Claude Code.
pub const CLAUDE: Def = Def {
    tool: Tool::Claude,
    binary: "claude",
    cli: Cli::Claude,
    package: Some("@anthropic-ai/claude-code"),
    container_path: recipe::CLAUDE,
    container_method: "native",
    container_user: ExecUser::Agent,
    version_args: &["--version"],
    self_update: Some(&["update"]),
    self_install: Some("install"),
};

/// The Codex CLI.
pub const CODEX: Def = Def {
    tool: Tool::Codex,
    binary: "codex",
    cli: Cli::Codex,
    package: Some("@openai/codex"),
    container_path: recipe::CODEX,
    container_method: super::MAXHQ_METHOD,
    container_user: ExecUser::Root,
    version_args: &["--version"],
    // Codex's standalone install updates itself through `codex update`,
    // but only where its own launcher can find its home.
    self_update: Some(&["update"]),
    self_install: None,
};

/// The Cursor CLI. MaxHQ never updates it, and
/// containers keep the release `agent acp` was checked against.
pub const CURSOR: Def = Def {
    tool: Tool::Cursor,
    binary: "agent",
    cli: Cli::Cursor,
    package: None,
    container_path: recipe::CURSOR,
    container_method: "pinned",
    container_user: ExecUser::Agent,
    version_args: &["--version"],
    self_update: None,
    self_install: None,
};

impl Def {
    /// Whether MaxHQ ever updates it.
    pub fn updates(&self) -> bool {
        self.package.is_some()
    }

    /// Whether its own updater runs in a container workspace. MaxHQ's
    /// installer updates any other one it updates there.
    pub fn updates_itself_in_container(&self) -> bool {
        self.container_method == "native"
    }
}

/// The definition for `tool`.
pub fn def(tool: Tool) -> &'static Def {
    match tool {
        Tool::Claude => &CLAUDE,
        Tool::Codex => &CODEX,
        Tool::Cursor => &CURSOR,
    }
}

/// Every CLI MaxHQ knows.
pub const ALL: [&Def; 3] = [&CLAUDE, &CODEX, &CURSOR];

/// The Codex release containers keep, which the recipe checks for.
pub const CODEX_PINNED: &str = "0.164.0";

/// The JDK MaxHQ installs for the Android SDK when the device has none:
/// Eclipse Temurin, which publishes a SHA-256 for each build.
pub const JDK_VERSION: &str = "21.0.13+9";
const JDK_RELEASE: &str =
    "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13%2B9";
/// Temurin's builds of [`JDK_VERSION`]: target, file, SHA-256, size. The
/// Linux one is built for glibc.
const JDK_BUILDS: [(&str, &str, &str, u64); 4] = [
    (
        "aarch64-apple-darwin",
        "OpenJDK21U-jdk_aarch64_mac_hotspot_21.0.13_9.tar.gz",
        "bf036b35b071bfb2f54f2c0af8ee8d88afa95ee6eb3dce02c0f94cfc2524d04a",
        199_754_598,
    ),
    (
        "x86_64-apple-darwin",
        "OpenJDK21U-jdk_x64_mac_hotspot_21.0.13_9.tar.gz",
        "9aa1d1c17ae5467a022679e7e0af5c00797d94ac462ed1a46f4db07a8a34a6dd",
        193_957_782,
    ),
    (
        "x86_64-unknown-linux-musl",
        "OpenJDK21U-jdk_x64_linux_hotspot_21.0.13_9.tar.gz",
        "d7f5d5cf865a2902b70ff549b97586a7d3f234e016f041ab447ea740c7d66d1c",
        207_858_352,
    ),
    (
        "x86_64-pc-windows-msvc",
        "OpenJDK21U-jdk_x64_windows_hotspot_21.0.13_9.zip",
        "a4dbaa05fca4bd89d84584e58c459bd732efebb1722af80ab13c6516832004f9",
        205_421_281,
    ),
];

/// The Android SDK command-line tools MaxHQ installs, as Google numbers
/// the package.
///
/// 22.0 is the last release whose `sdkmanager` is Google's Java tool,
/// which shows each license and waits for an answer. From 23.0 on,
/// `sdkmanager` is a shell script that hands every command to Google's
/// Android CLI, which accepts the licenses without showing them, downloads
/// itself (about 340 MB) into `~/.android`, updates itself and sends usage
/// metrics. MaxHQ won't run that `sdkmanager` (see
/// [`android::install`](super::android::install)), so moving past 22.0
/// needs another way to show the licenses and record your answers first.
pub const ANDROID_TOOLS_VERSION: &str = "22.0";
const ANDROID_TOOLS_RELEASE: &str = "https://dl.google.com/android/repository";
/// Google's builds of [`ANDROID_TOOLS_VERSION`]: target, file, SHA-256,
/// size. Google lists a SHA-1 in its repository and the SHA-256 on its
/// download page.
const ANDROID_TOOLS_BUILDS: [(&str, &str, &str, u64); 4] = [
    (
        "aarch64-apple-darwin",
        "commandlinetools-mac_arm64-15859902_latest.zip",
        "835b62a26162b229b441d1f6d4680383815a270809eb33522c0d480fa5002c4e",
        156_083_281,
    ),
    (
        "x86_64-apple-darwin",
        "commandlinetools-mac_x86_64-15859902_latest.zip",
        "c5a6378ab5cf7e0d5701921405115befff13e9ff7417fb588389338f8bd050f3",
        156_281_494,
    ),
    (
        "x86_64-unknown-linux-musl",
        "commandlinetools-linux-15859902_latest.zip",
        "4e4c464f145a7512b57d088ac6c278c03c9eea610886b35a5e0804e74eedf583",
        181_833_628,
    ),
    (
        "x86_64-pc-windows-msvc",
        "commandlinetools-win-15859902_latest.zip",
        "90ae805d20434428bffcb699c290860f19bb5f66a67e6b330067e3de801fb04a",
        155_655_386,
    ),
];

/// Pinned archives at `release`, one per target.
fn pinned(release: &str, builds: &[(&str, &str, &str, u64)]) -> Source {
    Source::Archive {
        files: builds
            .iter()
            .map(|(target, file, sha256, size)| ArchiveFile {
                target: (*target).to_owned(),
                url: format!("{release}/{file}"),
                sha256: Some((*sha256).to_owned()),
                size: Some(*size),
            })
            .collect(),
        confirmed_unchecked: false,
    }
}

/// Where a tool's releases are published, for one installed from its
/// latest release.
pub fn feed(kind: &ToolKind) -> Option<Feed> {
    Some(match kind {
        ToolKind::Agent { tool: Tool::Codex } => Feed::GitHub {
            repo: "openai/codex",
            prefix: "rust-v",
            assets: &[
                "codex-{target}.tar.gz",
                "codex-code-mode-host-{target}.tar.gz",
            ],
        },
        ToolKind::Helper {
            tool: HelperTool::Node,
        } => Feed::Node,
        ToolKind::Helper {
            tool: HelperTool::Uv,
        } => Feed::GitHub {
            repo: "astral-sh/uv",
            prefix: "",
            assets: &["uv-{target}.tar.gz"],
        },
        ToolKind::Helper {
            tool: HelperTool::Gh,
        } => Feed::GitHub {
            repo: "cli/cli",
            prefix: "v",
            assets: &["gh_{version}_{gh}"],
        },
        _ => return None,
    })
}

/// How the installer puts `kind` in place, on the device or in a container
/// workspace, or `None` for a tool it can't install yet.
pub fn plan(kind: &ToolKind, workspace: bool) -> Option<InstallDef> {
    plan_on(std::env::consts::OS, kind, workspace)
}

/// [`plan`] for a device running `os`, as [`std::env::consts::OS`] names
/// it. A container workspace runs Linux whatever the device runs.
pub fn plan_on(os: &str, kind: &ToolKind, workspace: bool) -> Option<InstallDef> {
    let (binary, source) = if os == "windows" && !workspace {
        windows(kind)?
    } else {
        unix(kind, workspace)?
    };
    Some(InstallDef {
        kind: kind.clone(),
        binary: binary.map(str::to_owned),
        source,
    })
}

/// The command and the source of `kind` on Windows, from each vendor's
/// own installer.
fn windows(kind: &ToolKind) -> Option<(Option<&'static str>, Source)> {
    let script = |url: &str| Source::Script {
        url: url.to_owned(),
    };
    let winget = |id: &str| Source::Winget { id: id.to_owned() };
    Some(match kind {
        ToolKind::Agent { tool: Tool::Claude } => {
            (Some("claude"), script("https://claude.ai/install.ps1"))
        }
        ToolKind::Agent { tool: Tool::Cursor } => (
            Some("agent"),
            script("https://cursor.com/install?win32=true"),
        ),
        ToolKind::Agent { tool: Tool::Codex } => (
            Some("codex"),
            Source::NpmGlobal {
                package: CODEX.package?.to_owned(),
            },
        ),
        ToolKind::Helper {
            tool: HelperTool::Node,
        } => (Some("node"), winget("OpenJS.NodeJS.LTS")),
        ToolKind::Helper {
            tool: HelperTool::Uv,
        } => (Some("uv"), winget("astral-sh.uv")),
        ToolKind::Helper {
            tool: HelperTool::Gh,
        } => (Some("gh"), winget("GitHub.cli")),
        // Found by its Git Bash, where Git for Windows records it.
        ToolKind::Helper {
            tool: HelperTool::GitBash,
        } => (None, winget("Git.Git")),
        ToolKind::Helper {
            tool: HelperTool::Jdk,
        } => (None, pinned(JDK_RELEASE, &JDK_BUILDS)),
        ToolKind::Helper {
            tool: HelperTool::AndroidSdk,
        } => (None, pinned(ANDROID_TOOLS_RELEASE, &ANDROID_TOOLS_BUILDS)),
        _ => return None,
    })
}

/// The command and the source of `kind` on a Mac, a Linux device or in a
/// container workspace.
fn unix(kind: &ToolKind, workspace: bool) -> Option<(Option<&'static str>, Source)> {
    let latest = || Source::Archive {
        files: Vec::new(),
        confirmed_unchecked: false,
    };
    let (binary, source) = match kind {
        ToolKind::Agent { tool: Tool::Claude } => (
            Some("claude"),
            Source::Script {
                url: "https://claude.ai/install.sh".to_owned(),
            },
        ),
        ToolKind::Agent { tool: Tool::Codex } if workspace => (
            Some("codex"),
            Source::Archive {
                files: CODEX_BUILDS
                    .iter()
                    .flat_map(|build| {
                        [
                            ("codex", build.sha256),
                            ("codex-code-mode-host", build.host_sha256),
                        ]
                        .map(|(name, sha256)| ArchiveFile {
                            target: build.target.to_owned(),
                            url: format!("{CODEX_RELEASE}/{name}-{}.tar.gz", build.target),
                            sha256: Some(sha256.to_owned()),
                            size: None,
                        })
                    })
                    .collect(),
                confirmed_unchecked: false,
            },
        ),
        ToolKind::Agent { tool: Tool::Codex } => (Some("codex"), latest()),
        // Cursor publishes no checksums for its CLI's packages. The
        // workspace one is the pinned release `agent acp` was checked
        // against, from Cursor's own downloads.
        ToolKind::Agent { tool: Tool::Cursor } if workspace => (
            Some("cursor-agent"),
            Source::Archive {
                files: [
                    ("x86_64-unknown-linux-musl", "x64"),
                    ("aarch64-unknown-linux-musl", "arm64"),
                ]
                .map(|(target, arch)| ArchiveFile {
                    target: target.to_owned(),
                    url: format!(
                        "{CURSOR_DOWNLOADS}/{CURSOR_VERSION}/linux/{arch}/agent-cli-package.tar.gz"
                    ),
                    sha256: None,
                    size: None,
                })
                .to_vec(),
                confirmed_unchecked: true,
            },
        ),
        ToolKind::Agent { tool: Tool::Cursor } => (
            Some("agent"),
            Source::Script {
                url: "https://cursor.com/install".to_owned(),
            },
        ),
        ToolKind::Helper {
            tool: HelperTool::Node,
        } => (None, latest()),
        ToolKind::Helper {
            tool: HelperTool::Uv,
        } => (Some("uv"), latest()),
        ToolKind::Helper {
            tool: HelperTool::Gh,
        } => (Some("gh"), latest()),
        // Neither gets a link on PATH: the Android SDK's own steps run
        // them from their folders.
        ToolKind::Helper {
            tool: HelperTool::Jdk,
        } if !workspace => (None, pinned(JDK_RELEASE, &JDK_BUILDS)),
        ToolKind::Helper {
            tool: HelperTool::AndroidSdk,
        } if !workspace => (None, pinned(ANDROID_TOOLS_RELEASE, &ANDROID_TOOLS_BUILDS)),
        _ => return None,
    };
    Some((binary, source))
}

/// [`plan`] for `version`. The files a plan pins are one release's, so any
/// other version comes from the tool's own releases, and one of a tool
/// whose releases MaxHQ doesn't read can't be installed.
pub fn plan_at(kind: &ToolKind, workspace: bool, version: Option<&str>) -> Option<InstallDef> {
    let plan = plan(kind, workspace)?;
    match (version, pin(kind, workspace)) {
        (Some(version), Some(pin)) if version != pin => {
            feed(kind)?;
            Some(InstallDef {
                source: Source::Archive {
                    files: Vec::new(),
                    confirmed_unchecked: false,
                },
                ..plan
            })
        }
        _ => Some(plan),
    }
}

/// The version a tool is pinned to, where [`plan`] pins one.
pub fn pin(kind: &ToolKind, workspace: bool) -> Option<&'static str> {
    match kind {
        ToolKind::Agent { tool: Tool::Codex } if workspace => Some(CODEX_PINNED),
        ToolKind::Agent { tool: Tool::Cursor } if workspace => Some(CURSOR_VERSION),
        ToolKind::Helper {
            tool: HelperTool::Jdk,
        } => Some(JDK_VERSION),
        ToolKind::Helper {
            tool: HelperTool::AndroidSdk,
        } => Some(ANDROID_TOOLS_VERSION),
        _ => None,
    }
}

/// The version a `--version` line gives, as in `2.1.211 (Claude Code)` or
/// `codex-cli 0.164.0`: the first word that reads as a version.
pub fn version_of(stdout: &str) -> Option<Version> {
    stdout
        .lines()
        .next()?
        .split_whitespace()
        .find_map(Version::parse)
}

/// [`version_of`] as text, without any leading `v`.
pub fn version_text(stdout: &str) -> Option<String> {
    let line = stdout.lines().next()?;
    line.split_whitespace()
        .find(|word| Version::parse(word).is_some())
        .map(|word| word.trim_start_matches('v').to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_each_cli_s_version_line() {
        assert_eq!(
            version_text("2.1.211 (Claude Code)\n").as_deref(),
            Some("2.1.211")
        );
        assert_eq!(
            version_text("codex-cli 0.164.0\n").as_deref(),
            Some("0.164.0")
        );
        assert_eq!(version_of("codex-cli 0.164.0").map(|v| v.minor), Some(164));
        let cursor = version_of("2026.10.22-27dcf5f\n").unwrap();
        assert_eq!((cursor.major, cursor.minor, cursor.patch), (2026, 10, 22));
        assert_eq!(version_text("command not found"), None);
    }

    #[test]
    fn plans_cover_the_clis_and_the_helpers() {
        for def in ALL {
            let kind = ToolKind::Agent { tool: def.tool };
            for workspace in [false, true] {
                let plan = plan(&kind, workspace).unwrap();
                assert!(plan.binary.is_some());
            }
        }
        for tool in [HelperTool::Node, HelperTool::Uv, HelperTool::Gh] {
            let kind = ToolKind::Helper { tool };
            assert!(plan(&kind, false).is_some());
            assert!(feed(&kind).is_some());
        }
        assert!(plan(
            &ToolKind::Helper {
                tool: HelperTool::AgentDevice
            },
            false
        )
        .is_none());
        for tool in [HelperTool::AndroidSdk, HelperTool::Jdk] {
            let kind = ToolKind::Helper { tool };
            assert!(plan(&kind, true).is_none());
            let Some(Source::Archive { files, .. }) = plan(&kind, false).map(|plan| plan.source)
            else {
                panic!("{kind:?} is an archive");
            };
            let targets: Vec<&str> = files.iter().map(|file| file.target.as_str()).collect();
            assert_eq!(
                targets,
                [
                    "aarch64-apple-darwin",
                    "x86_64-apple-darwin",
                    "x86_64-unknown-linux-musl",
                    "x86_64-pc-windows-msvc"
                ]
            );
            assert!(files
                .iter()
                .all(|file| file.sha256.as_ref().is_some_and(|sum| sum.len() == 64)));
            assert!(pin(&kind, false).is_some());
        }
        let codex = ToolKind::Agent { tool: Tool::Codex };
        let Some(Source::Archive { files, .. }) = plan(&codex, true).map(|plan| plan.source) else {
            panic!("Codex's workspace plan is an archive");
        };
        assert!(files.iter().all(|file| file.sha256.is_some()));
        assert_eq!(pin(&codex, true), Some(CODEX_PINNED));
        assert_eq!(pin(&codex, false), None);
        assert_eq!(
            CODEX_PINNED,
            format!(
                "{}.{}.{}",
                crate::recipe::steps::CODEX_MIN.major,
                crate::recipe::steps::CODEX_MIN.minor,
                crate::recipe::steps::CODEX_MIN.patch
            )
        );
        assert_eq!(def(Tool::Codex).package, Some("@openai/codex"));
        assert!(!def(Tool::Cursor).updates());
        assert!(def(Tool::Cursor).self_update.is_none());
        assert!(def(Tool::Claude).updates_itself_in_container());
        assert!(!def(Tool::Codex).updates_itself_in_container());
        assert!(!def(Tool::Cursor).updates_itself_in_container());
    }

    #[test]
    fn another_version_never_takes_the_pinned_files() {
        let files = |kind: &ToolKind, version: Option<&str>| {
            plan_at(kind, true, version).map(|plan| match plan.source {
                Source::Archive { files, .. } => files.len(),
                other => panic!("{kind:?} is an archive, not {other:?}"),
            })
        };
        let codex = ToolKind::Agent { tool: Tool::Codex };
        let pinned = files(&codex, None).unwrap();
        assert!(pinned > 0);
        assert_eq!(files(&codex, Some(CODEX_PINNED)), Some(pinned));
        // Its files and their checksums come from the release itself.
        assert_eq!(files(&codex, Some("0.180.0")), Some(0));
        // Cursor's releases aren't read, so only the pinned one installs.
        let cursor = ToolKind::Agent { tool: Tool::Cursor };
        assert_eq!(files(&cursor, Some("2026.12.01-aaaaaaa")), None);
        assert!(files(&cursor, Some(CURSOR_VERSION)).is_some());
        // Nothing is pinned on the device itself.
        let version = Some("0.180.0");
        assert_eq!(plan_at(&codex, false, version), plan(&codex, false));
    }

    fn source(os: &str, kind: &ToolKind, workspace: bool) -> Option<(Option<String>, Source)> {
        plan_on(os, kind, workspace).map(|plan| (plan.binary, plan.source))
    }

    #[test]
    fn windows_takes_each_vendor_s_own_installer() {
        let agent = |tool| ToolKind::Agent { tool };
        let helper = |tool| ToolKind::Helper { tool };
        let script = |url: &str| Source::Script {
            url: url.to_owned(),
        };
        let winget = |id: &str| Source::Winget { id: id.to_owned() };
        let cases = [
            (
                agent(Tool::Claude),
                "claude",
                script("https://claude.ai/install.ps1"),
            ),
            (
                agent(Tool::Cursor),
                "agent",
                script("https://cursor.com/install?win32=true"),
            ),
            (
                agent(Tool::Codex),
                "codex",
                Source::NpmGlobal {
                    package: "@openai/codex".to_owned(),
                },
            ),
            (
                helper(HelperTool::Node),
                "node",
                winget("OpenJS.NodeJS.LTS"),
            ),
            (helper(HelperTool::Uv), "uv", winget("astral-sh.uv")),
            (helper(HelperTool::Gh), "gh", winget("GitHub.cli")),
        ];
        for (kind, binary, want) in cases {
            let (got_binary, got) = source("windows", &kind, false).unwrap();
            assert_eq!(got_binary.as_deref(), Some(binary), "{kind:?}");
            assert_eq!(got, want, "{kind:?}");
        }
        assert_eq!(
            source("windows", &helper(HelperTool::GitBash), false),
            Some((None, winget("Git.Git")))
        );
        // A workspace runs Linux on any device.
        for os in ["windows", "macos", "linux"] {
            assert_eq!(
                source(os, &agent(Tool::Claude), true).map(|(_, source)| source),
                Some(script("https://claude.ai/install.sh"))
            );
            assert!(source(os, &helper(HelperTool::GitBash), true).is_none());
        }
    }

    #[test]
    fn unix_devices_keep_their_installers() {
        let helper = |tool| ToolKind::Helper { tool };
        for os in ["macos", "linux"] {
            let claude = source(os, &ToolKind::Agent { tool: Tool::Claude }, false);
            assert_eq!(
                claude,
                Some((
                    Some("claude".to_owned()),
                    Source::Script {
                        url: "https://claude.ai/install.sh".to_owned()
                    }
                ))
            );
            let Some((_, Source::Archive { files, .. })) =
                source(os, &ToolKind::Agent { tool: Tool::Codex }, false)
            else {
                panic!("Codex on {os} is its latest release");
            };
            assert!(files.is_empty());
            assert!(source(os, &helper(HelperTool::GitBash), false).is_none());
        }
    }

    #[test]
    fn the_android_tables_are_the_same_on_every_os() {
        for tool in [HelperTool::AndroidSdk, HelperTool::Jdk] {
            let kind = ToolKind::Helper { tool };
            let mac = source("macos", &kind, false).unwrap();
            for os in ["linux", "windows"] {
                assert_eq!(source(os, &kind, false).unwrap(), mac, "{kind:?} on {os}");
            }
            let Source::Archive { files, .. } = mac.1 else {
                panic!("{kind:?} is an archive");
            };
            for target in ["x86_64-unknown-linux-musl", "x86_64-pc-windows-msvc"] {
                let file = files.iter().find(|file| file.target == target).unwrap();
                assert!(file.url.starts_with("https://"));
                assert!(file.size.is_some_and(|size| size > 100_000_000));
            }
        }
    }
}
