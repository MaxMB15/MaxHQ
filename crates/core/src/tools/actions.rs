// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! `request_action`, which every agent MaxHQ runs gets: it asks the user to
//! do something only they can, outside the chat, such as plug a phone in
//! or type an address. What it takes and checks, what it answers, the
//! notes that wake the agent once the user acts, and the checks a typed
//! value gets. `maxd` keeps the action and its clocks.

use std::net::{IpAddr, SocketAddr};

use maxhq_protocol::actions::{
    ActionNeed, UsbPlatform, ValueAsk, ValueKind, MAX_FALLBACK, MAX_FALLBACK_MINUTES,
    MAX_HOLD_SECONDS, MAX_LABEL, MAX_STEPS, MAX_TITLE, MAX_VALUE, MAX_WHY,
};
use maxhq_protocol::leases::TestKind;
use serde_json::{json, Map, Value};

use super::agents::{named, number, text};
use super::{fields, Call};

/// The most characters an action's key may have.
pub const MAX_KEY: usize = 64;

/// A call to `request_action`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ActionCall {
    /// Ask the user.
    Ask(Box<Ask>),
    /// Withdraw an earlier action, by the id it gave.
    Withdraw(String),
}

/// An action to ask, as the agent gave it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ask {
    /// A short imperative.
    pub title: String,
    /// What it unblocks.
    pub why: String,
    /// The steps, as Markdown, or empty.
    pub steps: String,
    /// The device the user acts on, by id or name, or none for the
    /// agent's own.
    pub place: Option<String>,
    /// The value to collect, if any.
    pub value: Option<ValueAsk>,
    /// The check MaxHQ runs by itself, if any.
    pub check: Option<CheckAsk>,
    /// Whether the agent can go on without it.
    pub need: ActionNeed,
    /// What the agent does without it, for an optional action.
    pub fallback: Option<String>,
    /// Minutes before the fallback, or none for the device's default.
    pub fallback_after: Option<u16>,
    /// Seconds the call waits for a quick answer, or none for the
    /// device's default when a value is asked and 0 otherwise.
    pub wait: Option<u16>,
    /// A stable name, so asking again finds it.
    pub key: Option<String>,
}

/// A check MaxHQ runs by itself, as the agent named it. A device is still
/// a name or an id here, which `maxd` looks up.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CheckAsk {
    /// A phone on USB.
    UsbDevice(UsbPlatform),
    /// Another device's `maxd` answers.
    DeviceOnline(String),
    /// A test host of this kind is ready.
    TestHost(TestKind),
    /// Something listens at `host:port`.
    PortOpen {
        /// The host.
        host: String,
        /// The port.
        port: u16,
    },
    /// A path exists.
    PathExists(String),
}

/// The tool's short title.
pub(super) const TITLE: &str = "Ask the user to do something";

/// What the agent reads about the tool.
pub(super) const DESCRIPTION: &str = "Ask the user to do something only they can, outside the \
     chat: plug a phone into a computer, type an IP address or a password, sign in somewhere, \
     switch a device on. Use it instead of asking in your reply or with a question tool \
     whenever the user has to act or give you a value. Try what you can do yourself first, and \
     put several steps in one action rather than asking several times. The user sees a card \
     with `title`, `why` and `steps` in their Needs you list, and gets a notification and \
     reminders. An action is required unless you say otherwise: end your turn right after the \
     call, and MaxHQ wakes you with the answer when the user acts. Don't poll, wait or ask \
     again, and don't treat silence as a yes. Mark it `need: optional` only when you have a \
     real fallback, and say what it is in `fallback`, such as \"use the Pixel 8 emulator\": go \
     on with other work, and if the user hasn't acted by `fallback_after_minutes` (30 unless \
     the user changed it), MaxHQ wakes you to take it. Ask for a value with `value`. A `secret` \
     value never reaches the chat: you get the path of a file only the user's account can \
     read, so use it from the file and never print it. When asking for a value, the call waits \
     up to a minute for a quick answer. When MaxHQ can see the result itself, give `done_when` \
     and it finishes the action on its own. Give a `key` such as `iphone-usb`, so asking again \
     returns the earlier answer instead of a new card. Withdraw an action you no longer need \
     with `withdraw` and its id. Only a few may be open at once, 3 unless the user changed it, \
     so combine them.";

