// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Why no file in a checkout can go back to what a save has.

use maxhq_protocol::rewind::RewindFilesStay as Stay;

use super::{store_name, NotSaved, Save, Unreadable};
use crate::checkout::{Checkout, Head};

/// Whether files in the checkout can go back to what `to` has, or why none
/// can. This blocks.
pub(crate) fn may_change(checkout: &Checkout, to: &Save) -> Result<(), Stay> {
    let same = checkout.root().to_string_lossy() == to.root.as_str()
        && store_name(checkout.repository()) == to.store;
    if !same {
        return Err(Stay::Elsewhere {
            folder: to.root.clone(),
        });
    }
    let failed = |reason| Stay::Failed { reason };
    if let Some(what) = checkout.under_way().map_err(failed)? {
        return Err(Stay::UnderWay { what });
    }
    let now = checkout.head().map_err(failed)?;
    if !same_branch(checkout, &to.head, &now).map_err(failed)? {
        return Err(Stay::Branch {
            then: to.head.branch.clone(),
            now: now.branch,
        });
    }
    Ok(())
}

/// Whether the checkout is on the branch it was on. Off any branch, the
/// commit it's on has to come after the one it was on.
fn same_branch(checkout: &Checkout, then: &Head, now: &Head) -> Result<bool, String> {
    match (&then.branch, &now.branch) {
        (Some(then), Some(now)) => Ok(then == now),
        (None, None) => match (&then.commit, &now.commit) {
            (Some(then), Some(now)) => checkout.comes_after(now, then),
            _ => Ok(false),
        },
        _ => Ok(false),
    }
}

impl From<NotSaved> for Stay {
    fn from(why: NotSaved) -> Self {
        match why {
            NotSaved::NoCheckout => Self::NoCheckout,
            NotSaved::NeedsYes => Self::NeedsYes,
            NotSaved::TooMany { files } => Self::TooMany {
                files: files.map(|files| u32::try_from(files).unwrap_or(u32::MAX)),
            },
            NotSaved::NoRoom => Self::NoRoom,
            NotSaved::DiskFull => Self::DiskFull,
            NotSaved::Stopped => Self::NoSave,
            NotSaved::Failed { reason } => Self::Failed { reason },
        }
    }
}

impl From<Unreadable> for Stay {
    fn from(why: Unreadable) -> Self {
        match why {
            Unreadable::Gone => Self::NoSave,
            Unreadable::NoFile | Unreadable::Damaged | Unreadable::Apart => Self::Damaged,
            Unreadable::Now(why) => why.into(),
            Unreadable::Failed(reason) => Self::Failed { reason },
        }
    }
}
