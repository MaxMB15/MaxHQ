// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an action's card shows, from its card in the agent's feed, or from
// its event where the feed has no card for it yet, as in the inbox. While
// it's open the event has the freshest clocks, since the device moves them
// as you put it off or it reminds you. Once it ends, the feed's card says
// how, in a line or two. The words for its header, its value field and its
// countdown live here too, apart from React Native, so they can be tested.

import { t } from "@maxhq/shared/i18n";

import {
	ACTION_WORDS,
	checkText,
	endedText,
	markOf,
	watchingText,
} from "@maxhq/shared/actions/actions";
import type {
	ActionAsk,
	ActionCheckState,
	ActionClock,
	ActionEnd,
	ActionState,
	AttentionEvent,
	AttentionId,
	DeviceId,
	TimelineItem,
	Timestamp,
	ValueKind,
} from "@maxhq/shared/bindings";
import { formatAgoShort, formatSpanShort } from "@maxhq/shared/status/format";

const MINUTE = 60_000;

/** An action's card in the feed. */
export type ActionItem = Extract<TimelineItem, { kind: "action" }>;

/** One action, ready to draw. */
export type ActionCardData = {
	readonly attention: AttentionId;
	readonly ask: ActionAsk;
	readonly clock: ActionClock;
	/** How MaxHQ's own check stands while it's open, if it has one. */
	readonly checking: ActionCheckState | null;
	/** How it ended, once it has. */
	readonly end: ActionEnd | null;
	/** When the agent asked. */
	readonly since: Timestamp;
};

/** The card as the feed has it, with the event's clocks while it's open. */
export const actionOfItem = (item: ActionItem, event?: AttentionEvent): ActionCardData => {
	const mark = item.end ? null : markOf(event);
	return {
		attention: item.attention,
		ask: mark?.ask ?? item.ask,
		clock: mark?.clock ?? item.clock,
		checking: item.end ? null : (mark?.checking ?? item.checking ?? null),
		end: item.end ?? null,
		since: event?.created_at ?? item.started_at ?? item.clock.alerted_at,
	};
};

/** The card from its event alone, or null for an event that isn't an action. */
export const actionOfEvent = (event: AttentionEvent): ActionCardData | null => {
	const mark = markOf(event);
	return mark
		? {
				attention: event.id,
				ask: mark.ask,
				clock: mark.clock,
				checking: mark.checking ?? null,
				end: null,
				since: event.created_at,
			}
		: null;
};

/** Whether a tool call is the agent asking for an action, which its card shows instead. */
export const isActionCall = (item: TimelineItem): boolean =>
	item.kind === "tool_call" && item.server === "maxhq" && item.name === "request_action";

/** Whether you put it off with Later and it isn't back yet. */
export const putOff = (data: ActionCardData, now: Timestamp): boolean =>
	data.clock.later_until != null && data.clock.later_until > now;

/** How long until an optional action's fallback, in ms, or null for a required one. */
export const leftOf = (data: ActionCardData, now: Timestamp): number | null => {
	const at = data.clock.fallback_at ?? null;
	return data.ask.need === "optional" && at !== null ? Math.max(0, at - now) : null;
};

/** How far an optional action is through its wait, from 0 to 1, for its countdown bar. */
export const shareOf = (data: ActionCardData, now: Timestamp): number | null => {
	const at = data.clock.fallback_at ?? null;
	if (data.ask.need !== "optional" || at === null) return null;
	const whole = at - data.since;
	return whole <= 0 ? 1 : Math.min(1, Math.max(0, (now - data.since) / whole));
};

/** "Optional, in 24m Claude will use the emulator", or "Required". */
export const needLine = (data: ActionCardData, now: Timestamp, vendor: string): string => {
	const left = leftOf(data, now);
	if (left === null) return ACTION_WORDS.required;
	return t("Optional, in {{time}} {{agent}} will {{fallback}}", {
		time: formatSpanShort(Math.max(MINUTE, left)),
		agent: vendor,
		fallback: data.ask.fallback ?? "",
	});
};

