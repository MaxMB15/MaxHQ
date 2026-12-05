// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The lease tools' arguments: what each takes, and its checks. They lease
//! a test machine on the caller's own device and drive it. None takes a
//! device: an agent tests on another device by starting an agent there.

use std::path::PathBuf;

use maxhq_protocol::ids::LeaseId;
use maxhq_protocol::leases::{KeyPress, Orientation, TestKind, LONGEST_LEASE_MINUTES};
use serde_json::{json, Map, Value};

use super::agents::{id, number, text};
use super::{fields, Call, Tool};
use crate::leases::{
    log_pattern, LeaseCall, LogRead, DEFAULT_LOG_LINES, DEFAULT_RUN_SECONDS, DEFAULT_WAIT_SECONDS,
    MAX_KEYS, MAX_KEY_PRESSES, MAX_KEY_REPEAT, MAX_LOG_LINES, MAX_LOG_TEXT, MAX_RUN_SECONDS,
    MAX_WAIT_SECONDS,
};

/// The most arguments one `lease_run` command takes, with its subcommand.
const MAX_ARGS: usize = 64;

/// The keys `lease_run` names, as it lists them to agents.
const KEY_NAMES: &str = "Backspace, Delete, Enter, Tab, Escape, Space, Up, Down, Left, Right, \
                         Home, End, PageUp, PageDown, or a letter or digit";

/// What `orientation` takes besides the four ways up.
const CURRENT: &str = "current";

/// A short title for each lease tool.
pub(super) fn title(tool: Tool) -> &'static str {
    match tool {
        Tool::ListTestHosts => "List test hosts",
        Tool::LeaseOpen => "Lease a test machine",
        Tool::LeaseRun => "Run a command on a leased machine",
        Tool::LeaseScreenshot => "Screenshot a leased machine",
        Tool::LeaseInstall => "Install an app on a leased machine",
        Tool::LeasePair => "Pair the app on a leased Simulator with a test MaxHQ",
        Tool::LeaseClose => "End a lease",
        _ => unreachable!("not a lease tool"),
    }
}

/// What the agent reads about each lease tool.
pub(super) fn description(tool: Tool) -> &'static str {
    match tool {
        Tool::ListTestHosts => {
            "Lists the test machines this device hosts: iOS Simulators, Android emulators, \
             Linux containers and macOS VMs, with whether each is ready, what it lacks, and \
             how many wait for it. It also lists your leases, and which linked devices host \
             the kinds this one doesn't. To test on one of those, start an agent there with \
             start_agent and have it lease the machine."
        }
        Tool::LeaseOpen => {
            "Leases a test machine of one kind on this device for you alone, waiting in line \
             while it's busy. It answers the lease id and how to drive the machine. Drive a \
             Simulator or emulator with lease_run, lease_screenshot and lease_install, not with \
             xcrun simctl, idb or adb. Close the lease with lease_close when you're done, so \
             the next caller gets the machine."
        }
        Tool::LeaseRun => {
            "Runs one command on a leased machine and answers its exit code and output. On a \
             Simulator or emulator it's one agent-device command, such as [\"snapshot\", \"-i\"] \
             or [\"press\", \"@e3\"]: MaxHQ adds the flags that pick the machine, and refuses \
             commands it doesn't allow. On a Linux container it's one program and its \
             arguments, run as the test user. Output past 64 KiB is cut. On a Simulator or \
             emulator it can press keys or turn the screen instead: {\"keys\": [\"Backspace\"], \
             \"repeat\": 5} deletes five characters, {\"keys\": [\"Cmd+A\", \"Backspace\"]} \
             clears a field on iOS (Ctrl+A on Android, where keys with modifiers need Android \
             13), {\"orientation\": \"landscape-left\"} turns the screen, and \"current\" says \
             which way it is. Keys go to the focused field as a hardware keyboard's do, so iOS \
             may hide its on-screen keyboard. On a Simulator or emulator it also reads the app \
             log that [\"logs\", \"start\"] keeps, which no command can: {\"logs\": {\"lines\": \
             200, \"match\": \"(?i)error\"}} answers the newest 200 lines that match, oldest \
             first, with how many matched. Set a mark with [\"logs\", \"mark\", \"<text>\"] \
             before the steps you test, then add \"since_mark\": \"<text>\" to read only what \
             came after it."
        }
        Tool::LeaseScreenshot => {
            "Takes a PNG of a leased machine's screen, scaled to at most 1280 pixels on its \
             long edge, and shows it to you."
        }
        Tool::LeaseInstall => {
            "Installs an app on a leased machine from your working folder: a .app folder or \
             .ipa for a Simulator, an .apk for an emulator, or any file or folder for a Linux \
             container, up to 4 GiB."
        }
        Tool::LeasePair => {
            "Starts a throwaway test MaxHQ beside a leased iOS Simulator, for testing the MaxHQ \
             phone app's real screens, and answers a pairing code for the app. The test maxd \
             runs inside the macOS VM with no one's data, starts empty, and listens on the \
             VM's loopback alone, so only the Simulator reaches it. Pair with lease_run \
             [\"open\", <code>], or paste the code on the app's Scan screen. Calling it again \
             starts a fresh one, and lease_close stops it. Give `maxd` to run your own macOS \
             build of maxd from your working folder instead of the VM's own. Only an iOS \
             Simulator lease in the macOS VM pairs."
        }
        Tool::LeaseClose => "Ends one of your leases and frees the machine for the next caller.",
        _ => unreachable!("not a lease tool"),
    }
}

