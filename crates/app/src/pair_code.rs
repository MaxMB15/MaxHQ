// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The code the Mac shows to pair a phone. The codec lives in
//! [`maxhq_core::pair_code`], so `maxd` can mint one too. The desktop app
//! draws it as a QR code here.

pub use maxhq_core::pair_code::{PairCode, ROUTES_MAX};

/// A QR code as an SVG path, one unit a module, with no margin.
#[cfg(feature = "desktop")]
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
pub struct QrPath {
    /// The modules on a side.
    pub size: u32,
    /// The dark modules, as an SVG path's `d`.
    pub path: String,
}

/// `text` as a QR code at medium error correction.
#[cfg(feature = "desktop")]
pub fn qr_path(text: &str) -> Result<QrPath, String> {
    use std::fmt::Write;

    let code = qrcodegen::QrCode::encode_text(text, qrcodegen::QrCodeEcc::Medium)
        .map_err(|_| "The pairing code is too long for a QR code".to_owned())?;
    let size = code.size();
    let mut path = String::new();
    // Each row's dark runs, as one rectangle each.
    for y in 0..size {
        let mut x = 0;
        while x < size {
            if !code.get_module(x, y) {
                x += 1;
                continue;
            }
            let start = x;
            while x < size && code.get_module(x, y) {
                x += 1;
            }
            let _ = write!(path, "M{start} {y}h{}v1h-{}z", x - start, x - start);
        }
    }
    Ok(QrPath {
        size: size.unsigned_abs(),
        path,
    })
}

#[cfg(all(test, feature = "desktop"))]
mod tests {
    use maxhq_protocol::ids::{DeviceId, PairId};
    use maxhq_protocol::netaccess::PhoneNetwork;
    use maxhq_protocol::phones::PhoneRoute;
    use zeroize::Zeroizing;

    use super::*;

    fn code() -> PairCode {
        PairCode {
            pair: PairId::derive("pairing"),
            seed: Zeroizing::new([7; 32]),
            device: DeviceId::derive("devbox"),
            host_key:
                "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8g"
                    .into(),
            routes: vec![PhoneRoute {
                user: "dev".into(),
                host: "devbox.local".into(),
                port: 22,
            }],
            network: None,
        }
    }

    #[test]
    fn the_qr_code_is_square_rows_of_runs() {
        let text = code().encode().unwrap();
        let qr = qr_path(&text).unwrap();
        assert!(qr.size >= 21 && qr.size <= 177, "{}", qr.size);
        assert!(qr.path.starts_with("M0 0h7v1h-7z"), "{}", &qr.path[..20]);
    }

    #[test]
    fn a_mac_code_is_small_enough_to_scan_from_its_screen() {
        let mac = PairCode {
            host_key: String::new(),
            routes: Vec::new(),
            network: Some(PhoneNetwork {
                hosts: [
                    "192.168.1.20",
                    "100.101.102.103",
                    "fd7a:115c:a1e0::1",
                    "fd12:3456:789a:1::20",
                ]
                .map(str::to_owned)
                .to_vec(),
                port: 7466,
                pin: "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk".into(),
                code: None,
            }),
            ..code()
        };
        assert!(qr_path(&mac.encode().unwrap()).unwrap().size <= 65);
    }
}