/// The tool's argument schema.
pub(super) fn input_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "title": {"type": "string", "minLength": 1, "maxLength": MAX_TITLE, "description": "A short imperative, such as \"Plug your iPhone into this Mac\"."},
            "why": {"type": "string", "minLength": 1, "maxLength": MAX_WHY, "description": "What it unblocks, in one sentence."},
            "steps": {"type": "string", "maxLength": MAX_STEPS, "description": "Numbered steps or details, as Markdown. Links are fine, HTML isn't."},
            "where": {"type": "string", "minLength": 1, "description": "The device the user acts on, by the id or name list_targets gives. Leave it out for the one you run on."},
            "value": {
                "type": "object",
                "properties": {
                    "label": {"type": "string", "minLength": 1, "maxLength": MAX_LABEL, "description": "What the field is for, such as \"Printer IP address\"."},
                    "kind": {"type": "string", "enum": ["text", "ip", "url", "path", "number", "secret"], "description": "What it takes. `secret` comes back as a file path, never as text."},
                    "placeholder": {"type": "string", "maxLength": MAX_LABEL, "description": "An example for the empty field."},
                },
                "required": ["label", "kind"],
                "additionalProperties": false,
                "description": "A value for the user to type.",
            },
            "done_when": {
                "type": "object",
                "properties": {
                    "check": {"type": "string", "enum": ["usb_device", "device_online", "test_host", "port_open", "path_exists"]},
                    "platform": {"type": "string", "enum": ["ios", "android"], "description": "For usb_device: which phones count."},
                    "device": {"type": "string", "description": "For device_online: the device, by the id or name list_targets gives."},
                    "kind": {"type": "string", "enum": ["ios_simulator", "android_emulator", "linux", "macos"], "description": "For test_host: the kind that must be ready."},
                    "address": {"type": "string", "description": "For port_open: host:port."},
                    "path": {"type": "string", "description": "For path_exists: an absolute path on the device the user acts on."},
                },
                "required": ["check"],
                "additionalProperties": false,
                "description": "One check MaxHQ runs by itself that finishes the action once it passes.",
            },
            "need": {"type": "string", "enum": ["required", "optional"], "description": "required, the default, when you can't go on without it; optional when you have a fallback."},
            "fallback": {"type": "string", "minLength": 1, "maxLength": MAX_FALLBACK, "description": "With need optional: what you do without it."},
            "fallback_after_minutes": {"type": "integer", "minimum": 1, "maximum": MAX_FALLBACK_MINUTES, "description": "With need optional: how long the user has before you take the fallback."},
            "wait_seconds": {"type": "integer", "minimum": 0, "maximum": MAX_HOLD_SECONDS, "description": "How long the call waits for a quick answer. A minute by default when a value is asked, 0 otherwise."},
            "key": {"type": "string", "minLength": 1, "maxLength": MAX_KEY, "description": "A stable name, such as iphone-usb, so asking again returns the earlier answer."},
            "withdraw": {"type": "string", "minLength": 1, "description": "Withdraw an earlier action by its id instead of asking. Give nothing else."},
        },
        "additionalProperties": false,
    })
}

/// Checks the tool's arguments.
pub(super) fn parse(arguments: &Value) -> Result<Call, String> {
    let args = fields(arguments)?;
    if let Some(id) = text(&args, "withdraw")? {
        return Ok(Call::RequestAction(ActionCall::Withdraw(id)));
    }
    let title = limited(&args, "title", MAX_TITLE)?.ok_or("Give a `title`.")?;
    let why = limited(&args, "why", MAX_WHY)?
        .ok_or("Give a `why`: what the action unblocks, in one sentence.")?;
    let steps = limited(&args, "steps", MAX_STEPS)?.unwrap_or_default();
    let need = match text(&args, "need")?.as_deref() {
        None | Some("required") => ActionNeed::Required,
        Some("optional") => ActionNeed::Optional,
        Some(other) => {
            return Err(format!(
                "`need` can't be {other:?}. Give required or optional."
            ))
        }
    };
    let fallback = limited(&args, "fallback", MAX_FALLBACK)?;
    let fallback_after = number(
        &args,
        "fallback_after_minutes",
        1,
        MAX_FALLBACK_MINUTES.into(),
    )?
    .map(|minutes| minutes as u16);
    match need {
        ActionNeed::Optional if fallback.is_none() => {
            return Err(
                "An optional action needs a `fallback`: what you do without it. If \
                        you have none, leave `need` out, which makes it required."
                    .into(),
            );
        }
        ActionNeed::Required if fallback.is_some() || fallback_after.is_some() => {
            return Err(
                "Only an optional action takes a `fallback`. Give `need: optional` \
                        with it, or leave the fallback out."
                    .into(),
            );
        }
        _ => {}
    }
    let key = limited(&args, "key", MAX_KEY)?;
    Ok(Call::RequestAction(ActionCall::Ask(Box::new(Ask {
        title,
        why,
        steps,
        place: text(&args, "where")?,
        value: value(&args)?,
        check: check(&args)?,
        need,
        fallback,
        fallback_after,
        wait: number(&args, "wait_seconds", 0, MAX_HOLD_SECONDS.into())?.map(|s| s as u16),
        key,
    }))))
}

