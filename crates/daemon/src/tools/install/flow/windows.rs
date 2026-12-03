// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The installs a Windows device makes in PowerShell: a tool's own
//! PowerShell installer, a winget package and a global npm package. Each
//! goes where its vendor puts it, so MaxHQ keeps a record in the tool's
//! folder instead of the files: `script` and `links` for a tool's own
//! installer, as on Unix, and `vendor` for winget and npm, which also says
//! how to remove it. Each script finds a program the way you would: on
//! `PATH` as it now stands, then in the folders its installer uses.

use maxhq_protocol::state::{HelperTool, ToolKind, ToolPhase};

use super::super::scripts::FINISH;
use super::super::{Error, InstallError, Installed, Spot};
use super::{Job, SCRIPT_MOST};
use crate::drive::programs::{Cli, WindowsFolders};
use crate::recipe::{ExecError, ExecOutput};

/// Why an npm or Python package can't go in MaxHQ's own folder here.
pub(super) const NO_PACKAGES: &str =
    "MaxHQ can't install npm or Python packages into its own folder on Windows yet.";

/// Why winget can't be used.
const NO_WINGET: &str = "winget isn't on this device. Install App Installer from the \
                         Microsoft Store, then try again.";

/// Puts `PATH` as the system and you now set it ahead of the one maxd
/// started with, since an installer changes it after, and finds a program
/// on it or in `$folders`, a `;` list.
const FIND: &str = r#"function Update-Path {
  $env:Path = @(
    [Environment]::GetEnvironmentVariable('Path', 'Machine'),
    [Environment]::GetEnvironmentVariable('Path', 'User'),
    $env:Path
  ) -join ';'
}
function Find-Tool([string]$Name) {
  if (-not $Name) { return $null }
  $found = Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue |
    Where-Object { $_.Extension -in '.exe', '.cmd', '.bat', '.com' } |
    Select-Object -First 1
  if ($found) { return $found.Source }
  foreach ($dir in ($folders -split ';')) {
    if (-not $dir) { continue }
    foreach ($ext in '.exe', '.cmd') {
      $path = Join-Path $dir ($Name + $ext)
      if (Test-Path -LiteralPath $path -PathType Leaf) { return $path }
    }
  }
  return $null
}
function Send-Err { process { [Console]::Error.WriteLine("$_") } }
Update-Path
"#;

/// Prints where `$name` is, if anywhere.
const WHERE: &str = r#"$path = Find-Tool $name
if ($path) { $path }
"#;

/// Runs a tool's own installer, saved at `$script`, from your home, with
/// `$version` when there is one. A script block runs it as the vendor's
/// `irm | iex` line would, so the execution policy doesn't stop it.
const RUN: &str = r#"Set-Location -LiteralPath $HOME
$block = [scriptblock]::Create([IO.File]::ReadAllText($script))
if ($version) { & $block $version } else { & $block }
exit 0
"#;

/// Finds winget, or exits 6.
const WINGET: &str = r#"$winget = Find-Tool 'winget'
if (-not $winget) {
  $apps = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\winget.exe'
  if (Test-Path -LiteralPath $apps) { $winget = $apps } else { exit 6 }
}
"#;

/// Installs or upgrades the winget package `$id`, at `$version` when there
/// is one, and prints where `$binary` is. It exits 5 when `$check` is
/// there already, and 8 when `$binary` isn't there after.
const WINGET_INSTALL: &str = r#"if (Find-Tool $check) { exit 5 }
$words = @('install', '--id', $id, '--exact', '--source', 'winget', '--silent',
  '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity')
if ($version) { $words += @('--version', $version) }
& $winget @words 2>&1 | Send-Err
$code = $LASTEXITCODE
# Installed, or already installed with no newer version.
if ($code -notin 0, -1978335189, -1978335135) {
  [Console]::Error.WriteLine("winget exited with $code")
  exit 1
}
Update-Path
if ($binary) {
  $path = Find-Tool $binary
  if (-not $path) { exit 8 }
  $path
}
"#;

