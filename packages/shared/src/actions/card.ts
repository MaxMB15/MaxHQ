// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How an action's card reads, the same on every screen: what its main
// button says, the line a typed value gets once it checks out, its
// reminders, Later, the one line it folds to once it has ended, the
// strip above the composer, and what a late answer says about the one
// that got there first.

import { t } from "../i18n";

import type {
	ActionAsk,
	ActionEnd,
	ActionState,
	TimelineItem,
	Timestamp,
	ValueKind,
} from "../bindings";
import { formatAgo, formatSpanShort, formatWhen, sentence } from "../status/format";
import { ACTION_WORDS, endedText } from "./actions";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** How long after an optional action went with its fallback you can still say you did it. */
export const DONE_ANYWAY_MS = 24 * HOUR;

/** An action's card in the agent's timeline. */
export type ActionItem = Extract<TimelineItem, { kind: "action" }>;

/** Whether the card still waits on you. */
export const isOpenAction = (item: ActionItem): boolean => !item.end;

/** What the main button says: Send when the action asks for a value, else Done. */
export const doneWord = (ask: ActionAsk): string => (ask.value ? t("Send") : ACTION_WORDS.done);

/** What a typed value is once it checks out, such as "An IP address", or null for plain text. */
export const valueKindText = (kind: ValueKind): string | null => {
	switch (kind) {
		case "ip":
			return t("An IP address");
		case "url":
			return t("A web address");
		case "path":
			return t("An absolute path");
		case "number":
			return t("A number");
		default:
			return null;
	}
};

/** The keyboard a value's field asks for. */
export const valueInputMode = (kind: ValueKind): "text" | "decimal" | "url" =>
	kind === "number" ? "decimal" : kind === "url" ? "url" : "text";

/**
 * The line about reminders once one went: when, and when the next goes,
 * such as "Reminded you 1h ago. Next reminder in 3h.". Null before the
 * first. `reminders` are minutes after it was asked.
 */
export const reminderText = (
	asked: Timestamp,
	remindedAt: Timestamp | null | undefined,
	reminders: readonly number[],
	now: Timestamp
): string | null => {
	const next = reminders
		.map((minutes) => asked + minutes * MINUTE)
		.filter((at) => at > now)
		.sort((a, b) => a - b)[0];
	if (remindedAt == null) return null;
	const last = t("Reminded you {{time}} ago.", {
		time: formatSpanShort(Math.max(0, now - remindedAt)),
	});
	return next === undefined
		? last
		: `${last} ${t("Next reminder in {{time}}.", { time: formatSpanShort(next - now) })}`;
};

/** Where an action you put off stands, such as "Put off until 16:40". */
export const putOffText = (until: Timestamp, now: Timestamp): string =>
	t("Put off until {{when}}", { when: formatWhen(until, now) });

/**
 * Until when an optional action that went with its fallback still takes
 * Done anyway, or null when it can't.
 */
export const doneAnywayUntil = (end: ActionEnd | null | undefined): Timestamp | null =>
	end?.state === "fell_back" ? end.at + DONE_ANYWAY_MS : null;

/** The one line an ended card folds to: how it ended, then the action. */
export const endedTitle = (state: ActionState, title: string): string =>
	t("{{state}}: {{title}}", { state: endedText(state), title });

/**
 * What an ended card adds after its line: what MaxHQ saw, your note or
 * reason, the value you gave, or why it was withdrawn. Null when there's
 * nothing.
 */
export const endedDetail = (end: ActionEnd): string | null => {
	const parts: string[] = [];
	if (end.saw) parts.push(t("MaxHQ saw {{what}}", { what: end.saw }));
	if (end.secret) parts.push(ACTION_WORDS.secretSent);
	else if (end.value) parts.push(end.value);
	if (end.note) parts.push(`“${end.note}”`);
	if (end.reason) parts.push(sentence(end.reason));
	return parts.length > 0 ? parts.join(" · ") : null;
};

/**
 * What a card says when your answer came after another's, such as "Done
 * on iPhone, 2 min ago", from how the action ended, naming what the
 * first answer came from when its device said. Null before its end
 * arrives.
 */
export const answeredElsewhereText = (
	end: ActionEnd | null | undefined,
	now: Timestamp
): string | null => {
	if (!end) return null;
	const ago = formatAgo(end.at, now);
	const device = end.on?.trim();
	if (device)
		return end.state === "done"
			? t("Done on {{device}}, {{ago}}", { device, ago })
			: t("Answered on {{device}}, {{ago}}", { device, ago });
	return end.state === "done"
		? t("Done on another device, {{ago}}", { ago })
		: t("Answered on another device, {{ago}}", { ago });
};

/** The strip above an agent's composer while it waits on an action, with nothing else running. */
export const waitsStripText = (agent: string): string =>
	t("{{agent}} waits on your action. A message goes in now, and the action stays open.", {
		agent,
	});

/** The strip above the composer while an agent works and an action of its waits on you. */
export const openStripText = (count: number): string =>
	count > 1
		? t("{{count, number}} actions wait on you.", { count })
		: t("An action waits on you.");

/** The words for the strip's button and the card's other parts. */
export const ACTION_CARD_WORDS = {
	get goTo() {
		return t("Go to the action");
	},
	get addNote() {
		return t("Add a note");
	},
	get note() {
		return t("Note for the agent");
	},
	get notePlaceholder() {
		return t("Anything it should know, optional");
	},
	get reason() {
		return t("Why you can't");
	},
	get reasonPlaceholder() {
		return t("So the agent can find another way");
	},
	get sendReason() {
		return t("Tell the agent");
	},
	get back() {
		return t("Back");
	},
	get bringBack() {
		return t("Bring it back");
	},
	get doneAnyway() {
		return t("Done anyway");
	},
	get dismiss() {
		return t("Dismiss");
	},
	get escDismisses() {
		return t("Esc dismisses");
	},
	get escFallback() {
		return t("Esc uses the fallback");
	},
	get why() {
		return t("Why:");
	},
	get secretNote() {
		return t("The agent asked for this, not MaxHQ.");
	},
};