/// A text argument no longer than `most` characters.
fn limited(args: &Map<String, Value>, name: &str, most: usize) -> Result<Option<String>, String> {
    let found = text(args, name)?;
    if found
        .as_ref()
        .is_some_and(|text| text.chars().count() > most)
    {
        return Err(format!("`{name}` is longer than {most} characters."));
    }
    Ok(found)
}

/// The value to collect, if the call asks for one.
fn value(args: &Map<String, Value>) -> Result<Option<ValueAsk>, String> {
    let fields = match args.get("value") {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Object(fields)) => fields,
        Some(_) => return Err("`value` must be an object with a label and a kind.".into()),
    };
    let label = limited(fields, "label", MAX_LABEL)?.ok_or("Give the value a `label`.")?;
    let kind = named::<ValueKind>(fields, "kind")?
        .ok_or("Give the value a `kind`: text, ip, url, path, number or secret.")?;
    Ok(Some(ValueAsk {
        label,
        kind,
        placeholder: limited(fields, "placeholder", MAX_LABEL)?,
    }))
}

/// The check MaxHQ runs by itself, if the call names one.
fn check(args: &Map<String, Value>) -> Result<Option<CheckAsk>, String> {
    let fields = match args.get("done_when") {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Object(fields)) => fields,
        Some(_) => return Err("`done_when` must be an object with a `check`.".into()),
    };
    let check = text(fields, "check")?.ok_or("Give `done_when` a `check`.")?;
    let need = |name: &str| {
        text(fields, name)?.ok_or_else(|| format!("`done_when` with {check} needs `{name}`."))
    };
    Ok(Some(match check.as_str() {
        "usb_device" => match need("platform")?.as_str() {
            "ios" => CheckAsk::UsbDevice(UsbPlatform::Ios),
            "android" => CheckAsk::UsbDevice(UsbPlatform::Android),
            other => {
                return Err(format!(
                    "`platform` can't be {other:?}. Give ios or android."
                ))
            }
        },
        "device_online" => CheckAsk::DeviceOnline(need("device")?),
        "test_host" => {
            need("kind")?;
            CheckAsk::TestHost(named::<TestKind>(fields, "kind")?.ok_or("Give a `kind`.")?)
        }
        "port_open" => {
            let address = need("address")?;
            let (host, port) = address
                .rsplit_once(':')
                .and_then(|(host, port)| Some((host, port.parse::<u16>().ok()?)))
                .filter(|(host, port)| !host.is_empty() && *port > 0)
                .ok_or("`address` must be host:port, such as 192.168.1.20:8080.")?;
            let host = host.trim_start_matches('[').trim_end_matches(']');
            CheckAsk::PortOpen {
                host: host.to_owned(),
                port,
            }
        }
        "path_exists" => {
            let path = need("path")?;
            if !absolute(&path) {
                return Err("`path` must be absolute.".into());
            }
            CheckAsk::PathExists(path)
        }
        other => {
            return Err(format!(
                "`check` can't be {other:?}. Give usb_device, device_online, test_host, \
                 port_open or path_exists."
            ))
        }
    }))
}

/// Whether `path` is absolute on any system MaxHQ runs on: from `/` or a
/// home's `~/`, a drive such as `C:\`, or a share such as `\\server`.
fn absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with('/')
        || path.starts_with("~/")
        || path.starts_with("\\\\")
        || (bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'\\' | b'/'))
}

