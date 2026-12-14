// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Actions an agent asks you to do outside the chat, such as plug a phone in
// or type an address. Each is an attention event of kind "action" while it's
// open, with its `action` mark, and a card in the agent's timeline that
// stays once it ends. The agent's device keeps every clock: reminders, an
// optional action's fallback and a required one's expiry. What's here reads
// them for the views, builds the answers, and checks a typed value as maxd
// will.

import { t } from "../i18n";

import type {
	ActionChange,
	ActionCheck,
	ActionMark,
	ActionResponse,
	ActionState,
	Agent,
	AgentId,
	AttentionAnswer,
	AttentionEvent,
	Timestamp,
	ValueKind,
} from "../bindings";
import type { DeviceId } from "../bindings";
import { formatSpanShort } from "../status/format";
import { all, type ViewState } from "../view/replica";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Whether an event is an action an agent asked you to do. */
export const isAction = (event: AttentionEvent | null | undefined): boolean =>
	event?.kind === "action";

/** What an action asks and its clocks, or null for any other event. */
export const markOf = (event: AttentionEvent | null | undefined): ActionMark | null =>
	event?.kind === "action" ? (event.action ?? null) : null;

/** Whether you put an action off with Later, and it isn't back yet. */
export const isPutOff = (event: AttentionEvent, now: Timestamp): boolean => {
	const until = markOf(event)?.clock.later_until ?? null;
	return until !== null && until > now;
};

/** Whether the agent can't go on without the action. */
export const isRequired = (event: AttentionEvent): boolean =>
	markOf(event)?.ask.need !== "optional";

/** Every open action, the oldest first, or those of one agent. */
export const openActions = (view: ViewState, agent?: AgentId): AttentionEvent[] =>
	all(view, "attention")
		.filter((event) => isAction(event) && (agent === undefined || event.agent === agent))
		.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));

/**
 * Whether the agent shows it needs you only because it waits on an action
 * you do. It isn't in a turn then, so a message goes in at once as a new
 * turn and the action stays open: the composer offers no Send now.
 */
export const waitsOnAction = (view: ViewState, agent: Agent): boolean =>
	agent.activity.state === "needs_input" &&
	isAction(view.tables.attention.get(agent.activity.attention));

// Answers.

/** Done, with a note and the value the action asks for, if any. */
export const doneAnswer = (note?: string | null, value?: string | null): AttentionAnswer => {
	const reply: ActionResponse = { did: "done" };
	const trimmed = note?.trim();
	if (trimmed) reply.note = trimmed;
	if (value !== undefined && value !== null) reply.value = value;
	return { type: "action", reply };
};

/** Can't do this, and why. */
export const cantAnswer = (reason: string): AttentionAnswer => ({
	type: "action",
	reply: { did: "cant", reason: reason.trim() },
});

/** Use the fallback now, for an optional action. */
export const fallbackAnswer = (): AttentionAnswer => ({
	type: "action",
	reply: { did: "fallback" },
});

/**
 * What Esc does on an action's card: closes a required one without an
 * answer, and takes an optional one's fallback, since its agent waits on
 * that.
 */
export const escapeAnswer = (event: AttentionEvent): AttentionAnswer =>
	isRequired(event) ? { type: "dismiss" } : fallbackAnswer();

/** Puts an action off until `until`. */
export const laterChange = (until: Timestamp): ActionChange => ({ change: "later", until });

/** Brings an action you put off back now. */
export const BACK: ActionChange = { change: "back" };

/** Makes an optional action required. */
export const WAIT_FOR_ME: ActionChange = { change: "wait_for_me" };

/** A time Later offers. */
export type LaterChoice = { readonly label: string; readonly until: Timestamp };

/**
 * The times Later offers, from `minutes` (the app's choices), then tomorrow
 * at `morningHour` local time.
 */
export const laterChoices = (
	now: Timestamp,
	minutes: readonly number[],
	morningHour: number
): LaterChoice[] => {
	const choices = minutes.map((count) => ({
		label: formatLater(count),
		until: now + count * MINUTE,
	}));
	const tomorrow = new Date(now);
	tomorrow.setDate(tomorrow.getDate() + 1);
	tomorrow.setHours(morningHour, 0, 0, 0);
	choices.push({
		label: t("Tomorrow at {{hour, number}}:00", { hour: morningHour }),
		until: tomorrow.getTime(),
	});
	return choices;
};

/** A choice of minutes in words, such as "15 minutes" or "3 hours". */
const formatLater = (minutes: number): string =>
	minutes % 60 === 0
		? t("{{count, number}} hour", { count: minutes / 60 })
		: t("{{count, number}} minute", { count: minutes });

// Typed values.

