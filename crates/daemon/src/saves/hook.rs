// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Lets a test stop the change of a file at any of its steps, fail it there,
//! or get in its way.

use std::io;
use std::sync::Arc;

pub(crate) use super::write::Step;

/// What happens at a step. An error is the disk's, and a panic stops the
/// change where it is, as the end of `maxd` does.
type Act = Arc<dyn Fn(Step) -> io::Result<()> + Send + Sync>;

#[derive(Clone, Default)]
pub(crate) struct Hook {
    act: Option<Act>,
    /// Has the disk be one where two files can't change places.
    pub(crate) no_exchange: bool,
}

impl Hook {
    pub(crate) fn new(act: impl Fn(Step) -> io::Result<()> + Send + Sync + 'static) -> Self {
        Self {
            act: Some(Arc::new(act)),
            no_exchange: false,
        }
    }

    pub(super) fn at(&self, step: Step) -> io::Result<()> {
        self.act.as_ref().map_or(Ok(()), |act| act(step))
    }
}
