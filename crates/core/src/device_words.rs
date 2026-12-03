// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How MaxHQ's own text names the device it runs on: the Mac on macOS, the
//! PC on Windows and the computer elsewhere, as the app's interface words
//! it. Each word is a macro, so `concat!` can build constant text from it,
//! and the split by system lives only here. The iPhone keeps the words it
//! had before; what a phone calls itself is the phone's to decide.
//! Text about another computer of yours, whose system this device can't
//! know, uses [`the_computer!`] instead.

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

/// Another computer of yours, which this device can't tell the system of,
/// such as the one a phone paired with: "the Mac" on a Mac, as its text
/// always said, and "the computer" elsewhere, which is never wrong.
#[cfg(any(target_os = "macos", target_os = "ios"))]
#[macro_export]
macro_rules! the_computer {
    () => {
        "the Mac"
    };
}

/// Another computer of yours, which this device can't tell the system of,
/// such as the one a phone paired with: "the Mac" on a Mac, as its text
/// always said, and "the computer" elsewhere, which is never wrong.
#[cfg(not(any(target_os = "macos", target_os = "ios")))]
#[macro_export]
macro_rules! the_computer {
    () => {
        "the computer"
    };
}

/// [`the_computer!`]'s kind alone: "Mac" on a Mac, "computer" elsewhere.
#[cfg(any(target_os = "macos", target_os = "ios"))]
#[macro_export]
macro_rules! computer_kind {
    () => {
        "Mac"
    };
}

/// [`the_computer!`]'s kind alone: "Mac" on a Mac, "computer" elsewhere.
#[cfg(not(any(target_os = "macos", target_os = "ios")))]
#[macro_export]
macro_rules! computer_kind {
    () => {
        "computer"
    };
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_words_follow_the_system() {
        let mac = cfg!(any(target_os = "macos", target_os = "ios"));
        let (this, this_cap, the) = if mac {
            ("this Mac", "This Mac", "the Mac")
        } else if cfg!(windows) {
            ("this PC", "This PC", "the PC")
        } else {
            ("this computer", "This computer", "the computer")
        };
        let (other, kind) = if mac {
            ("the Mac", "Mac")
        } else {
            ("the computer", "computer")
        };
        assert_eq!(crate::this_device!(), this);
        assert_eq!(crate::this_device!(This), this_cap);
        assert_eq!(crate::the_device!(), the);
        assert_eq!(crate::the_computer!(), other);
        assert_eq!(crate::computer_kind!(), kind);
        assert_eq!(
            concat!("Leave it out for ", crate::this_device!(), "."),
            format!("Leave it out for {this}.")
        );
    }
}
