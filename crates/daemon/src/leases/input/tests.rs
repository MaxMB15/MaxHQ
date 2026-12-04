// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use super::*;

fn press(text: &str) -> KeyPress {
    KeyPress::parse(text).unwrap()
}

fn presses(texts: &[&str]) -> Vec<KeyPress> {
    texts.iter().map(|t| press(t)).collect()
}

#[test]
fn every_key_has_a_hid_usage_and_an_android_keycode() {
    let named = [
        ("Backspace", 0x2a, 67),
        ("Delete", 0x4c, 112),
        ("Enter", 0x28, 66),
        ("Tab", 0x2b, 61),
        ("Escape", 0x29, 111),
        ("Space", 0x2c, 62),
        ("Up", 0x52, 19),
        ("Down", 0x51, 20),
        ("Left", 0x50, 21),
        ("Right", 0x4f, 22),
        ("Home", 0x4a, 122),
        ("End", 0x4d, 123),
        ("PageUp", 0x4b, 92),
        ("PageDown", 0x4e, 93),
        ("a", 0x04, 29),
        ("z", 0x1d, 54),
        ("1", 0x1e, 8),
        ("9", 0x26, 16),
        ("0", 0x27, 7),
    ];
    for (name, hid, android) in named {
        let key = Key::named(name).unwrap();
        assert_eq!(usage(key), Some(hid), "{name}");
        assert_eq!(keycode(key), Some(android), "{name}");
    }
    assert_eq!(usage(Key::Char('!')), None);
    assert_eq!(keycode(Key::Char('é')), None);
}

#[test]
fn a_simulator_holds_modifiers_around_the_key() {
    assert_eq!(
        hid_events(&presses(&["Backspace"]), 1).unwrap(),
        ["d2a", "u2a"]
    );
    assert_eq!(
        hid_events(&presses(&["Cmd+Z"]), 1).unwrap(),
        ["de3", "d1d", "u1d", "ue3"]
    );
    assert_eq!(
        hid_events(&presses(&["Ctrl+Alt+Shift+Cmd+Left"]), 1).unwrap(),
        ["de0", "de2", "de1", "de3", "d50", "u50", "ue3", "ue1", "ue2", "ue0"]
    );
    assert_eq!(
        hid_events(&presses(&["Cmd+A", "Backspace"]), 2).unwrap(),
        ["de3", "d4", "u4", "ue3", "d2a", "u2a", "de3", "d4", "u4", "ue3", "d2a", "u2a"]
    );
}

#[test]
fn an_emulator_groups_plain_keys_and_combines_held_ones() {
    assert_eq!(
        android_shell(&presses(&["Backspace"]), 5).unwrap(),
        "input keyevent 67 67 67 67 67"
    );
    assert_eq!(
        android_shell(&presses(&["Up", "Up", "Enter"]), 1).unwrap(),
        "input keyevent 19 19 66"
    );
    assert_eq!(
        android_shell(&presses(&["Ctrl+A", "Backspace"]), 1).unwrap(),
        "input keycombination 113 29 && input keyevent 67"
    );
    assert_eq!(
        android_shell(&presses(&["Shift+Left"]), 2).unwrap(),
        "input keycombination 59 21 && input keycombination 59 21"
    );
    assert_eq!(
        android_shell(&presses(&["Ctrl+Alt+Shift+Cmd+Z"]), 1).unwrap(),
        "input keycombination 113 57 59 117 54"
    );
    assert!(any_modified(&presses(&["Tab", "Ctrl+Z"])));
    assert!(!any_modified(&presses(&["Tab", "Home", "End"])));
    assert!(too_old(30).contains("API 30"));
}

#[test]
fn a_character_with_no_key_is_refused_by_name() {
    let bad = [KeyPress {
        cmd: true,
        ..KeyPress::plain(Key::Char('#'))
    }];
    assert_eq!(
        hid_events(&bad, 1).unwrap_err(),
        "Cmd+# isn't a key MaxHQ can press."
    );
    assert!(android_shell(&bad, 1).is_err());
}

#[test]
fn an_emulator_turns_by_user_rotation() {
    assert_eq!(
        android_turn(Orientation::LandscapeRight),
        "settings put system accelerometer_rotation 0 && settings put system user_rotation 3"
    );
    for to in Orientation::ALL {
        let dump = format!(
            "Display Devices: size=1\n  mCurrentOrientation={}\n  mCurrentOrientation=0\n",
            android_rotation(to)
        );
        assert_eq!(orientation_from_dumpsys(&dump), Some(to));
    }
    assert_eq!(orientation_from_dumpsys("no display"), None);
    assert_eq!(orientation_from_dumpsys("mCurrentOrientation=x"), None);
}