/** A value that passed its kind's check, or why it didn't. */
export type ValueCheck =
	{ readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: string };

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** Whether `text` is an IPv4 or IPv6 address, with or without a port. */
const isIp = (text: string): boolean => {
	const port = (value: string) => /^\d{1,5}$/.test(value) && Number(value) <= 65535;
	if (IPV4.test(text)) return true;
	const v4 = /^(.+):(\d+)$/.exec(text);
	if (v4 && IPV4.test(v4[1] ?? "") && port(v4[2] ?? "")) return true;
	const bracketed = /^\[([^\]]+)\]:(\d+)$/.exec(text);
	if (bracketed) return isIpv6(bracketed[1] ?? "") && port(bracketed[2] ?? "");
	return isIpv6(text);
};

/**
 * Whether `text` is an IPv6 address: up to eight groups of hex, one `::`
 * at most for the zeros between, and an IPv4 address as the last two.
 */
const isIpv6 = (text: string): boolean => {
	const halves = text.split("::");
	if (halves.length > 2 || !text.includes(":")) return false;
	const groups = halves.flatMap((half) => (half === "" ? [] : half.split(":")));
	const last = groups[groups.length - 1] ?? "";
	const v4 = IPV4.test(last);
	const hex = v4 ? groups.slice(0, -1) : groups;
	if (!hex.every((group) => /^[0-9A-Fa-f]{1,4}$/.test(group))) return false;
	const count = hex.length + (v4 ? 2 : 0);
	return halves.length === 2 ? count < 8 : count === 8;
};

/** Whether `text` is an http or https URL with a host. */
const isUrl = (text: string): boolean => /^https?:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/i.test(text);

/** Whether `text` is an absolute path on any system MaxHQ runs on. */
const isPath = (text: string): boolean =>
	text.startsWith("/") ||
	text.startsWith("~/") ||
	text.startsWith("\\\\") ||
	/^[A-Za-z]:[\\/]/.test(text);

/** The most characters a value may have, as maxd takes it. */
export const MAX_VALUE = 4000;

/**
 * A value you typed, checked by its kind as you type, as maxd checks it
 * again. Spaces around it go.
 */
export const checkValue = (kind: ValueKind, typed: string): ValueCheck => {
	const value = typed.trim();
	if (!value) return { ok: false, reason: t("Type a value.") };
	if ([...value].length > MAX_VALUE)
		return {
			ok: false,
			reason: t("Keep it under {{most, number}} characters.", { most: MAX_VALUE }),
		};
	switch (kind) {
		case "ip":
			return isIp(value)
				? { ok: true, value }
				: {
						ok: false,
						reason: t(
							"That isn't an IP address. Type one such as 192.168.1.20, with a port after a colon if it needs one."
						),
					};
		case "url":
			return isUrl(value)
				? { ok: true, value }
				: {
						ok: false,
						reason: t("That isn't a web address. Type one that starts with https://."),
					};
		case "path":
			return isPath(value)
				? { ok: true, value }
				: {
						ok: false,
						reason: t("That isn't an absolute path. Type one that starts with /."),
					};
		case "number":
			return Number.isFinite(Number(value))
				? { ok: true, value }
				: { ok: false, reason: t("That isn't a number.") };
		default:
			return { ok: true, value };
	}
};

/** Whether a value of `kind` may be typed in a push, which a secret never is. */
export const pushTakes = (kind: ValueKind): boolean => kind !== "secret";

// Clocks.

/** How long the action has waited, as a sidebar row shows it, such as "12m" or "2d". */
export const waitedText = (event: AttentionEvent, now: Timestamp): string =>
	formatSpanShort(Math.max(0, now - event.created_at));

/** How long until an optional action's fallback, in ms, or null for none. */
export const fallbackLeft = (event: AttentionEvent, now: Timestamp): number | null => {
	const at = markOf(event)?.clock.fallback_at ?? null;
	return at === null ? null : Math.max(0, at - now);
};

/** The time left before the fallback, such as "18m left". */
export const leftText = (ms: number): string =>
	t("{{time}} left", { time: formatSpanShort(Math.max(MINUTE, ms)) });

/** How far through its wait an optional action is, from 0 to 1, for its countdown bar. */
export const fallbackShare = (event: AttentionEvent, now: Timestamp): number | null => {
	const at = markOf(event)?.clock.fallback_at ?? null;
	if (at === null) return null;
	const whole = at - event.created_at;
	return whole <= 0 ? 1 : Math.min(1, Math.max(0, (now - event.created_at) / whole));
};

/**
 * Whether its row pulses: a required action pulses for its first
 * `pulseMinutes`, then stays still and shows its age. 0 never pulses.
 */