/// Uninstalls the winget package `$id`. One that's gone already is fine.
const WINGET_REMOVE: &str = r#"& $winget uninstall --id $id --exact --source winget --silent --disable-interactivity --accept-source-agreements 2>&1 | Send-Err
$code = $LASTEXITCODE
if ($code -notin 0, -1978335212) {
  [Console]::Error.WriteLine("winget exited with $code")
  exit 1
}
"#;

/// Finds npm, or exits 7. `npm.ps1` is passed over, as the execution
/// policy may stop it.
const NPM: &str = r#"$npm = Find-Tool 'npm'
if (-not $npm) { exit 7 }
"#;

/// Installs the npm package `$package` for the system's Node, at
/// `$version` or the latest, and prints where `$binary` is. It exits 5
/// when `$check` is there already, and 8 when `$binary` isn't there after.
const NPM_INSTALL: &str = r#"if (Find-Tool $check) { exit 5 }
$spec = if ($version) { "$package@$version" } else { "$package@latest" }
& $npm install -g --no-audit --no-fund --no-update-notifier $spec 2>&1 | Send-Err
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine("npm exited with $LASTEXITCODE")
  exit 1
}
$prefix = & $npm prefix -g 2>$null | Select-Object -First 1
$path = $null
if ($prefix) { $path = Join-Path $prefix.Trim() "$binary.cmd" }
if (-not ($path -and (Test-Path -LiteralPath $path -PathType Leaf))) {
  Update-Path
  $path = Find-Tool $binary
}
if (-not $path) { exit 8 }
$path
"#;

/// Uninstalls the global npm package `$package`.
const NPM_REMOVE: &str = r#"& $npm uninstall -g $package 2>&1 | Send-Err
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine("npm exited with $LASTEXITCODE")
  exit 1
}
"#;

/// Where a tool installed in PowerShell comes from.
#[derive(Clone, Copy, Debug)]
pub(super) enum Package<'a> {
    /// A winget package's id.
    Winget(&'a str),
    /// An npm package's name.
    Npm(&'a str),
}

impl Package<'_> {
    fn word(self) -> &'static str {
        match self {
            Self::Winget(_) => "winget",
            Self::Npm(_) => "npm",
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Winget(_) => "id",
            Self::Npm(_) => "package",
        }
    }

    fn value(&self) -> &str {
        match self {
            Self::Winget(value) | Self::Npm(value) => value,
        }
    }

    /// The script that installs, after [`FIND`].
    fn install(self) -> String {
        match self {
            Self::Winget(_) => format!("{WINGET}{WINGET_INSTALL}"),
            Self::Npm(_) => format!("{NPM}{NPM_INSTALL}"),
        }
    }

    /// The script that removes, after [`FIND`].
    fn remove(self) -> String {
        match self {
            Self::Winget(_) => format!("{WINGET}{WINGET_REMOVE}"),
            Self::Npm(_) => format!("{NPM}{NPM_REMOVE}"),
        }
    }
}

/// The `vendor` record of a tool winget or npm installed for MaxHQ.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Vendored {
    /// The version installed.
    pub version: String,
    /// The program, as `--version` ran it.
    pub path: String,
    /// `winget` or `npm`.
    pub source: String,
    /// The winget id or npm package.
    pub id: String,
}

impl Vendored {
    /// The record in `text`, if it's whole.
    pub fn read(text: &str) -> Option<Self> {
        let mut version = None;
        let mut path = None;
        let mut source = None;
        for line in text.lines() {
            let line = line.trim_end_matches('\r');
            if let Some(value) = line.strip_prefix("version ") {
                version = Some(value.to_owned());
            } else if let Some(value) = line.strip_prefix("path ") {
                path = Some(value.to_owned());
            } else if let Some(value) = line.strip_prefix("source ") {
                source = value.split_once(' ');
            }
        }
        let (source, id) = source?;
        Some(Self {
            version: version?,
            path: path?,
            source: source.to_owned(),
            id: id.to_owned(),
        })
    }

    /// The record as text.
    pub fn text(&self) -> String {
        format!(
            "version {}\npath {}\nsource {} {}\n",
            self.version, self.path, self.source, self.id
        )
    }

