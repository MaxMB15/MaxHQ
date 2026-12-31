// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the ML-KEM half costs: the key exchange alone, both sides of it,
//! with it and without.

use criterion::{criterion_group, criterion_main, Criterion};
use maxhq_pq::tls::X25519MLKEM768;
use rustls::crypto::ring::kx_group::X25519;
use rustls::crypto::SupportedKxGroup;

fn exchange(group: &'static dyn SupportedKxGroup) {
    let client = group.start().unwrap();
    let server = group.start_and_complete(client.pub_key()).unwrap();
    client.complete(&server.pub_key).unwrap();
}

fn exchanges(c: &mut Criterion) {
    c.bench_function("x25519", |b| b.iter(|| exchange(X25519)));
    c.bench_function("x25519 with ml-kem-768", |b| {
        b.iter(|| exchange(X25519MLKEM768));
    });
}

criterion_group!(benches, exchanges);
criterion_main!(benches);