/// The JSON schema for each lease tool's arguments.
pub(super) fn input_schema(tool: Tool) -> Value {
    let lease =
        json!({"type": "string", "minLength": 1, "description": "The lease id lease_open gave."});
    let ways: Vec<&str> = Orientation::ALL
        .map(Orientation::name)
        .into_iter()
        .chain([CURRENT])
        .collect();
    let (properties, required) = match tool {
        Tool::ListTestHosts => (json!({}), json!([])),
        Tool::LeaseOpen => (
            json!({
                "kind": {
                    "type": "string",
                    "enum": TestKind::ALL.map(TestKind::name),
                    "description": "The kind of machine.",
                },
                "minutes": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": LONGEST_LEASE_MINUTES,
                    "description": "How long the lease lasts. The device's default when left out.",
                },
                "wait_seconds": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": MAX_WAIT_SECONDS,
                    "description": format!("How long to wait while the machine is busy, {DEFAULT_WAIT_SECONDS} when left out."),
                },
            }),
            json!(["kind"]),
        ),
        Tool::LeaseRun => (
            json!({
                "lease": lease,
                "command": {
                    "type": "array",
                    "items": {"type": "string"},
                    "minItems": 1,
                    "maxItems": MAX_ARGS,
                    "description": "The command and its arguments, one per item. Give this, `keys`, `orientation` or `logs`.",
                },
                "keys": {
                    "type": "array",
                    "items": {"type": "string"},
                    "minItems": 1,
                    "maxItems": MAX_KEYS,
                    "description": format!(
                        "Keys to press in order on a Simulator or emulator, such as [\"Cmd+Z\"] or \
                         [\"Shift+Left\", \"Shift+Left\", \"Delete\"]. A key is {KEY_NAMES}, after \
                         any of Ctrl+, Alt+, Shift+ and Cmd+."
                    ),
                },
                "repeat": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": MAX_KEY_REPEAT,
                    "description": format!("How many times over to press `keys`, 1 when left out, and at most {MAX_KEY_PRESSES} presses in all."),
                },
                "orientation": {
                    "type": "string",
                    "enum": ways,
                    "description": "Turns a Simulator's or emulator's screen this way, or with \"current\" says which way it is.",
                },
                "logs": {
                    "type": "object",
                    "properties": {
                        "lines": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": MAX_LOG_LINES,
                            "description": format!("How many of the newest lines that match to answer, {DEFAULT_LOG_LINES} when left out."),
                        },
                        "match": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": MAX_LOG_TEXT,
                            "description": "A regular expression a line must match, such as \"(?i)error|fatal\".",
                        },
                        "since_mark": {
                            "type": "string",
                            "minLength": 1,
                            "maxLength": MAX_LOG_TEXT,
                            "description": "Reads only after the newest mark with this text, which [\"logs\", \"mark\", \"<text>\"] sets.",
                        },
                    },
                    "additionalProperties": false,
                    "description": "Reads the app log on a Simulator or emulator instead of running a command. {} answers its newest lines.",
                },
                "timeout_seconds": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": MAX_RUN_SECONDS,
                    "description": format!("How long it may run, {DEFAULT_RUN_SECONDS} when left out."),
                },
            }),
            json!(["lease"]),
        ),
        Tool::LeaseScreenshot | Tool::LeaseClose => (json!({"lease": lease}), json!(["lease"])),
        Tool::LeaseInstall => (
            json!({
                "lease": lease,
                "path": {
                    "type": "string",
                    "minLength": 1,
                    "description": "The app, absolute or relative to your working folder.",
                },
            }),
            json!(["lease", "path"]),
        ),
        Tool::LeasePair => (
            json!({
                "lease": lease,
                "maxd": {
                    "type": "string",
                    "minLength": 1,
                    "description": "A macOS maxd you built, absolute or relative to your working folder. The VM's own when left out.",
                },
            }),
            json!(["lease"]),
        ),
        _ => unreachable!("not a lease tool"),
    };
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

