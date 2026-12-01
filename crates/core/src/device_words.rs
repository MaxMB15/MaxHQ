// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How text that agents and their tools read names the device `maxd` runs
//! on: the Mac on macOS, the PC on Windows and the computer elsewhere, as
//! the app's interface words it. Each word is a macro, so `concat!` can
//! build constant text from it, and the split by system lives only here.

/// This device, as an agent reads it: "this Mac".
#[cfg(target_os = "macos")]
#[macro_export]
macro_rules! this_device {
    () => {
        "this Mac"
    };
}

/// This device, as an agent reads it: "this PC".
#[cfg(windows)]
#[macro_export]
macro_rules! this_device {
    () => {
        "this PC"
    };
}

/// This device, as an agent reads it: "this computer".
#[cfg(not(any(target_os = "macos", windows)))]
#[macro_export]
macro_rules! this_device {
    () => {
        "this computer"
    };
}

/// This device by its kind, as an agent reads it: "the Mac".
#[cfg(target_os = "macos")]
#[macro_export]
macro_rules! the_device {
    () => {
        "the Mac"
    };
}

/// This device by its kind, as an agent reads it: "the PC".
#[cfg(windows)]
#[macro_export]
macro_rules! the_device {
    () => {
        "the PC"
    };
}

/// This device by its kind, as an agent reads it: "the computer".
#[cfg(not(any(target_os = "macos", windows)))]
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
        let (this, the) = if cfg!(target_os = "macos") {
            ("this Mac", "the Mac")
        } else if cfg!(windows) {
            ("this PC", "the PC")
        } else {
            ("this computer", "the computer")
        };
        assert_eq!(crate::this_device!(), this);
        assert_eq!(crate::the_device!(), the);
        assert_eq!(
            concat!("Leave it out for ", crate::this_device!(), "."),
            format!("Leave it out for {this}.")
        );
    }
}
