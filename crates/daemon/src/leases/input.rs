// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Keys and turns for a lease, mapped to what each kind's tools take: USB
//! HID keyboard usages for the iOS Simulator, and `input` and `settings`
//! commands for the Android emulator.

use maxhq_protocol::leases::{Key, KeyPress, Orientation};

/// What a backend that can't press keys answers.
pub const NO_KEYS: &str = "Only a Simulator or emulator lease presses keys.";

/// What a backend that can't turn its screen answers.
pub const NO_TURNS: &str = "Only a Simulator or emulator lease turns its screen.";

/// The USB HID keyboard usage (page 7) of a key, none for a character
/// that isn't a letter or digit.
fn usage(key: Key) -> Option<u8> {
    Some(match key {
        Key::Enter => 0x28,
        Key::Escape => 0x29,
        Key::Backspace => 0x2a,
        Key::Tab => 0x2b,
        Key::Space => 0x2c,
        Key::Home => 0x4a,
        Key::PageUp => 0x4b,
        Key::Delete => 0x4c,
        Key::End => 0x4d,
        Key::PageDown => 0x4e,
        Key::Right => 0x4f,
        Key::Left => 0x50,
        Key::Down => 0x51,
        Key::Up => 0x52,
        Key::Char(c @ 'a'..='z') => 0x04 + (c as u8 - b'a'),
        Key::Char('0') => 0x27,
        Key::Char(c @ '1'..='9') => 0x1e + (c as u8 - b'1'),
        Key::Char(_) => return None,
    })
}

/// The HID usages of the modifiers a press holds, in the order they go
/// down: Ctrl, Alt, Shift, Cmd, all on the left.
fn held_usages(press: &KeyPress) -> Vec<u8> {
    [
        (press.ctrl, 0xe0),
        (press.alt, 0xe2),
        (press.shift, 0xe1),
        (press.cmd, 0xe3),
    ]
    .into_iter()
    .filter_map(|(on, usage)| on.then_some(usage))
    .collect()
}

/// The events `sim-keys` takes for the presses, `repeat` times over: for
/// each press its modifiers down, the key down and up, then its modifiers
/// up again in reverse, as `d2a` and `u2a`.
pub fn hid_events(keys: &[KeyPress], repeat: u16) -> Result<Vec<String>, String> {
    let mut once = Vec::new();
    for press in keys {
        let key = usage(press.key).ok_or_else(|| unknown(press))?;
        let held = held_usages(press);
        once.extend(held.iter().map(|u| format!("d{u:x}")));
        once.push(format!("d{key:x}"));
        once.push(format!("u{key:x}"));
        once.extend(held.iter().rev().map(|u| format!("u{u:x}")));
    }
    Ok(repeated(once, repeat))
}

/// The Android key code of a key, by number so any `input` takes it.
fn keycode(key: Key) -> Option<u16> {
    Some(match key {
        Key::Up => 19,
        Key::Down => 20,
        Key::Left => 21,
        Key::Right => 22,
        Key::Tab => 61,
        Key::Space => 62,
        Key::Enter => 66,
        Key::Backspace => 67,
        Key::PageUp => 92,
        Key::PageDown => 93,
        Key::Escape => 111,
        Key::Delete => 112,
        Key::Home => 122,
        Key::End => 123,
        Key::Char(c @ '0'..='9') => 7 + u16::from(c as u8 - b'0'),
        Key::Char(c @ 'a'..='z') => 29 + u16::from(c as u8 - b'a'),
        Key::Char(_) => return None,
    })
}

/// The key codes of the modifiers a press holds, left ones, in the order
/// they go down.
fn held_keycodes(press: &KeyPress) -> Vec<u16> {
    [
        (press.ctrl, 113),
        (press.alt, 57),
        (press.shift, 59),
        (press.cmd, 117),
    ]
    .into_iter()
    .filter_map(|(on, code)| on.then_some(code))
    .collect()
}

/// The shell line that presses the keys on an emulator, `repeat` times
/// over. Plain presses in a row share one `input keyevent`, and each press
/// with modifiers is one `input keycombination`, which needs Android 13.
pub fn android_shell(keys: &[KeyPress], repeat: u16) -> Result<String, String> {
    let mut once: Vec<String> = Vec::new();
    let mut plain: Vec<u16> = Vec::new();
    for press in keys {
        let code = keycode(press.key).ok_or_else(|| unknown(press))?;
        if press.modified() {
            flush(&mut once, &mut plain);
            let mut codes = held_keycodes(press);
            codes.push(code);
            once.push(format!("input keycombination {}", spaced(&codes)));
        } else {
            plain.push(code);
        }
    }
    flush(&mut once, &mut plain);
    // A whole run of plain presses repeats inside one `input keyevent`.
    if let [only] = once.as_slice()
        && only.starts_with("input keyevent ")
    {
        let codes = only.trim_start_matches("input keyevent ");
        let all = vec![codes; usize::from(repeat)].join(" ");
        return Ok(format!("input keyevent {all}"));
    }
    Ok(repeated(once, repeat).join(" && "))
}

/// Whether any press holds a modifier, which an emulator needs Android 13
/// for.
pub fn any_modified(keys: &[KeyPress]) -> bool {
    keys.iter().any(KeyPress::modified)
}

/// The oldest Android API that takes `input keycombination`.
pub const KEYCOMBINATION_API: u32 = 33;

/// What an emulator too old for modifiers answers.
pub fn too_old(api: u32) -> String {
    format!(
        "Keys with Ctrl, Alt, Shift or Cmd need Android 13 (API {KEYCOMBINATION_API}) or later, \
         and this emulator runs API {api}. Plain keys work."
    )
}

fn flush(lines: &mut Vec<String>, plain: &mut Vec<u16>) {
    if !plain.is_empty() {
        lines.push(format!("input keyevent {}", spaced(plain)));
        plain.clear();
    }
}

fn spaced(codes: &[u16]) -> String {
    codes
        .iter()
        .map(u16::to_string)
        .collect::<Vec<_>>()
        .join(" ")
}

fn repeated(once: Vec<String>, repeat: u16) -> Vec<String> {
    let mut all = Vec::with_capacity(once.len() * usize::from(repeat));
    for _ in 0..repeat {
        all.extend(once.iter().cloned());
    }
    all
}

fn unknown(press: &KeyPress) -> String {
    format!("{press} isn't a key MaxHQ can press.")
}

/// Android's `user_rotation` for an orientation: the quarter turns the
/// screen makes, counterclockwise.
pub fn android_rotation(to: Orientation) -> u8 {
    match to {
        Orientation::Portrait => 0,
        Orientation::LandscapeLeft => 1,
        Orientation::PortraitUpsideDown => 2,
        Orientation::LandscapeRight => 3,
    }
}

/// The shell line that turns an emulator's screen and keeps it there.
pub fn android_turn(to: Orientation) -> String {
    format!(
        "settings put system accelerometer_rotation 0 && settings put system user_rotation {}",
        android_rotation(to)
    )
}

/// The orientation `dumpsys display` reports for the built-in display,
/// the first `mCurrentOrientation=` it prints.
pub fn orientation_from_dumpsys(dump: &str) -> Option<Orientation> {
    let (_, rest) = dump.split_once("mCurrentOrientation=")?;
    let rotation = rest.chars().next()?.to_digit(10)?;
    Orientation::ALL
        .into_iter()
        .find(|o| u32::from(android_rotation(*o)) == rotation)
}

#[cfg(test)]
mod tests;
