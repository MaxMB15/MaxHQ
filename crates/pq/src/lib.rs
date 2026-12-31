// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Key exchange that a quantum computer can't undo later. Someone can
//! record a connection now and open it once such a computer exists, so each
//! exchange runs ML-KEM-768 beside X25519 and mixes both results: what was
//! recorded stays closed while either one holds. ML-KEM never runs alone.
//!
//! [`tls`] is the exchange for every TLS connection. SSH has the same one from
//! russh and OpenSSH.

pub mod tls;
