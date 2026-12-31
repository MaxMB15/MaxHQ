// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What `maxd` does to a container through Incus, without its guest. It
//! puts the static guest `maxd` in, at `/usr/local/lib/maxhq/maxd` with
//! `/usr/local/bin/maxd` as a link to it, and it stops a unit whose guest
//! doesn't answer.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use thiserror::Error;
use tokio::sync::Mutex;
use tracing::warn;

use super::caps;
use crate::guestlink::Containers;
use crate::incus::{Incus, IncusError, InstanceName};
use crate::recipe::MAXD;
use crate::session::clock::BoxFuture;

/// The folder the binary goes to in the container.
pub const LIB_DIR: &str = "/usr/local/lib/maxhq";

/// The binary in the container.
pub const LIB_MAXD: &str = "/usr/local/lib/maxhq/maxd";

/// The guest's systemd unit, which the recipe writes.
pub const GUEST_UNIT: &str = "maxhq-guest.service";

/// Where the recipe writes the unit.
pub const GUEST_UNIT_PATH: &str = "/etc/systemd/system/maxhq-guest.service";

/// The upload's name until it moves into place.
const UPLOAD: &str = "/usr/local/lib/maxhq/maxd.new";

/// Moves the upload into place and links it, in one command.
const PLACE: &str = r#"mv -f "$1" "$2" && ln -sfn "$2" "$3""#;

/// Restarts the guest unit when the recipe has written it.
const RESTART: &str = r#"test -e "$1" || exit 0; systemctl restart "$2""#;

/// What `systemctl` exits with for a unit that isn't loaded.
const NOT_LOADED: i32 = 5;

/// How long a unit has to stop. systemd kills what's left of it after 90
/// seconds.
const STOP_LIMIT: Duration = Duration::from_secs(180);

/// Why a step in a container failed.
#[derive(Debug, Error)]
pub enum InstallError {
    /// No guest binary was found on this device.
    #[error("there's no guest maxd at {0}")]
    Missing(String),
    /// The binary couldn't be read.
    #[error("couldn't read the guest maxd at {path}: {error}")]
    Read {
        /// The path.
        path: String,
        /// What went wrong.
        error: std::io::Error,
    },
    /// Incus refused a call.
    #[error(transparent)]
    Incus(#[from] IncusError),
    /// A command in the container failed.
    #[error("`{command}` exited with {status}: {stderr}")]
    Failed {
        /// The command.
        command: String,
        /// Its exit status.
        status: i32,
        /// What it printed to stderr.
        stderr: String,
    },
    /// A unit didn't stop in [`STOP_LIMIT`].
    #[error("it still ran after 3 minutes")]
    StillRuns,
}

/// The containers the guest links go to, through Incus.
pub struct ThroughIncus {
    incus: Incus,
    /// Held while a unit stops, so two in one container never both take the
    /// doubled memory limit for its own.
    stopping: Arc<Mutex<()>>,
}

impl ThroughIncus {
    /// The containers `incus` runs.
    pub fn new(incus: Incus) -> Self {
        Self {
            incus,
            stopping: Arc::default(),
        }
    }
}

impl Containers for ThroughIncus {
    fn upgrade(&self, instance: InstanceName, binary: PathBuf) -> BoxFuture<Result<(), String>> {
        let incus = self.incus.clone();
        Box::pin(async move {
            install(&incus, &instance, &binary)
                .await
                .map_err(|error| error.to_string())
        })
    }

    fn stop_unit(&self, instance: InstanceName, unit: String) -> BoxFuture<Result<(), String>> {
        let (incus, stopping) = (self.incus.clone(), self.stopping.clone());
        Box::pin(async move {
            let _one = stopping.lock().await;
            stop_unit(&incus, &instance, &unit)
                .await
                .map_err(|error| error.to_string())
        })
    }
}

/// Stops `unit` in `instance` and waits until all it ran has ended, which
/// systemd sees to with SIGKILL when SIGTERM isn't enough.
///
/// The container is likely out of memory, and then a command in it gets
/// nowhere for as long as the unit runs. So its memory limit doubles until
/// the unit has stopped, which Incus does from the host. Should `maxd` end
/// in between, the container gets its own limit back at its next start.
async fn stop_unit(incus: &Incus, instance: &InstanceName, unit: &str) -> Result<(), InstallError> {
    let found = incus.instance(instance).await?;
    let Some(found) = found.filter(|found| !found.is_stopped()) else {
        return Ok(());
    };
    let limit = |keys| async {
        if let Err(error) = incus.set_config(instance, keys).await {
            warn!(%instance, %error, "couldn't change the container's memory limit");
        }
    };
    let memory = caps::doubled_memory(&found);
    let usual = match memory {
        Some((double, usual)) => {
            limit(double).await;
            Some(usual)
        }
        None => None,
    };
    let command = ["systemctl", "stop", "--", unit];
    let stopped = tokio::time::timeout(STOP_LIMIT, run(incus, instance, &command)).await;
    if let Some(usual) = usual {
        limit(usual).await;
    }
    match stopped {
        Ok(Err(InstallError::Failed {
            status: NOT_LOADED, ..
        })) => Ok(()),
        Ok(ended) => ended,
        Err(_) => Err(InstallError::StillRuns),
    }
}

/// Pushes the binary at `path` into `instance`, links it from
/// `/usr/local/bin/maxd`, and restarts the guest unit when the recipe has
/// written it.
pub async fn install(
    incus: &Incus,
    instance: &InstanceName,
    path: &Path,
) -> Result<(), InstallError> {
    let bytes = match tokio::fs::read(path).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(InstallError::Missing(path.display().to_string()));
        }
        Err(error) => {
            return Err(InstallError::Read {
                path: path.display().to_string(),
                error,
            });
        }
    };
    run(incus, instance, &["mkdir", "-p", LIB_DIR]).await?;
    incus.push_file(instance, UPLOAD, bytes, 0o755).await?;
    run(
        incus,
        instance,
        &["sh", "-c", PLACE, "sh", UPLOAD, LIB_MAXD, MAXD],
    )
    .await?;
    run(
        incus,
        instance,
        &["sh", "-c", RESTART, "sh", GUEST_UNIT_PATH, GUEST_UNIT],
    )
    .await
}