/// Checks a lease tool's arguments.
pub(super) fn parse(tool: Tool, arguments: &Value) -> Result<Call, String> {
    let args = &fields(arguments)?;
    let lease = || id(args, "lease")?.ok_or_else(|| "Give a `lease`.".to_owned());
    Ok(Call::Lease(match tool {
        Tool::ListTestHosts => LeaseCall::ListTestHosts,
        Tool::LeaseOpen => LeaseCall::Open {
            kind: kind(args)?,
            minutes: number(args, "minutes", 1, LONGEST_LEASE_MINUTES.into())?
                .map(|minutes| minutes as u16),
            wait_seconds: number(args, "wait_seconds", 0, MAX_WAIT_SECONDS.into())?
                .map_or(DEFAULT_WAIT_SECONDS, |seconds| seconds as u16),
        },
        Tool::LeaseRun => run(args, lease()?)?,
        Tool::LeaseScreenshot => LeaseCall::Screenshot { lease: lease()? },
        Tool::LeaseInstall => LeaseCall::Install {
            lease: lease()?,
            source: PathBuf::from(text(args, "path")?.ok_or("Give a `path`.")?),
        },
        Tool::LeasePair => LeaseCall::Pair {
            lease: lease()?,
            maxd: text(args, "maxd")?.map(PathBuf::from),
        },
        Tool::LeaseClose => LeaseCall::Close { lease: lease()? },
        _ => unreachable!("not a lease tool"),
    }))
}

/// The kind `lease_open` asks for. Spaces and dashes read as underscores.
fn kind(args: &Map<String, Value>) -> Result<TestKind, String> {
    let named = text(args, "kind")?.ok_or("Give a `kind`.")?;
    TestKind::named(&named.to_lowercase().replace([' ', '-'], "_")).ok_or_else(|| {
        let kinds = TestKind::ALL.map(TestKind::name).join(", ");
        format!("`kind` can't be {named:?}. It's one of {kinds}.")
    })
}

/// What `lease_run` does: runs a command, presses keys, turns the screen
/// or reads the app log, whichever one it's given.
fn run(args: &Map<String, Value>, lease: LeaseId) -> Result<LeaseCall, String> {
    let given = |name: &str| !matches!(args.get(name), None | Some(Value::Null));
    let timeout_seconds = number(args, "timeout_seconds", 1, MAX_RUN_SECONDS.into())?
        .map_or(DEFAULT_RUN_SECONDS, |seconds| seconds as u32);
    let asked = ["command", "keys", "orientation", "logs"]
        .into_iter()
        .filter(|name| given(name))
        .count();
    if asked > 1 {
        return Err(
            "Give one of `command`, `keys`, `orientation` and `logs`, not more.".to_owned(),
        );
    }
    if given("repeat") && !given("keys") {
        return Err("`repeat` goes with `keys`.".to_owned());
    }
    if given("keys") {
        let keys = keys(args)?;
        let repeat = number(args, "repeat", 1, MAX_KEY_REPEAT.into())?.map_or(1, |n| n as u16);
        let presses = keys.len() * usize::from(repeat);
        if presses > MAX_KEY_PRESSES {
            return Err(format!(
                "That's {presses} presses, and one call takes at most {MAX_KEY_PRESSES}."
            ));
        }
        return Ok(LeaseCall::Keys {
            lease,
            keys,
            repeat,
            timeout_seconds,
        });
    }
    if given("orientation") {
        return Ok(LeaseCall::Rotate {
            lease,
            to: orientation(args)?,
            timeout_seconds,
        });
    }
    if given("logs") {
        return Ok(LeaseCall::Logs {
            lease,
            read: logs(args)?,
        });
    }
    if !given("command") {
        return Err("Give a `command`, `keys`, an `orientation` or `logs`.".to_owned());
    }
    Ok(LeaseCall::Run {
        lease,
        command: command(args)?,
        timeout_seconds,
    })
}