export const pulses = (event: AttentionEvent, now: Timestamp, pulseMinutes: number): boolean =>
	isRequired(event) && now - event.created_at < pulseMinutes * MINUTE;

/** When it last reminded you, if it did. */
export const remindedAt = (event: AttentionEvent): Timestamp | null =>
	markOf(event)?.clock.reminded_at ?? null;

/** When the next of `reminders` (minutes after it was asked) is due, or null for none left. */
export const nextReminder = (
	event: AttentionEvent,
	reminders: readonly number[],
	now: Timestamp
): Timestamp | null => {
	const due = reminders
		.map((minutes) => event.created_at + minutes * MINUTE)
		.filter((at) => at > now)
		.sort((a, b) => a - b);
	return due[0] ?? null;
};

// Words.

/** The words actions use, in the interface's language. */
export const ACTION_WORDS = {
	get card() {
		return t("Action for you");
	},
	get toDo() {
		return t("To do");
	},
	get done() {
		return t("Done");
	},
	get cant() {
		return t("Can't do this");
	},
	get later() {
		return t("Later");
	},
	get fallbackNow() {
		return t("Use the fallback now");
	},
	get waitForMe() {
		return t("Wait for me");
	},
	get required() {
		return t("Required");
	},
	get bell() {
		return t("Asks you to do something");
	},
	get stays() {
		return t("Stays until you do it");
	},
	get secretSent() {
		return t("Secret sent");
	},
};

/** What the row says on the right: "To do", or how many when there are more. */
export const toDoText = (count: number): string =>
	count > 1 ? t("{{count, number}} to do", { count }) : ACTION_WORDS.toDo;

/** "Optional, in 24m Claude uses the emulator", for an optional action. */
export const optionalLine = (event: AttentionEvent, now: Timestamp, agentName: string): string => {
	const mark = markOf(event);
	const left = fallbackLeft(event, now);
	if (!mark || left === null) return ACTION_WORDS.required;
	return t("Optional, in {{time}} {{agent}} will {{fallback}}", {
		time: formatSpanShort(Math.max(MINUTE, left)),
		agent: agentName,
		fallback: mark.ask.fallback ?? "",
	});
};

/** What MaxHQ's own check looks for, in words, such as "an iPhone on USB". */
export const checkText = (check: ActionCheck, deviceName: (id: DeviceId) => string): string => {
	switch (check.check) {
		case "usb_device":
			return check.platform === "ios" ? t("an iPhone on USB") : t("an Android phone on USB");
		case "device_online":
			return t("{{device}} online", { device: deviceName(check.device) });
		case "test_host":
			return t("the test host ready");
		case "port_open":
			return t("something listening at {{host}}:{{port, number}}", {
				host: check.host,
				port: check.port,
			});
		case "path_exists":
			return check.path;
	}
};

/** The line under a card while MaxHQ checks by itself, such as "MaxHQ is watching for an iPhone on USB". */
export const watchingText = (what: string): string => t("MaxHQ is watching for {{what}}", { what });

/** How an ended card reads, in a few words. */
export const endedText = (state: ActionState): string => {
	switch (state) {
		case "done":
			return t("Done");
		case "cant":
			return t("Couldn't do it");
		case "fell_back":
			return t("Went with the fallback");
		case "expired":
			return t("Closed after nobody did it");
		case "withdrawn":
			return t("Withdrawn");
		case "dismissed":
			return t("Closed");
	}
};

/** How long its secret's file lasts, for the field's hint. */
export const secretHint = (hours: number): string =>
	t(
		"Goes to a file only your user can read, deleted when the agent stops or after {{count, number}} hours.",
		{
			count: hours,
		}
	);

// Pushes.

/**
 * The categories an action's push comes with, which pick the phone's
 * buttons: Done; a text field for a plain value; only Open for a secret;
 * and Use the fallback for an optional one.
 */
export const ACTION_CATEGORIES = {
	action: "action",
	value: "action-value",
	secret: "action-secret",
	optional: "action-optional",
} as const;

/** A button an action's push offers, by the ID the phone gets it back with. */
export const ACTION_BUTTONS = {
	/** Done, which needs no app. */
	done: "action-done",
	/** Send, from the text field, with the value typed. */
	send: "action-send",
	/** Remind me in an hour, which puts it off. */
	remind: "action-remind",
	/** Can't do it…, which asks for a reason in a text field. */
	cant: "action-cant",
	/** Use the fallback now. */
	fallback: "action-fallback",
	/** Opens the app at the card. */
	open: "action-open",
} as const;

/** How long Remind me puts an action off, in minutes. */
export const PUSH_REMIND_MINUTES = 60;

/** The hours a reminder, a fallback and a later choice are measured in, for tests and views. */
export const TIME = { MINUTE, HOUR } as const;