/// A value the user typed, as the agent gets it once it passes the check
/// for its kind, or why it doesn't. Spaces around it go.
pub fn check_value(kind: ValueKind, typed: &str) -> Result<String, String> {
    let value = typed.trim();
    if value.is_empty() {
        return Err("Type a value.".into());
    }
    if value.chars().count() > MAX_VALUE {
        return Err(format!("Keep it under {MAX_VALUE} characters."));
    }
    let fits = match kind {
        ValueKind::Text | ValueKind::Secret => true,
        ValueKind::Ip => value.parse::<IpAddr>().is_ok() || value.parse::<SocketAddr>().is_ok(),
        ValueKind::Url => url::Url::parse(value)
            .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.host().is_some()),
        ValueKind::Path => absolute(value),
        ValueKind::Number => value.parse::<f64>().is_ok_and(f64::is_finite),
    };
    if fits {
        return Ok(value.to_owned());
    }
    Err(match kind {
        ValueKind::Ip => "That isn't an IP address. Type one such as 192.168.1.20, with a port \
                          after a colon if it needs one."
            .into(),
        ValueKind::Url => "That isn't a web address. Type one that starts with https://.".into(),
        ValueKind::Path => "That isn't an absolute path. Type one that starts with /.".into(),
        ValueKind::Number => "That isn't a number.".into(),
        ValueKind::Text | ValueKind::Secret => unreachable!("any text fits"),
    })
}

/// What a call reads when the user already answered, or MaxHQ saw it done.
pub fn done_text(
    id: &str,
    note: Option<&str>,
    value: Option<&str>,
    file: Option<&str>,
    saw: Option<&str>,
) -> String {
    let mut answer = json!({"status": "done", "id": id});
    if let Some(note) = note {
        answer["note"] = note.into();
    }
    if let Some(value) = value {
        answer["value"] = value.into();
    }
    if let Some(file) = file {
        answer["secret_file"] = file.into();
        answer["instruction"] = SECRET_USE.into();
    }
    if let Some(saw) = saw {
        answer["maxhq_saw"] = saw.into();
    }
    answer.to_string()
}

/// What a call reads while the action waits for the user. `fallback_at`
/// is when an optional action's fallback starts, in the agent's words.
pub fn waiting_text(id: &str, need: ActionNeed, fallback_at: Option<&str>) -> String {
    let instruction = match (need, fallback_at) {
        (ActionNeed::Required, _) => WAIT_REQUIRED.to_owned(),
        (ActionNeed::Optional, Some(at)) => format!(
            "Go on with other work, or end your turn. If the user hasn't acted by {at} and \
             you're idle, MaxHQ wakes you to take your fallback. Don't poll or ask again."
        ),
        (ActionNeed::Optional, None) => "Go on with other work, or end your turn. MaxHQ wakes \
             you when the user acts. Don't poll or ask again."
            .to_owned(),
    };
    json!({"status": "waiting", "id": id, "instruction": instruction}).to_string()
}

/// What a call reads when the user said they can't.
pub fn cant_text(id: &str, reason: &str) -> String {
    json!({"status": "cant", "id": id, "reason": reason, "instruction": CANT_USE}).to_string()
}

/// What a withdraw reads.
pub fn withdrawn_text(id: &str) -> String {
    json!({"status": "withdrawn", "id": id}).to_string()
}

/// What a required action's caller does next.
const WAIT_REQUIRED: &str = "End your turn now. MaxHQ wakes you with the answer when the user \
     acts. Don't poll, wait or ask again.";

/// What an agent does with a secret's file.
pub const SECRET_USE: &str = "Use the secret from the file without printing it, in commands or \
     anywhere else. MaxHQ deletes the file when you stop, or after a while.";

/// What an agent does once the user can't.
const CANT_USE: &str = "Don't ask again for this. Find another way, or stop and say why.";

/// The note that wakes an agent once the user did its action, or MaxHQ saw
/// it done. `title` is framed already, since an agent picked it.
pub fn done_note(
    title: &str,
    id: &str,
    note: Option<&str>,
    value: Option<&str>,
    file: Option<&str>,
    saw: Option<&str>,
    by_check: bool,
) -> String {
    let mut text = if by_check {
        format!("[MaxHQ] Your action {title} (id {id}) is done: MaxHQ saw it.")
    } else {
        format!("[MaxHQ] The user did your action {title} (id {id}).")
    };
    if let Some(saw) = saw {
        text.push_str(&format!(" MaxHQ saw {saw}."));
    }
    if let Some(value) = value {
        text.push_str(&format!(" The value: {value}"));
    }
    if let Some(file) = file {
        text.push_str(&format!(" The secret is in the file {file}. {SECRET_USE}"));
    }
    if let Some(note) = note {
        text.push_str(&format!(" Their note: {note}"));
    }
    text
}