/// What `lease_run` reads from the app log. The pattern is checked here,
/// so a bad one fails before the lease is used.
fn logs(args: &Map<String, Value>) -> Result<LogRead, String> {
    const FIELDS: [&str; 3] = ["lines", "match", "since_mark"];
    let Some(Value::Object(logs)) = args.get("logs") else {
        return Err("Give `logs` as an object, such as {\"lines\": 200}.".to_owned());
    };
    if let Some(other) = logs.keys().find(|name| !FIELDS.contains(&name.as_str())) {
        return Err(format!(
            "`logs` takes `lines`, `match` and `since_mark`, not `{other}`."
        ));
    }
    let lines = number(logs, "lines", 1, MAX_LOG_LINES.into())?
        .map_or(DEFAULT_LOG_LINES, |lines| lines as u16);
    // A pattern's spaces may be what it matches, so it isn't trimmed.
    let matching = match logs.get("match") {
        None | Some(Value::Null) => None,
        Some(Value::String(pattern)) if pattern.is_empty() => {
            return Err("`match` can't be empty.".to_owned());
        }
        Some(Value::String(pattern)) => {
            log_pattern(pattern)?;
            Some(pattern.clone())
        }
        Some(_) => return Err("`match` must be text.".to_owned()),
    };
    let since_mark = text(logs, "since_mark")?;
    if since_mark
        .as_ref()
        .is_some_and(|mark| mark.chars().count() > MAX_LOG_TEXT)
    {
        return Err(format!(
            "`since_mark` is longer than {MAX_LOG_TEXT} characters."
        ));
    }
    Ok(LogRead {
        lines,
        matching,
        since_mark,
    })
}

/// The keys `lease_run` presses, each read as `Cmd+Z` is.
fn keys(args: &Map<String, Value>) -> Result<Vec<KeyPress>, String> {
    let Some(Value::Array(keys)) = args.get("keys") else {
        return Err("Give `keys` as a list, such as [\"Cmd+A\", \"Backspace\"].".to_owned());
    };
    if keys.is_empty() || keys.len() > MAX_KEYS {
        return Err(format!("`keys` takes 1 to {MAX_KEYS} keys."));
    }
    keys.iter()
        .map(|key| {
            let Value::String(text) = key else {
                return Err("Each of `keys` must be text, such as \"Cmd+Z\".".to_owned());
            };
            KeyPress::parse(text.trim()).ok_or_else(|| {
                format!(
                    "{text:?} isn't a key. A key is {KEY_NAMES}, after any of Ctrl+, Alt+, \
                     Shift+ and Cmd+, such as \"Shift+Left\"."
                )
            })
        })
        .collect()
}

/// The way `lease_run` turns the screen, none to say which way it is.
fn orientation(args: &Map<String, Value>) -> Result<Option<Orientation>, String> {
    let named = text(args, "orientation")?.ok_or("Give an `orientation`.")?;
    if named.eq_ignore_ascii_case(CURRENT) {
        return Ok(None);
    }
    Orientation::named(&named).map(Some).ok_or_else(|| {
        let ways = Orientation::ALL.map(Orientation::name).join(", ");
        format!("`orientation` can't be {named:?}. It's one of {ways} or {CURRENT}.")
    })
}

