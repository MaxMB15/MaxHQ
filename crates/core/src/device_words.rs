// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How MaxHQ's own text names the device it runs on: the Mac on macOS, the
//! PC on Windows and the computer elsewhere, as the app's interface words
//! it. Each word is a macro, so `concat!` can build constant text from it,
//! and the split by system lives only here. The iPhone keeps the words it
//! had before; what a phone calls itself is the phone's to decide.

/// This device: "this Mac", "this PC" or "this computer", or with a
/// capital to start a sentence, `this_device!(This)`.
#[cfg(any(target_os = "macos", target_os = "ios"))]
#[macro_export]
macro_rules! this_device {
    () => {
        "this Mac"
    };
    (This) => {
        "This Mac"
    };
}

/// This device: "this Mac", "this PC" or "this computer", or with a
/// capital to start a sentence, `this_device!(This)`.
#[cfg(windows)]
#[macro_export]
macro_rules! this_device {
    () => {
        "this PC"
    };
    (This) => {
        "This PC"
    };
}

/// This device: "this Mac", "this PC" or "this computer", or with a
/// capital to start a sentence, `this_device!(This)`.
#[cfg(not(any(target_os = "macos", target_os = "ios", windows)))]
#[macro_export]
macro_rules! this_device {
    () => {
        "this computer"
    };
    (This) => {
        "This computer"
    };
}

/// This device by its kind: "the Mac", "the PC" or "the computer".
#[cfg(any(target_os = "macos", target_os = "ios"))]
#[macro_export]
macro_rules! the_device {
    () => {
        "the Mac"
    };
}

/// This device by its kind: "the Mac", "the PC" or "the computer".
#[cfg(windows)]
#[macro_export]
macro_rules! the_device {
    () => {
        "the PC"
    };
}

/// This device by its kind: "the Mac", "the PC" or "the computer".
#[cfg(not(any(target_os = "macos", target_os = "ios", windows)))]
#[macro_export]
macro_rules! the_device {
    () => {
        "the computer"
    };
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_words_follow_the_system() {
        let (this, this_cap, the) = if cfg!(any(target_os = "macos", target_os = "ios")) {
            ("this Mac", "This Mac", "the Mac")
        } else if cfg!(windows) {
            ("this PC", "This PC", "the PC")
        } else {
            ("this computer", "This computer", "the computer")
        };
        assert_eq!(crate::this_device!(), this);
        assert_eq!(crate::this_device!(This), this_cap);
        assert_eq!(crate::the_device!(), the);
        assert_eq!(
            concat!("Leave it out for ", crate::this_device!(), "."),
            format!("Leave it out for {this}.")
        );
    }
}
