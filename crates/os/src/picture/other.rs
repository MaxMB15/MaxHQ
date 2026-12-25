// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! No system decoder off a Mac and an iPhone.

use std::io;

use super::Saved;

pub fn convert(
    _bytes: &[u8],
    _long_edge: Option<u32>,
    _saved: Saved,
) -> io::Result<(Vec<u8>, u32)> {
    Err(crate::unsupported("Decoding HEIC"))
}

pub fn save_as(_bytes: &[u8], _kind: &str) -> io::Result<Vec<u8>> {
    Err(crate::unsupported("Saving pictures through the system"))
}
