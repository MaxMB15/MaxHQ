// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The caps on what all agents use together, on Linux: one cgroup in
//! `maxd`'s service holds every agent's processes, with `cpu.max` for the
//! cores and `memory.high` for the memory.
//!
//! That needs the service's cgroup delegated to `maxd`, with `maxd` itself
//! in a subgroup of its own, since cgroup v2 hands controllers only to a
//! cgroup with no processes of its own. In systemd that's
//! `Delegate=cpu memory` and `DelegateSubgroup=maxd`. A stop or restart of
//! the service would also end every process in it, the agents' CLIs too,
//! so the service needs `KillMode=process` as well. Without all three the
//! caps don't apply, and no process moves.

use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use maxhq_core::bounded;
use tracing::warn;

use crate::host::system::cpu_max;
use crate::workspace::caps::CGROUP_ROOT;

/// The answer when `maxd` can't make its own cgroups.
pub const DELEGATION: &str = "maxd's service needs cgroup delegation.";
/// The answer for a core cap off Linux.
pub const ONLY_LINUX: &str = "Only Linux can cap agents' cores.";

/// The agents' cgroup, in `maxd`'s service.
const AGENTS: &str = "agents";
/// The subgroup `maxd` runs in, as `DelegateSubgroup=` names it.
const SUBGROUP: &str = "maxd";

/// How long systemd has to answer, which it's slow to do while the device
/// starts.
const SYSTEMD_WITHIN: Duration = Duration::from_secs(30);

/// The most `systemctl` may print, where one word is expected.
const SYSTEMD_BYTES: usize = 4096;

/// Whether a stop of `maxd`'s service leaves the agents running, or why
/// not.
type Survives = Result<(), String>;

/// The caps as applied, and the processes moved under them.
pub struct Cgroup {
    /// Where cgroup v2 is mounted.
    root: PathBuf,
    /// `maxd`'s cgroup when it started, as `/proc/self/cgroup` names it.
    own: Option<String>,
    /// Asks systemd about a service, the user's when true.
    ask: fn(&str, bool) -> Survives,
    /// Systemd's answer, empty until it comes, or none before it's asked.
    survives: Option<Arc<OnceLock<Survives>>>,
    /// The caps last written.
    applied: Option<(Option<u16>, Option<u64>)>,
    /// The processes moved in, by ID and start.
    adopted: HashSet<(u32, u64)>,
    /// Why the caps last failed, which is logged once until it changes.
    failed: Option<String>,
}

impl Default for Cgroup {
    fn default() -> Self {
        let own = std::fs::read_to_string("/proc/self/cgroup")
            .ok()
            .and_then(|text| own_cgroup(&text));
        Self::at(PathBuf::from(CGROUP_ROOT), own)
    }
}

impl Cgroup {
    fn at(root: PathBuf, own: Option<String>) -> Self {
        Self {
            root,
            own,
            ask: kill_mode_spares_agents,
            survives: None,
            applied: None,
            adopted: HashSet::new(),
            failed: None,
        }
    }

    /// Caps the agents at `cores` and `memory` bytes, and moves `pids`, by
    /// ID and start, into their cgroup. Says why it can't when it can't.
    /// No caps leaves every process where it is. The first caps wait for
    /// systemd's answer, so they go on with a later call.
    pub fn apply(
        &mut self,
        cores: Option<u16>,
        memory: Option<u64>,
        pids: &[(u32, u64)],
    ) -> Result<(), String> {
        if !cfg!(target_os = "linux") {
            // The memory cap holds through what `maxd` does itself.
            return match cores {
                Some(_) => Err(ONLY_LINUX.into()),
                None => Ok(()),
            };
        }
        self.apply_on_linux(cores, memory, pids)
    }