/// The command `lease_run` runs, as a list of words.
fn command(args: &Map<String, Value>) -> Result<Vec<String>, String> {
    let Some(Value::Array(words)) = args.get("command") else {
        return Err("Give a `command`, as a list of its words.".to_owned());
    };
    if words.is_empty() || words.len() > MAX_ARGS {
        return Err(format!("`command` takes 1 to {MAX_ARGS} words."));
    }
    words
        .iter()
        .map(|word| match word {
            Value::String(word) => Ok(word.clone()),
            _ => Err("Each word of `command` must be text.".to_owned()),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lease() -> LeaseId {
        LeaseId::derive("lease")
    }

    #[test]
    fn an_open_names_a_kind_and_may_say_how_long() {
        assert_eq!(
            Tool::LeaseOpen.parse(&json!({"kind": "iOS Simulator"})),
            Ok(Call::Lease(LeaseCall::Open {
                kind: TestKind::IosSimulator,
                minutes: None,
                wait_seconds: DEFAULT_WAIT_SECONDS,
            }))
        );
        assert_eq!(
            Tool::LeaseOpen.parse(&json!({"kind": "linux", "minutes": 60, "wait_seconds": 0})),
            Ok(Call::Lease(LeaseCall::Open {
                kind: TestKind::Linux,
                minutes: Some(60),
                wait_seconds: 0,
            }))
        );
        let refused = |arguments: Value| Tool::LeaseOpen.parse(&arguments).expect_err("refused");
        assert!(refused(json!({})).contains("`kind`"));
        assert!(refused(json!({"kind": "windows"})).contains("android_emulator"));
        assert!(refused(json!({"kind": "linux", "minutes": 241})).contains("`minutes`"));
        assert!(refused(json!({"kind": "linux", "wait_seconds": 601})).contains("`wait_seconds`"));
    }

    #[test]
    fn a_run_takes_a_command_as_words() {
        let id = lease().to_string();
        assert_eq!(
            Tool::LeaseRun.parse(&json!({"lease": id, "command": ["press", "@e3"]})),
            Ok(Call::Lease(LeaseCall::Run {
                lease: lease(),
                command: vec!["press".into(), "@e3".into()],
                timeout_seconds: DEFAULT_RUN_SECONDS,
            }))
        );
        let refused = |arguments: Value| Tool::LeaseRun.parse(&arguments).expect_err("refused");
        assert!(refused(json!({"lease": id, "command": "snapshot -i"})).contains("`command`"));
        assert!(refused(json!({"lease": id, "command": []})).contains("`command`"));
        assert!(refused(json!({"lease": id, "command": ["press", 3]})).contains("text"));
        assert!(refused(json!({"lease": id, "command": vec!["a"; MAX_ARGS + 1]})).contains("1 to"));
        assert!(
            refused(json!({"lease": id, "command": ["a"], "timeout_seconds": 601}))
                .contains("`timeout_seconds`")
        );
        assert!(refused(json!({"lease": "nope", "command": ["a"]})).contains("valid id"));
        assert!(refused(json!({"command": ["a"]})).contains("`lease`"));
    }

    #[test]
    fn a_run_presses_keys_with_modifiers_and_a_repeat() {
        let id = lease().to_string();
        let press = |text: &str| KeyPress::parse(text).unwrap();
        assert_eq!(
            Tool::LeaseRun.parse(&json!({"lease": id, "keys": ["Backspace"], "repeat": 5})),
            Ok(Call::Lease(LeaseCall::Keys {
                lease: lease(),
                keys: vec![press("Backspace")],
                repeat: 5,
                timeout_seconds: DEFAULT_RUN_SECONDS,
            }))
        );
        assert_eq!(
            Tool::LeaseRun.parse(&json!({
                "lease": id,
                "keys": ["cmd+a", " Backspace ", "Shift+Left", "Ctrl+Z"],
                "timeout_seconds": 30,
            })),
            Ok(Call::Lease(LeaseCall::Keys {
                lease: lease(),
                keys: vec![
                    press("Cmd+A"),
                    press("Backspace"),
                    press("Shift+Left"),
                    press("Ctrl+Z")
                ],
                repeat: 1,
                timeout_seconds: 30,
            }))
        );
        let refused = |arguments: Value| Tool::LeaseRun.parse(&arguments).expect_err("refused");
        assert!(refused(json!({"lease": id, "keys": "Backspace"})).contains("as a list"));
        assert!(refused(json!({"lease": id, "keys": []})).contains("1 to 64"));
        assert!(refused(json!({"lease": id, "keys": vec!["a"; MAX_KEYS + 1]})).contains("1 to 64"));
        assert!(refused(json!({"lease": id, "keys": [8]})).contains("must be text"));
        let unknown = refused(json!({"lease": id, "keys": ["Hyper+Q"]}));
        assert!(unknown.contains("\"Hyper+Q\" isn't a key") && unknown.contains("PageDown"));
        assert!(refused(json!({"lease": id, "keys": ["a"], "repeat": 0})).contains("`repeat`"));
        assert!(refused(json!({"lease": id, "keys": ["a"], "repeat": 501})).contains("`repeat`"));
        assert!(
            refused(json!({"lease": id, "keys": ["a", "b"], "repeat": 300}))
                .contains("600 presses")
        );
        assert!(refused(json!({"lease": id, "command": ["a"], "repeat": 2})).contains("`keys`"));
    }

    #[test]
    fn a_run_turns_the_screen_or_says_which_way_it_is() {
        let id = lease().to_string();
        for (named, to) in [
            ("landscape-left", Some(Orientation::LandscapeLeft)),
            ("Landscape_Right", Some(Orientation::LandscapeRight)),
            ("portrait", Some(Orientation::Portrait)),
            (
                "portrait-upside-down",
                Some(Orientation::PortraitUpsideDown),
            ),
            ("current", None),
            ("Current", None),
        ] {
            assert_eq!(
                Tool::LeaseRun.parse(&json!({"lease": id, "orientation": named})),
                Ok(Call::Lease(LeaseCall::Rotate {
                    lease: lease(),
                    to,
                    timeout_seconds: DEFAULT_RUN_SECONDS,
                })),
                "{named}"
            );
        }
        let refused = |arguments: Value| Tool::LeaseRun.parse(&arguments).expect_err("refused");
        let sideways = refused(json!({"lease": id, "orientation": "sideways"}));
        assert!(sideways.contains("landscape-left") && sideways.contains("current"));
        assert!(refused(json!({"lease": id, "orientation": 90})).contains("text"));
    }

    #[test]
    fn a_run_does_one_thing() {
        let id = lease().to_string();
        let refused = |arguments: Value| Tool::LeaseRun.parse(&arguments).expect_err("refused");
        let none = refused(json!({"lease": id}));
        assert!(
            none.contains("`command`") && none.contains("`keys`") && none.contains("`logs`"),
            "{none}"
        );
        assert!(refused(json!({"lease": id, "command": null})).contains("`orientation`"));
        for both in [
            json!({"lease": id, "command": ["a"], "keys": ["Tab"]}),
            json!({"lease": id, "keys": ["Tab"], "orientation": "portrait"}),
            json!({"lease": id, "command": ["a"], "orientation": "current"}),
            json!({"lease": id, "command": ["a"], "logs": {}}),
            json!({"lease": id, "keys": ["Tab"], "logs": {}}),
        ] {
            assert!(refused(both).contains("not more"));
        }
        let schema = input_schema(Tool::LeaseRun);
        assert_eq!(schema["required"], json!(["lease"]));
        for name in ["command", "keys", "repeat", "orientation", "logs"] {
            assert!(schema["properties"][name].is_object(), "{name}");
        }
        assert_eq!(
            schema["properties"]["orientation"]["enum"][4],
            json!("current")
        );
        let said = description(Tool::LeaseRun);
        assert!(said.contains("\"keys\"") && said.contains("\"orientation\""));
        assert!(
            said.contains("\"logs\"") && said.contains("since_mark"),
            "{said}"
        );
    }

    #[test]
    fn a_run_reads_the_app_log() {
        let id = lease().to_string();
        let read = |lines, matching: Option<&str>, since_mark: Option<&str>| {
            Ok(Call::Lease(LeaseCall::Logs {
                lease: lease(),
                read: LogRead {
                    lines,
                    matching: matching.map(str::to_owned),
                    since_mark: since_mark.map(str::to_owned),
                },
            }))
        };
        assert_eq!(
            Tool::LeaseRun.parse(&json!({"lease": id, "logs": {}})),
            read(DEFAULT_LOG_LINES, None, None)
        );
        // A pattern keeps its spaces; a mark is trimmed as agent-device
        // trims it. A timeout means nothing to a read.
        assert_eq!(
            Tool::LeaseRun.parse(&json!({
                "lease": id,
                "logs": {"lines": 50, "match": " (?i)error ", "since_mark": " tap "},
                "timeout_seconds": 30,
            })),
            read(50, Some(" (?i)error "), Some("tap"))
        );
        assert_eq!(
            Tool::LeaseRun.parse(&json!({
                "lease": id,
                "logs": {"lines": null, "match": null, "since_mark": null},
            })),
            read(DEFAULT_LOG_LINES, None, None)
        );
        let wide = "é".repeat(MAX_LOG_TEXT);
        assert_eq!(
            Tool::LeaseRun.parse(&json!({
                "lease": id,
                "logs": {"lines": MAX_LOG_LINES, "match": wide, "since_mark": wide},
            })),
            read(MAX_LOG_LINES, Some(&wide), Some(&wide))
        );

        let refused = |logs: Value| {
            Tool::LeaseRun
                .parse(&json!({"lease": id, "logs": logs}))
                .expect_err("refused")
        };
        assert!(
            refused(json!({"lines": 0})).contains("`lines` must be a whole number from 1 to 2000")
        );
        assert!(refused(json!({"lines": 2001})).contains("`lines`"));
        assert!(refused(json!("error")).contains("`logs` as an object"));
        assert!(refused(json!(["lines"])).contains("`logs` as an object"));
        let unknown = refused(json!({"grep": "error"}));
        assert!(unknown.contains("not `grep`"), "{unknown}");
        assert!(refused(json!({"match": ""})).contains("`match` can't be empty"));
        assert!(refused(json!({"match": 3})).contains("`match` must be text"));
        assert!(refused(json!({"match": "("})).contains("unclosed group"));
        assert!(refused(json!({"match": r"\w{1000}"})).contains("too complex"));
        let long = "a".repeat(MAX_LOG_TEXT + 1);
        assert!(refused(json!({"match": long})).contains("longer than 200"));
        assert!(refused(json!({"since_mark": long})).contains("`since_mark` is longer than 200"));
        assert!(refused(json!({"since_mark": 3})).contains("`since_mark` must be text"));
        assert!(Tool::LeaseRun
            .parse(&json!({"lease": id, "logs": {}, "repeat": 2}))
            .expect_err("refused")
            .contains("`keys`"));

        let schema = input_schema(Tool::LeaseRun);
        let logs = &schema["properties"]["logs"];
        assert_eq!(logs["type"], json!("object"));
        assert_eq!(logs["additionalProperties"], json!(false));
        assert_eq!(logs["properties"]["lines"]["maximum"], json!(MAX_LOG_LINES));
        assert_eq!(
            logs["properties"]["match"]["maxLength"],
            json!(MAX_LOG_TEXT)
        );
        assert_eq!(
            logs["properties"]["since_mark"]["maxLength"],
            json!(MAX_LOG_TEXT)
        );
    }

    #[test]
    fn the_other_tools_name_a_lease() {
        let id = lease().to_string();
        assert_eq!(
            Tool::LeaseInstall.parse(&json!({"lease": id, "path": "build/App.app"})),
            Ok(Call::Lease(LeaseCall::Install {
                lease: lease(),
                source: PathBuf::from("build/App.app"),
            }))
        );
        assert!(Tool::LeaseInstall.parse(&json!({"lease": id})).is_err());
        assert_eq!(
            Tool::LeasePair.parse(&json!({"lease": id})),
            Ok(Call::Lease(LeaseCall::Pair {
                lease: lease(),
                maxd: None,
            }))
        );
        assert_eq!(
            Tool::LeasePair.parse(&json!({"lease": id, "maxd": "target/debug/maxd"})),
            Ok(Call::Lease(LeaseCall::Pair {
                lease: lease(),
                maxd: Some(PathBuf::from("target/debug/maxd")),
            }))
        );
        assert!(Tool::LeasePair
            .parse(&json!({"lease": id, "maxd": 3}))
            .is_err());
        assert!(Tool::LeasePair.parse(&json!({})).is_err());
        let schema = input_schema(Tool::LeasePair);
        assert_eq!(schema["required"], json!(["lease"]));
        assert!(schema["properties"]["maxd"].is_object());
        assert_eq!(
            Tool::LeaseScreenshot.parse(&json!({"lease": id})),
            Ok(Call::Lease(LeaseCall::Screenshot { lease: lease() }))
        );
        assert_eq!(
            Tool::LeaseClose.parse(&json!({"lease": id})),
            Ok(Call::Lease(LeaseCall::Close { lease: lease() }))
        );
        assert_eq!(
            Tool::ListTestHosts.parse(&Value::Null),
            Ok(Call::Lease(LeaseCall::ListTestHosts))
        );
    }

    #[test]
    fn the_lease_tools_reach_keys_but_not_the_agent_permission() {
        for tool in Tool::LEASES {
            assert_eq!(Tool::named(tool.name()), Some(tool));
            assert!(Tool::ALL.contains(&tool));
            assert!(tool.for_key() && !tool.runs_agents());
        }
        for call in [
            LeaseCall::ListTestHosts,
            LeaseCall::Close { lease: lease() },
        ] {
            let call = Call::Lease(call);
            assert_eq!(call.device(), None);
            assert!(Tool::LEASES.contains(&call.tool()));
        }
    }
}