/// The note that tells an agent its check hadn't passed when the user
/// pressed Done anyway.
pub fn unseen(what: &str) -> String {
    format!("MaxHQ didn't see {what} yet")
}

/// The note that wakes an agent once the user can't do its action.
pub fn cant_note(title: &str, id: &str, reason: &str) -> String {
    format!("[MaxHQ] The user can't do your action {title} (id {id}): {reason}. {CANT_USE}")
}

/// The note that wakes an agent to take its fallback, early when the user
/// asked.
pub fn fallback_note(title: &str, id: &str, fallback: &str, asked: bool) -> String {
    let why = if asked {
        "The user asked you to go ahead without it"
    } else {
        "The user didn't get to it in time"
    };
    format!(
        "[MaxHQ] Your optional action {title} (id {id}) ended. {why}, so take your fallback: \
         {fallback}."
    )
}

/// The note that tells an agent a closed action was done after all, once
/// it took its fallback.
pub fn late_done_note(note: &str) -> String {
    format!("{note} You may already have taken your fallback: decide whether to switch back.")
}

/// What an agent hears with the user's next message about an action that
/// closed without waking it.
pub fn quiet_note(title: &str, id: &str, expired: bool) -> String {
    if expired {
        format!(
            "[MaxHQ] Your action {title} (id {id}) closed after nobody did it for a long time. \
             Ask again if you still need it."
        )
    } else {
        format!(
            "[MaxHQ] The user closed your action {title} (id {id}) without doing it. Ask \
             again only if you still need it."
        )
    }
}