    fn apply_on_linux(
        &mut self,
        cores: Option<u16>,
        memory: Option<u64>,
        pids: &[(u32, u64)],
    ) -> Result<(), String> {
        let capped = cores.is_some() || memory.is_some();
        let survives = if capped {
            self.survives()
        } else {
            Some(Ok(()))
        };
        let Some(survives) = survives else {
            return Ok(());
        };
        let result = survives.and_then(|()| self.apply_here(cores, memory, pids));
        if let Err(err) = &result
            && self.failed.as_ref() != Some(err)
        {
            warn!(%err, "couldn't cap the agents' cgroup");
        }
        self.failed = result.as_ref().err().cloned();
        result.map_err(|_| DELEGATION.to_owned())
    }

    /// What systemd says about a stop of `maxd`'s service, or none until it
    /// has. It's asked once, on a thread of its own: the session manager
    /// applies the caps, and a systemd that hangs would stop every agent's
    /// messages with it.
    fn survives(&mut self) -> Option<Survives> {
        if let Some(answer) = &self.survives {
            return answer.get().cloned();
        }
        let answer = Arc::new(OnceLock::new());
        self.survives = Some(answer.clone());
        match self.service() {
            Ok((unit, user)) => {
                let ask = self.ask;
                std::thread::spawn(move || answer.set(ask(&unit, user)));
                None
            }
            Err(err) => Some(answer.get_or_init(|| Err(err)).clone()),
        }
    }

    /// The service `maxd` runs in, and whether it's the user's.
    fn service(&self) -> Result<(String, bool), String> {
        let own = self.own.as_deref().ok_or("maxd's cgroup isn't known")?;
        let base = base_of(own)?;
        let unit = base.rsplit('/').next().unwrap_or_default();
        if !unit.ends_with(".service") {
            return Err(format!("maxd runs in {own}, not in a service"));
        }
        Ok((unit.to_owned(), base.contains("/user@")))
    }

    fn apply_here(
        &mut self,
        cores: Option<u16>,
        memory: Option<u64>,
        pids: &[(u32, u64)],
    ) -> Result<(), String> {
        let capped = cores.is_some() || memory.is_some();
        if !capped && self.applied.is_none() {
            return Ok(());
        }
        let own = self.own.as_deref().ok_or("maxd's cgroup isn't known")?;
        let base = self.root.join(base_of(own)?.trim_start_matches('/'));
        let agents = base.join(AGENTS);
        if capped && !agents.is_dir() {
            make_agents(&base, cores.is_some(), memory.is_some())?;
        }
        if self.applied != Some((cores, memory)) {
            if cores.is_some() || base.join("cgroup.controllers").exists() {
                write(
                    &agents.join("cpu.max"),
                    &cores.map_or("max".into(), |n| cpu_max(n.into())),
                )?;
            }
            let high = memory.map_or("max".into(), |bytes| bytes.to_string());
            write(&agents.join("memory.high"), &high)?;
            self.applied = capped.then_some((cores, memory));
        }
        if !capped {
            self.adopted.clear();
            return Ok(());
        }
        let now: HashSet<(u32, u64)> = pids.iter().copied().collect();
        self.adopted.retain(|key| now.contains(key));
        for key in pids {
            if self.adopted.insert(*key) {
                // One that ended meanwhile is no matter.
                let _ = append(&agents.join("cgroup.procs"), key.0);
            }
        }
        Ok(())
    }
}

/// Asks systemd whether a stop of `unit` leaves the agents' processes
/// running, as `KillMode=process` does.
fn kill_mode_spares_agents(unit: &str, user: bool) -> Survives {
    let mut command = Command::new("systemctl");
    if user {
        command.arg("--user");
    }
    command.args(["show", "--property=KillMode", "--value", unit]);
    let until = Instant::now() + SYSTEMD_WITHIN;
    let ran = bounded::run(command, None, SYSTEMD_BYTES, until)
        .map_err(|err| format!("asking systemd about {unit}: {err}"))?;
    let mode = String::from_utf8_lossy(&ran.stdout).trim().to_owned();
    if mode == "process" {
        Ok(())
    } else {
        Err(format!(
            "{unit} has KillMode={mode}, so its next stop would end the agents"
        ))
    }
}