    fn package(&self) -> Option<Package<'_>> {
        match self.source.as_str() {
            "winget" => Some(Package::Winget(&self.id)),
            "npm" => Some(Package::Npm(&self.id)),
            _ => None,
        }
    }
}

/// Runs a tool's vendor uninstall, when winget or npm installed it for
/// MaxHQ. Anything else, and anywhere but Windows, has none.
pub(super) async fn uninstall(spot: &Spot<'_>, name: &str, dir: &str) -> Result<(), Error> {
    if !spot.layout.windows() {
        return Ok(());
    }
    let Some(text) = spot.exec.read(&format!("{dir}/vendor")).await? else {
        return Ok(());
    };
    let Some(record) = Vendored::read(&String::from_utf8_lossy(&text)) else {
        return Ok(());
    };
    let Some(from) = record.package() else {
        return Ok(());
    };
    let script = format!("{FIND}{}", from.remove());
    let output = spot
        .powershell(&script, &[(from.name(), from.value()), ("folders", "")])
        .await?;
    answer(&output, name, "remove")
}

/// What a PowerShell step's exit says.
fn answer(output: &ExecOutput, name: &str, step: &str) -> Result<(), Error> {
    let refuse = |why: String| Err(Error::Install(InstallError::Failed(why)));
    match output.status {
        0 => Ok(()),
        5 => refuse(format!(
            "{name} is already installed here, and MaxHQ leaves yours alone."
        )),
        6 => refuse(NO_WINGET.to_owned()),
        7 => refuse(format!(
            "{name} installs with npm, and Node isn't on this device. Install Node first."
        )),
        8 => refuse(format!(
            "{name}'s installer finished, but MaxHQ can't find it."
        )),
        _ => Err(Error::Exec(ExecError::failed(
            &["powershell", step],
            output,
        ))),
    }
}

/// The last line `output` printed, if any.
fn printed(output: &ExecOutput) -> Option<String> {
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .map(str::to_owned)
}

