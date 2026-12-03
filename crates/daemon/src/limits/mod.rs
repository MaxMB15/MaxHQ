// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Agent memory and CPU limits: what each agent's processes use, what to
//! do when memory runs short, the fair line new turns wait in, the Linux
//! caps on all agents together, and stopping one process you pick.
//!
//! The session manager acts on these. Diagnostics' sampler measures.

pub mod cgroup;
pub mod decide;
pub mod line;
pub mod measure;
pub mod stop;