/// The service's cgroup, from `maxd`'s own, which has to be the service's
/// [`SUBGROUP`]: the one systemd starts `maxd` in when it delegates.
fn base_of(own: &str) -> Result<&str, String> {
    own.strip_suffix(SUBGROUP)
        .and_then(|base| base.strip_suffix('/'))
        .filter(|base| !base.is_empty())
        .ok_or_else(|| format!("maxd runs in {own}, not in its service's {SUBGROUP} subgroup"))
}

/// Makes the agents' cgroup beside `maxd`'s and passes down the
/// controllers the caps need.
fn make_agents(base: &Path, cpu: bool, memory: bool) -> Result<(), String> {
    let controllers = std::fs::read_to_string(base.join("cgroup.controllers"))
        .map_err(|err| format!("reading the controllers: {err}"))?;
    let has = |name: &str| controllers.split_whitespace().any(|c| c == name);
    for (wanted, name) in [(cpu, "cpu"), (memory, "memory")] {
        if wanted && !has(name) {
            return Err(format!("the {name} controller isn't delegated"));
        }
    }
    let enable: Vec<&str> = [(has("cpu"), "+cpu"), (has("memory"), "+memory")]
        .into_iter()
        .filter(|(on, _)| *on)
        .map(|(_, name)| name)
        .collect();
    write(&base.join("cgroup.subtree_control"), &enable.join(" "))?;
    let agents = base.join(AGENTS);
    std::fs::create_dir_all(&agents).map_err(|err| format!("making {}: {err}", agents.display()))
}

fn write(path: &Path, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|err| format!("writing {}: {err}", path.display()))
}

/// Writes a process ID into a `cgroup.procs`, which moves the process.
fn append(path: &Path, pid: u32) -> Result<(), String> {
    std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)
        .and_then(|mut file| writeln!(file, "{pid}"))
        .map_err(|err| format!("moving {pid} to {}: {err}", path.display()))
}