/// Runs a command as root and fails unless it exits 0.
async fn run(incus: &Incus, instance: &InstanceName, cmd: &[&str]) -> Result<(), InstallError> {
    let output = incus.exec(instance, cmd, None, None).await?;
    if output.success() {
        return Ok(());
    }
    Err(InstallError::Failed {
        command: cmd.join(" "),
        status: output.status,
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::incus::fake::{ExecReply, FakeIncus, State};
    use crate::incus::MANAGED_KEY;

    const UNIT: &str = "maxhq-hold-x.scope";

    /// A container in `status` with a memory limit of 3 GiB, where
    /// `systemctl` exits with `exit`.
    fn container(status: &str, exit: i32) -> FakeIncus {
        let mut state = State::default();
        let keys = [(MANAGED_KEY, "true"), ("limits.memory", "3GiB")];
        state.add("mhq-box", status, &keys);
        state.exec = Some(Arc::new(move |_| ExecReply {
            status: exit,
            stderr: b"no".to_vec(),
            ..ExecReply::default()
        }));
        FakeIncus::start(state)
    }

    async fn stop(fake: &FakeIncus) -> Result<(), InstallError> {
        let name = InstanceName::new("mhq-box").unwrap();
        stop_unit(&Incus::new(&fake.socket), &name, UNIT).await
    }

    /// Each memory limit set and command run, in order.
    fn steps(fake: &FakeIncus) -> Vec<String> {
        (fake.state().writes().into_iter())
            .filter_map(|write| {
                let limit = write.body["config"]["limits.memory"].as_str();
                let command = write.body["command"].as_array().map(|words| {
                    let words: Vec<_> = words.iter().filter_map(|word| word.as_str()).collect();
                    words.join(" ")
                });
                limit.map(str::to_owned).or(command)
            })
            .collect()
    }

    #[tokio::test]
    async fn a_unit_stops_with_twice_the_memory_and_the_limit_comes_back() {
        let all = ["6GiB", "systemctl stop -- maxhq-hold-x.scope", "3GiB"];
        for exit in [0, NOT_LOADED] {
            let fake = container("Running", exit);
            stop(&fake).await.unwrap();
            assert_eq!(steps(&fake), all);
        }
        let fake = container("Running", 1);
        let failed = stop(&fake).await;
        assert!(matches!(
            failed,
            Err(InstallError::Failed { status: 1, .. })
        ));
        assert_eq!(steps(&fake), all);
    }

    #[tokio::test]
    async fn two_units_that_stop_at_once_leave_the_limit_as_it_was() {
        let fake = container("Running", 0);
        let containers = ThroughIncus::new(Incus::new(&fake.socket));
        let stop = || containers.stop_unit(InstanceName::new("mhq-box").unwrap(), UNIT.to_owned());
        let (one, two) = tokio::join!(stop(), stop());
        assert_eq!((one, two), (Ok(()), Ok(())));
        let limits: Vec<_> = (steps(&fake).into_iter())
            .filter(|step| step.ends_with("GiB"))
            .collect();
        assert_eq!(limits, ["6GiB", "3GiB", "6GiB", "3GiB"]);
    }

    #[tokio::test]
    async fn only_a_container_that_stopped_runs_nothing() {
        let fake = container("Stopped", 1);
        stop(&fake).await.unwrap();
        assert!(steps(&fake).is_empty());
        // One that's frozen keeps its processes.
        assert!(stop(&container("Frozen", 1)).await.is_err());
    }
}