impl Job<'_> {
    /// Whether this is Git for Windows, which is found by its Git Bash.
    fn git_bash(&self) -> bool {
        self.def.kind
            == (ToolKind::Helper {
                tool: HelperTool::GitBash,
            })
    }

    /// The folders `PATH` may miss that this tool's installer uses, as a
    /// `;` list.
    fn folders(&self) -> String {
        let cli = match self.def.kind {
            ToolKind::Agent { tool } => crate::tools::defs::def(tool).cli,
            _ => Cli::Other,
        };
        let folders: Vec<String> = WindowsFolders::current()
            .of(cli)
            .iter()
            .map(|dir| dir.to_string_lossy().into_owned())
            .collect();
        folders.join(";")
    }

    /// Where `binary` is, on `PATH` or in the installer's folders.
    async fn find(&self, binary: &str) -> Result<Option<String>, Error> {
        let script = format!("{FIND}{WHERE}");
        let folders = self.folders();
        let vars = [("name", binary), ("folders", folders.as_str())];
        let output = self.spot.powershell(&script, &vars).await?;
        answer(&output, self.name, "find")?;
        Ok(printed(&output))
    }

    /// What the program at `path` reports, when it runs. Git Bash's own
    /// version is bash's, so Git's beside it answers for Git for Windows.
    async fn probe(&self, path: &str) -> Result<Option<Installed>, Error> {
        let asked = if self.git_bash() {
            match path.rfind(['\\', '/']) {
                Some(at) => format!("{}git.exe", &path[..=at]),
                None => "git.exe".to_owned(),
            }
        } else {
            path.to_owned()
        };
        let Some(mut installed) = self.ran(&asked).await? else {
            return Ok(None);
        };
        installed.path = path.to_owned();
        Ok(Some(installed))
    }

    /// A tool's own PowerShell installer: Claude Code's or Cursor's. As on
    /// Unix it's recorded in `script` and `links`, and the tool updates
    /// itself after.
    pub(super) async fn windows_script(
        &self,
        url: &str,
        version: Option<&str>,
    ) -> Result<Installed, Error> {
        let spot = self.spot;
        let binary = self.binary(None);
        let recorded = spot.exec.read(&format!("{}/script", self.dir)).await?;
        let found = self.find(&binary).await?;
        if let Some(recorded) = &recorded {
            let recorded = String::from_utf8_lossy(recorded).trim().to_owned();
            if version.is_none_or(|version| version == recorded)
                && let Some(found) = &found
                && let Some(installed) = self.ran(found).await?
            {
                return Ok(installed);
            }
        } else if found.is_some() && !spot.layout.replace_links {
            return Err(Error::Install(InstallError::Failed(format!(
                "{} is already installed here, and MaxHQ leaves yours alone.",
                self.name
            ))));
        }
        let staging = self.stage().await?;
        let installed = self
            .staged(&staging, async {
                let path = format!("{}/{staging}/dl/install.ps1", self.dir);
                self.say(ToolPhase::Downloading, "Downloading");
                let quiet = |_: u64, _: Option<u64>| {};
                spot.download(url, &path, Some(SCRIPT_MOST), &quiet).await?;
                self.say(ToolPhase::Installing, "Installing");
                let vars = [
                    ("script", path.as_str()),
                    ("version", version.unwrap_or("")),
                ];
                let output = spot.powershell(RUN, &vars).await?;
                answer(&output, self.name, "installer")?;
                let Some(found) = self.find(&binary).await? else {
                    return Err(Error::Install(InstallError::Failed(format!(
                        "{}'s installer finished, but MaxHQ can't find {binary}.",
                        self.name
                    ))));
                };
                self.ran(&found).await?.ok_or_else(|| {
                    Error::Install(InstallError::Failed(format!(
                        "{}'s installer finished, but {found} doesn't run.",
                        self.name
                    )))
                })
            })
            .await?;
        self.say(ToolPhase::Linking, "Linking");
        spot.sh_ok(FINISH, &[self.dir, &installed.version, &installed.path])
            .await?;
        Ok(installed)
    }

    /// A winget or global npm package. Without a version it installs the
    /// latest, which upgrades one MaxHQ installed before.
    pub(super) async fn vendor(
        &self,
        from: Package<'_>,
        version: Option<&str>,
    ) -> Result<Installed, Error> {
        let spot = self.spot;
        if !spot.layout.windows() {
            return Err(Error::Install(InstallError::Failed(format!(
                "MaxHQ installs {} with {} only on Windows.",
                self.name,
                from.word()
            ))));
        }
        let record_path = format!("{}/vendor", self.dir);
        let record = spot
            .exec
            .read(&record_path)
            .await?
            .and_then(|text| Vendored::read(&String::from_utf8_lossy(&text)));
        if let (Some(record), Some(version)) = (&record, version)
            && record.version == version
            && let Some(installed) = self.probe(&record.path).await?
        {
            return Ok(installed);
        }
        let git_bash = self.git_bash();
        if record.is_none() && git_bash && maxhq_os::git_bash::find().is_some() {
            return Err(Error::Install(InstallError::Failed(format!(
                "{} is already installed here, and MaxHQ leaves yours alone.",
                self.name
            ))));
        }
        // Git Bash is found where Git for Windows records it, not on PATH.
        let binary = if git_bash {
            String::new()
        } else {
            self.binary(match from {
                Package::Npm(package) => Some(package),
                Package::Winget(_) => None,
            })
        };
        let check = if record.is_none() {
            binary.as_str()
        } else {
            ""
        };
        let folders = self.folders();
        let vars = [
            (from.name(), from.value()),
            ("version", version.unwrap_or("")),
            ("binary", binary.as_str()),
            ("check", check),
            ("folders", folders.as_str()),
        ];
        self.say(ToolPhase::Installing, "Installing");
        let script = format!("{FIND}{}", from.install());
        let output = spot.powershell(&script, &vars).await?;
        answer(&output, self.name, "install")?;
        let path = if git_bash {
            maxhq_os::git_bash::find().map(|path| path.to_string_lossy().into_owned())
        } else {
            printed(&output)
        };
        let Some(path) = path else {
            return Err(Error::Install(InstallError::Failed(format!(
                "{}'s installer finished, but MaxHQ can't find it.",
                self.name
            ))));
        };
        let installed = self.probe(&path).await?.ok_or_else(|| {
            Error::Install(InstallError::Failed(format!(
                "{}'s installer finished, but {path} doesn't run.",
                self.name
            )))
        })?;
        let record = Vendored {
            version: installed.version.clone(),
            path: installed.path.clone(),
            source: from.word().to_owned(),
            id: from.value().to_owned(),
        };
        spot.exec
            .write(
                &record_path,
                record.text().as_bytes(),
                0o644,
                spot.layout.user,
            )
            .await?;
        Ok(installed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn output(status: i32, stdout: &str) -> ExecOutput {
        ExecOutput {
            status,
            stdout: stdout.as_bytes().to_vec(),
            stderr: b"winget exited with 1".to_vec(),
        }
    }

    fn refusal(result: Result<(), Error>) -> String {
        match result {
            Err(Error::Install(InstallError::Failed(why))) => why,
            other => panic!("not a refusal: {other:?}"),
        }
    }

    #[test]
    fn a_vendor_record_reads_back_what_it_wrote() {
        let record = Vendored {
            version: "2.62.0".to_owned(),
            path: "C:\\Program Files\\GitHub CLI\\gh.exe".to_owned(),
            source: "winget".to_owned(),
            id: "GitHub.cli".to_owned(),
        };
        assert_eq!(Vendored::read(&record.text()), Some(record.clone()));
        let crlf = record.text().replace('\n', "\r\n");
        assert_eq!(Vendored::read(&crlf), Some(record));
        assert_eq!(Vendored::read("version 1\npath C:\\gh.exe\n"), None);
        assert_eq!(
            Vendored::read("version 1\nsource winget GitHub.cli\n"),
            None
        );
    }

    #[test]
    fn a_record_names_the_uninstaller_it_needs() {
        let record = |source: &str| Vendored {
            version: "1".to_owned(),
            path: "x".to_owned(),
            source: source.to_owned(),
            id: "@openai/codex".to_owned(),
        };
        assert!(matches!(
            record("npm").package(),
            Some(Package::Npm("@openai/codex"))
        ));
        assert!(matches!(
            record("winget").package(),
            Some(Package::Winget("@openai/codex"))
        ));
        assert!(record("choco").package().is_none());
    }

    #[test]
    fn each_exit_says_why_in_words() {
        assert!(answer(&output(0, ""), "gh", "install").is_ok());
        assert!(refusal(answer(&output(5, ""), "gh", "install")).contains("already installed"));
        assert_eq!(refusal(answer(&output(6, ""), "gh", "install")), NO_WINGET);
        assert!(refusal(answer(&output(7, ""), "Codex", "install")).contains("Install Node first"));
        assert!(refusal(answer(&output(8, ""), "gh", "install")).contains("can't find it"));
        assert!(matches!(
            answer(&output(1, ""), "gh", "install"),
            Err(Error::Exec(ExecError::Failed { status: 1, .. }))
        ));
    }

    #[test]
    fn the_last_line_printed_is_the_program() {
        assert_eq!(
            printed(&output(0, "Found it\r\nC:\\tools\\gh.exe\r\n\r\n")).as_deref(),
            Some("C:\\tools\\gh.exe")
        );
        assert_eq!(printed(&output(0, " \n")), None);
    }

    #[test]
    fn a_program_runs_as_its_command_with_windows_extensions() {
        assert!(super::super::runs_as("bin/uv", "bin/uv", false));
        assert!(super::super::runs_as("bin/uv.exe", "bin/uv", true));
        assert!(super::super::runs_as("gh.CMD", "gh", true));
        assert!(!super::super::runs_as("bin/uv.exe", "bin/uv", false));
        assert!(!super::super::runs_as("uv.dll", "uv", true));
        assert!(!super::super::runs_as("uvx.exe", "uv", true));
    }
}
