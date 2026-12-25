// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Observers watch the agents on this device and report them to the hub.
//! Each one owns the agents it finds and replaces them as a set, so an
//! agent that ends disappears on the next pass. A session you started in a
//! terminal on this device stays as an ended agent instead, which MaxHQ can
//! continue.

pub mod claude;
pub mod codex;
pub mod hush;
pub mod incus;
mod process;

use std::time::Duration;

/// How often to look for a vendor's folder that isn't there yet.
const LOOK_AGAIN: Duration = Duration::from_secs(30);

/// What `find` finds, once it finds anything. A vendor's folder appears
/// when you first run or sign in to its CLI, which can be long after
/// `maxd` started.
pub async fn once_found<T>(find: impl Fn() -> Vec<T>) -> Vec<T> {
    looking_every(LOOK_AGAIN, find).await
}

/// [`once_found`], looking again every `wait`.
async fn looking_every<T>(wait: Duration, find: impl Fn() -> Vec<T>) -> Vec<T> {
    loop {
        let found = find();
        if !found.is_empty() {
            return found;
        }
        tokio::time::sleep(wait).await;
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    #[tokio::test]
    async fn a_folder_that_appears_later_is_found() {
        let looks = Cell::new(0);
        let find = || {
            looks.set(looks.get() + 1);
            if looks.get() < 3 {
                Vec::new()
            } else {
                vec!["home"]
            }
        };
        assert_eq!(looking_every(Duration::ZERO, find).await, ["home"]);
        assert_eq!(looks.get(), 3);
    }
}