/// The cgroup v2 path in `/proc/self/cgroup`, its `0::` line.
fn own_cgroup(text: &str) -> Option<String> {
    text.lines()
        .find_map(|line| line.strip_prefix("0::"))
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    const SERVICE: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice/maxd.service";
    const OWN: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice/maxd.service/maxd";

    /// A service cgroup delegated with `controllers`, `maxd` in its
    /// subgroup.
    fn delegated(root: &Path, controllers: &str) -> PathBuf {
        let base = root.join(SERVICE.trim_start_matches('/'));
        std::fs::create_dir_all(base.join(SUBGROUP)).unwrap();
        std::fs::write(base.join("cgroup.controllers"), controllers).unwrap();
        std::fs::write(base.join("maxd/cgroup.procs"), "10\n11\n").unwrap();
        base
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap_or_default()
    }

    #[test]
    fn its_own_cgroup_is_the_v2_line() {
        let text = format!("12:memory:/x\n0::{OWN}\n");
        assert_eq!(own_cgroup(&text).as_deref(), Some(OWN));
        assert_eq!(own_cgroup("3:cpu:/x\n"), None);
    }

    #[test]
    fn the_service_is_the_one_whose_subgroup_maxd_runs_in() {
        let cgroup = Cgroup::at(PathBuf::from("/sys/fs/cgroup"), Some(OWN.into()));
        assert_eq!(cgroup.service(), Ok(("maxd.service".into(), true)));
        let system = Cgroup::at(
            PathBuf::from("/sys/fs/cgroup"),
            Some("/system.slice/maxd.service/maxd".into()),
        );
        assert_eq!(system.service(), Ok(("maxd.service".into(), false)));
        for own in [SERVICE, "/maxd", "/user.slice/session-3.scope/maxd"] {
            let cgroup = Cgroup::at(PathBuf::from("/sys/fs/cgroup"), Some(own.into()));
            assert!(cgroup.service().is_err(), "{own}");
        }
    }

    #[test]
    fn caps_go_on_a_cgroup_beside_maxd_s_subgroup() {
        let dir = TempDir::new();
        let base = delegated(dir.path(), "cpuset cpu io memory pids");
        let mut cgroup = Cgroup::at(dir.path().to_owned(), Some(OWN.into()));
        cgroup
            .apply_here(Some(4), Some(8 << 30), &[(200, 1), (201, 2)])
            .unwrap();
        assert_eq!(
            read(&base.join("maxd/cgroup.procs")),
            "10\n11\n",
            "maxd stays"
        );
        assert_eq!(read(&base.join("cgroup.subtree_control")), "+cpu +memory");
        assert_eq!(read(&base.join("agents/cpu.max")), cpu_max(4));
        assert_eq!(
            read(&base.join("agents/memory.high")),
            (8u64 << 30).to_string()
        );
        assert_eq!(read(&base.join("agents/cgroup.procs")), "200\n201\n");
        // A process moves once, and a new one joins.
        cgroup
            .apply_here(Some(4), Some(8 << 30), &[(200, 1), (202, 3)])
            .unwrap();
        assert_eq!(read(&base.join("agents/cgroup.procs")), "200\n201\n202\n");
        // No caps lifts them and moves nothing more.
        cgroup.apply_here(None, None, &[(203, 4)]).unwrap();
        assert_eq!(read(&base.join("agents/cpu.max")), "max");
        assert_eq!(read(&base.join("agents/memory.high")), "max");
        assert_eq!(read(&base.join("agents/cgroup.procs")), "200\n201\n202\n");
    }

    #[test]
    fn a_systemd_that_hangs_holds_up_nothing_but_the_caps() {
        static ANSWER: OnceLock<()> = OnceLock::new();
        let dir = TempDir::new();
        let base = delegated(dir.path(), "cpu memory");
        let mut cgroup = Cgroup::at(dir.path().to_owned(), Some(OWN.into()));
        cgroup.ask = |unit, user| {
            assert_eq!((unit, user), ("maxd.service", true));
            ANSWER.wait();
            Ok(())
        };
        let mut apply = || cgroup.apply_on_linux(Some(4), None, &[(200, 1)]);
        for _ in 0..3 {
            assert_eq!(apply(), Ok(()));
        }
        assert!(!base.join(AGENTS).exists(), "nothing moves before it says");
        ANSWER.set(()).unwrap();
        let until = Instant::now() + Duration::from_secs(20);
        while read(&base.join("agents/cgroup.procs")) != "200\n" {
            assert!(Instant::now() < until, "the caps never went on");
            std::thread::sleep(Duration::from_millis(5));
            assert_eq!(apply(), Ok(()));
        }
        assert_eq!(read(&base.join("agents/cpu.max")), cpu_max(4));
    }

    #[test]
    fn without_delegation_the_caps_are_unavailable() {
        let dir = TempDir::new();
        let base = delegated(dir.path(), "cpuset io pids");
        let mut cgroup = Cgroup::at(dir.path().to_owned(), Some(OWN.into()));
        let err = cgroup.apply_here(Some(2), None, &[]).unwrap_err();
        assert!(err.contains("cpu controller"), "{err}");
        // Outside the subgroup nothing is made and nothing moves.
        let mut outside = Cgroup::at(dir.path().to_owned(), Some(SERVICE.into()));
        let err = outside
            .apply_here(None, Some(1 << 30), &[(200, 1)])
            .unwrap_err();
        assert!(err.contains("subgroup"), "{err}");
        assert!(!base.join(AGENTS).exists());
        let mut unknown = Cgroup::at(dir.path().to_owned(), None);
        assert!(unknown.apply_here(None, Some(1 << 30), &[]).is_err());
        assert_eq!(
            unknown.apply_here(None, None, &[]),
            Ok(()),
            "nothing to cap"
        );
    }
}
