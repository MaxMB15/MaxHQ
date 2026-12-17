// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Setup of a Mac over SSH, in the same steps as a Linux device: its
//! `maxd` goes where theirs does, and `maxd service install` has launchd
//! run it.
//!
//! launchd runs that service only while you're logged in at the Mac's
//! screen. Setup shows the one command that has it start with the Mac
//! instead, and never runs it, since it needs an admin password.
//!
//! A Mac that runs the MaxHQ app has the app's `maxd` already. Setup then
//! installs none: it has that one take MaxHQ's key and links to it.

use std::collections::BTreeMap;

use maxhq_core::paths::MAXD_LINK_TEMP;
use maxhq_core::service::start_at_command;
use maxhq_protocol::model::MacStart;

use super::{authorized_line, checked, key_of, HostKeys, MaxdSource, Prepared, Run, Setup};
use super::{target_for, SetupError, Step};

/// What turns on the SSH server of a Mac, for a host that doesn't answer.
pub const REMOTE_LOGIN: &str =
    "On a Mac, turn on Remote Login under System Settings > General > Sharing.";

/// Has the app's `maxd` add the keys, `$2` onward, as `maxd authorize-key`
/// takes them. MaxHQ's key runs `~/.local/bin/maxd`, so where there's none
/// it's made a link to the app's. `$1` is the link's temporary name.
pub(super) const ADD_TO_APP: &str = r#"set -eu
t=$1
shift
a=$(/usr/libexec/PlistBuddy -c "Print :ProgramArguments:0" "$HOME/Library/LaunchAgents/com.maxagenthq.maxd.plist")
if [ ! -x "$HOME/.local/bin/maxd" ]; then
mkdir -p "$HOME/.local/bin"
ln -sfn "$a" "$HOME/.local/bin/$t"
mv -f "$HOME/.local/bin/$t" "$HOME/.local/bin/maxd"
fi
exec "$a" authorize-key "$@"
"#;

impl<R: Run> Setup<'_, R> {
    /// The rest of [`Setup::prepare`] on a Mac, from its probe's facts.
    pub(super) async fn prepare_mac(
        self,
        facts: BTreeMap<String, String>,
        maxds: &impl MaxdSource,
        step: &(dyn Fn(Step) + Sync),
        keys: HostKeys,
    ) -> Result<Prepared, SetupError> {
        let yes = |key: &str| facts.get(key).map(String::as_str) == Some("yes");
        let uname = facts.get("uname").map_or("", String::as_str);
        let target = target_for(uname)
            .ok_or_else(|| super::stop(format!("MaxHQ can't run on {uname} yet")))?;
        let home = facts.get("home").cloned().unwrap_or_default();
        // A home folder that can't go in a key line stops it before
        // anything is installed.
        let public = self.public_key()?;
        let line = authorized_line(&home, &public)?;
        let (logged_in, at_boot) = (yes("session"), yes("boot"));

        if yes("app") && !at_boot {
            step(Step::AppMaxd);
            let key = key_of(&public);
            let mut args = vec![MAXD_LINK_TEMP, &key];
            if let Some((app_key, label)) = &self.app_key {
                args.extend(["--app", app_key, label]);
            }
            self.sh(ADD_TO_APP, &args, None).await?;
            step(Step::Key { line });
        } else {
            let binary = checked(maxds.maxd(target).await?, target)?;
            self.install(&facts, &binary, step).await?;
            if !at_boot {
                step(Step::StartAtBoot {
                    command: start_at_command(MacStart::Boot),
                    logged_in,
                });
            }
            self.add_key(&public, line, step).await?;
        }
        Ok(Prepared {
            host: self.host,
            home,
            target: target.to_owned(),
            host_keys: keys.0,
            host_keys_confirmed: keys.1,
            linger: at_boot,
            waits_for_login: !logged_in && !at_boot,
        })
    }
}

#[cfg(test)]
mod tests;