/// Why a fourth open action is refused.
pub fn too_many(most: u8) -> String {
    format!(
        "You have {most} actions open already. Combine them into one action with steps, or \
         withdraw one you no longer need."
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::Tool;

    fn ask(call: Call) -> Ask {
        match call {
            Call::RequestAction(ActionCall::Ask(ask)) => *ask,
            other => panic!("not an ask: {other:?}"),
        }
    }

    #[test]
    fn the_tool_is_for_every_agent_and_its_session_key_but_no_outside_key() {
        let tool = Tool::RequestAction;
        assert_eq!(Tool::named("request_action"), Some(tool));
        assert!(Tool::ALL.contains(&tool) && Tool::LEAN.contains(&tool));
        assert!(!tool.for_key() && tool.for_session_key());
        assert!(!tool.runs_agents() && !tool.plan_holds() && !tool.only_reads());
        for promise in [
            "required",
            "end your turn",
            "fallback",
            "withdraw",
            "secret",
        ] {
            assert!(
                DESCRIPTION.to_lowercase().contains(promise),
                "the description says {promise}"
            );
        }
    }

    #[test]
    fn a_required_action_is_the_default() {
        let got = ask(Tool::RequestAction
            .parse(&json!({"title": "Plug your iPhone in", "why": "To install the build"}))
            .unwrap());
        assert_eq!(got.need, ActionNeed::Required);
        assert_eq!(got.steps, "");
        assert_eq!(got.fallback, None);
        assert_eq!(got.value, None);
    }

    #[test]
    fn an_optional_action_names_its_fallback() {
        let missing = Tool::RequestAction
            .parse(&json!({"title": "Plug in", "why": "Faster", "need": "optional"}))
            .unwrap_err();
        assert!(missing.contains("fallback"), "{missing}");
        let got = ask(Tool::RequestAction
            .parse(&json!({
                "title": "Plug in", "why": "Faster", "need": "optional",
                "fallback": "use the emulator", "fallback_after_minutes": 20,
            }))
            .unwrap());
        assert_eq!(got.fallback.as_deref(), Some("use the emulator"));
        assert_eq!(got.fallback_after, Some(20));
        let stray = Tool::RequestAction
            .parse(&json!({"title": "Plug in", "why": "Faster", "fallback": "emulator"}))
            .unwrap_err();
        assert!(stray.contains("optional"), "{stray}");
    }

    #[test]
    fn values_and_checks_read_from_the_arguments() {
        let got = ask(Tool::RequestAction
            .parse(&json!({
                "title": "Give the printer's address", "why": "To print",
                "value": {"label": "Printer IP", "kind": "ip", "placeholder": "192.168.1.20"},
                "done_when": {"check": "port_open", "address": "192.168.1.20:631"},
                "key": "printer", "wait_seconds": 30, "where": "mac",
            }))
            .unwrap());
        assert_eq!(
            got.value,
            Some(ValueAsk {
                label: "Printer IP".into(),
                kind: ValueKind::Ip,
                placeholder: Some("192.168.1.20".into()),
            })
        );
        assert_eq!(
            got.check,
            Some(CheckAsk::PortOpen {
                host: "192.168.1.20".into(),
                port: 631,
            })
        );
        assert_eq!(got.key.as_deref(), Some("printer"));
        assert_eq!(got.wait, Some(30));
        assert_eq!(got.place.as_deref(), Some("mac"));
        let usb = ask(Tool::RequestAction
            .parse(&json!({"title": "Plug in", "why": "Run on a phone", "done_when": {"check": "usb_device", "platform": "android"}}))
            .unwrap());
        assert_eq!(usb.check, Some(CheckAsk::UsbDevice(UsbPlatform::Android)));
        let host = ask(Tool::RequestAction
            .parse(&json!({"title": "Set up", "why": "Tests", "done_when": {"check": "test_host", "kind": "ios_simulator"}}))
            .unwrap());
        assert_eq!(host.check, Some(CheckAsk::TestHost(TestKind::IosSimulator)));
        for bad in [
            json!({"check": "port_open", "address": "nohost"}),
            json!({"check": "path_exists", "path": "relative/path"}),
            json!({"check": "usb_device"}),
            json!({"check": "shell", "command": "ls"}),
        ] {
            assert!(Tool::RequestAction
                .parse(&json!({"title": "T", "why": "W", "done_when": bad}))
                .is_err());
        }
    }

    #[test]
    fn a_withdraw_needs_only_the_id() {
        assert_eq!(
            Tool::RequestAction.parse(&json!({"withdraw": " a1 "})),
            Ok(Call::RequestAction(ActionCall::Withdraw("a1".into())))
        );
    }

    #[test]
    fn long_fields_are_refused() {
        let long = "a".repeat(MAX_TITLE + 1);
        let refused = Tool::RequestAction
            .parse(&json!({"title": long, "why": "W"}))
            .unwrap_err();
        assert!(refused.contains("`title`"), "{refused}");
    }

    #[test]
    fn typed_values_are_checked_by_their_kind() {
        assert_eq!(
            check_value(ValueKind::Ip, " 10.0.0.7 "),
            Ok("10.0.0.7".into())
        );
        assert!(check_value(ValueKind::Ip, "10.0.0.7:8080").is_ok());
        assert!(check_value(ValueKind::Ip, "fe80::1").is_ok());
        assert!(check_value(ValueKind::Ip, "[fe80::1]:8080").is_ok());
        assert!(check_value(ValueKind::Ip, "printer.local").is_err());
        assert!(check_value(ValueKind::Url, "https://example.com/x").is_ok());
        assert!(check_value(ValueKind::Url, "ftp://example.com").is_err());
        assert!(check_value(ValueKind::Path, "/Users/me/key.pem").is_ok());
        assert!(check_value(ValueKind::Path, "C:\\keys\\a.pem").is_ok());
        assert!(check_value(ValueKind::Path, "keys/a.pem").is_err());
        assert!(check_value(ValueKind::Number, "42.5").is_ok());
        assert!(check_value(ValueKind::Number, "forty").is_err());
        assert!(check_value(ValueKind::Text, "  ").is_err());
        assert!(check_value(ValueKind::Secret, "hunter2").is_ok());
    }

    #[test]
    fn answers_say_what_to_do_next() {
        let waiting: Value =
            serde_json::from_str(&waiting_text("a1", ActionNeed::Required, None)).unwrap();
        assert_eq!(waiting["status"], "waiting");
        assert!(waiting["instruction"]
            .as_str()
            .unwrap()
            .contains("End your turn"));
        let optional: Value =
            serde_json::from_str(&waiting_text("a1", ActionNeed::Optional, Some("16:40"))).unwrap();
        assert!(optional["instruction"].as_str().unwrap().contains("16:40"));
        let done: Value =
            serde_json::from_str(&done_text("a1", None, None, Some("/tmp/s"), None)).unwrap();
        assert_eq!(done["secret_file"], "/tmp/s");
        assert!(done.get("value").is_none());
        let note = done_note(
            "T",
            "a1",
            Some("work phone"),
            None,
            None,
            Some("an iPhone"),
            false,
        );
        assert!(note.contains("work phone") && note.contains("an iPhone"));
    }
}