/**
 * What the card's header says on its right: how long the agent has waited
 * for a required action, or when it asked for an optional one, which it may
 * not wait on.
 */
export const waitingLine = (data: ActionCardData, now: Timestamp, vendor: string): string => {
	const ago = formatAgoShort(data.since, now);
	if (data.ask.need === "optional")
		return t("{{vendor}} asked {{time}} ago", { vendor, time: ago });
	return ago === t("now")
		? t("{{vendor}} is waiting", { vendor })
		: t("{{vendor}} is waiting, {{time}}", { vendor, time: ago });
};

/** When it last reminded you, as "Reminded you 1h ago", or null when it hasn't. */
export const remindedLine = (data: ActionCardData, now: Timestamp): string | null => {
	const at = data.clock.reminded_at ?? null;
	return at === null
		? null
		: t("Reminded you {{time}} ago", { time: formatSpanShort(Math.max(0, now - at)) });
};

/** The line under the card while MaxHQ checks by itself, or why it can't. */
export const checkLine = (
	data: ActionCardData,
	deviceName: (id: DeviceId) => string
): string | null => {
	if (!data.ask.check || !data.checking) return null;
	return data.checking.state === "unavailable"
		? data.checking.why
		: watchingText(checkText(data.ask.check, deviceName));
};

/** How the value field takes what you type, by the kind of value. */
export type ValueKeys = {
	readonly keyboardType: "default" | "url" | "numbers-and-punctuation";
	readonly autoCapitalize: "none" | "sentences";
	readonly autoCorrect: boolean;
	/** Set for an address, a path or a number, which read better in the code font. */
	readonly mono: boolean;
	readonly secure: boolean;
};

/** The keyboard and the field for a kind of value. */
export const valueKeys = (kind: ValueKind): ValueKeys => {
	const plain = {
		autoCapitalize: "none",
		autoCorrect: false,
		mono: true,
		secure: false,
	} as const;
	switch (kind) {
		case "text":
			return {
				keyboardType: "default",
				autoCapitalize: "sentences",
				autoCorrect: true,
				mono: false,
				secure: false,
			};
		case "url":
			return { ...plain, keyboardType: "url" };
		case "ip":
		case "number":
			return { ...plain, keyboardType: "numbers-and-punctuation" };
		case "path":
			return { ...plain, keyboardType: "default" };
		case "secret":
			return { ...plain, keyboardType: "default", secure: true };
	}
};

/** How an ended card looks: its mark, its words, and the time on its right. */
export type EndedLook = {
	readonly state: ActionState;
	/** In the action's color for one that's done, quiet for the others. */
	readonly done: boolean;
	/** How it ended, such as "Done" or "Went with the fallback". */
	readonly head: string;
	/** What you or MaxHQ said with it, each on its own line. */
	readonly lines: readonly string[];
	/** Your note or reason, set apart as a quote. */
	readonly quote: string | null;
	readonly at: Timestamp;
};

/** What an ended card says. */
export const endedLook = (ask: ActionAsk, end: ActionEnd): EndedLook => {
	const lines: string[] = [];
	if (end.state === "done") {
		if (end.saw) lines.push(t("MaxHQ saw {{what}}.", { what: end.saw }));
		if (end.secret) lines.push(ACTION_WORDS.secretSent);
		else if (end.value) lines.push(t("Sent: {{value}}", { value: end.value }));
	}
	if (end.state === "fell_back" && ask.fallback)
		lines.push(t("Instead: {{fallback}}", { fallback: ask.fallback }));
	if (end.state === "withdrawn" && end.reason) lines.push(sentence(end.reason));
	return {
		state: end.state,
		done: end.state === "done",
		head: endedText(end.state),
		lines,
		quote: end.note?.trim() || null,
		at: end.at,
	};
};

/** Text with its first letter capitalized, as a reason maxd words in lower case. */
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
