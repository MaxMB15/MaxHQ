// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What "Edit from here" says. Its dialog, from maxd's plan: what goes, what
// becomes of the files, what already happened and stays, what still runs,
// and what the agent has afterward. An agent that did nothing but talk
// gets only the first two. Then the line where it went back, which says
// how much it left there.

import type { RewindItem, RewindList, RewindPlan, RewindStays, TimelineItem } from "../bindings";
import { t } from "../i18n";
import { formatClock, listInWords } from "../status/format";
import { isOpen, rewindLine } from "./format";

// How many replies and messages, in words, or null for none of either.
const sizeOf = (replies: number, messages: string | null): string | null => {
	const parts = [
		...(replies > 0 ? [t("{{count, number}} reply", { count: replies })] : []),
		...(messages === null ? [] : [messages]),
	];
	return parts.length > 0 ? listInWords(parts) : null;
};

/** What goes, and that you can undo it. */
export const rewindGoes = (plan: Pick<RewindPlan, "replies" | "messages">): string => {
	const { replies, messages } = plan;
	const what = sizeOf(
		replies,
		messages > 0 ? t("{{count, number}} later message", { count: messages }) : null
	);
	const back = t("The message goes back to the composer.");
	const undo = t("You can undo this until you send a message.");
	if (what === null) return `${back} ${undo}`;
	const goes = t("{{what}} leave the conversation.", { count: replies + messages, what });
	return `${back} ${goes} ${undo}`;
};

/**
 * What becomes of the files. They stay as they are until a plan names the
 * ones that can be put back, and this is where those go.
 */
export const rewindFiles = (): string => t("The files stay as they are.");

/** One kind of thing an agent did that stays. */
export type StaysPart = {
	readonly kind: StaysKind;
	/** How many, such as "14 commands". */
	readonly label: string;
	readonly items: readonly RewindItem[];
	/** What to say under the items when there are more than it names, or null. */
	readonly more: string | null;
};

type StaysKind = Exclude<keyof RewindStays, "running" | "running_stops">;

// What others can see comes first, and the agent's own work last.
const STAYS: readonly (readonly [StaysKind, (count: number) => string])[] = [
	["pushes", (count) => t("{{count, number}} push", { count })],
	["pulls", (count) => t("{{count, number}} pull request", { count })],
	["messages", (count) => t("{{count, number}} message to other agents", { count })],
	["commits", (count) => t("{{count, number}} commit", { count })],
	["outside", (count) => t("{{count, number}} file outside the project", { count })],
	["tools", (count) => t("{{count, number}} tool call", { count })],
	["commands", (count) => t("{{count, number}} command", { count })],
	["subagents", (count) => t("{{count, number}} sub-agent", { count })],
	["files", (count) => t("{{count, number}} edited file", { count })],
];

const moreOf = ({ count, items }: RewindList): string | null => {
	const more = count - items.length;
	return more > 0 ? t("And {{count, number}} more", { count: more }) : null;
};

/** What already happened and stays, one part for each kind there is. */
export const rewindStays = (stays: RewindStays): StaysPart[] =>
	STAYS.flatMap(([kind, label]) => {
		const list = stays[kind];
		return list.count > 0
			? [{ kind, label: label(list.count), items: list.items, more: moreOf(list) }]
			: [];
	});

/** What the agent started that still runs, and whether going back stops it, or null for nothing. */
export const rewindRuns = ({ running, running_stops }: RewindStays): string | null => {
	const count = running?.count ?? 0;
	if (!running || count === 0) return null;
	const { names } = running;
	const more = count - names.length;
	const what =
		names.length === 0
			? t("{{count, number}} command", { count })
			: listInWords(
					more > 0 ? [...names, t("{{count, number}} more", { count: more })] : names
				);
	return running_stops
		? t("{{what}} still run. Going back stops them.", { count, what })
		: t("{{what}} still run, and go on.", { count, what });
};

/**
 * What the agent has afterward that isn't all of the conversation before
 * the message, one line each. `name` is what it goes by, such as "Cursor".
 */
export const rewindNotes = (
	plan: Pick<RewindPlan, "session" | "asks_again">,
	name: string
): string[] => [
	...(plan.session === "summary"
		? [
				t(
					"{{name}} can't go back to this point, so a new session gets the parts of the conversation that fit.",
					{ name }
				),
			]
		: []),
	...(plan.asks_again
		? [t("The agent asks again for what you allowed for its session only.")]
		: []),
];

/** The words of the dialog that are the same for every plan. */
export const REWIND_DIALOG_WORDS = {
	get title() {
		return t("Edit from here?");
	},
	get refused() {
		return t("Can't edit from here");
	},
	get reading() {
		return t("Looking at what came after it");
	},
	get working() {
		return t("Going back");
	},
	/** Above what `rewindStays` lists. */
	get stays() {
		return t("This already happened and stays:");
	},
	/** Under it, since nothing can tell what a command changed elsewhere. */
	get elsewhere() {
		return t("MaxHQ can't undo what commands did elsewhere.");
	},
};

type RewindLine = Extract<TimelineItem, { kind: "rewind" }>;

/** The line where an agent went back, with the time. */
export const rewindTitle = (item: RewindLine): string =>
	item.started_at === null
		? rewindLine()
		: t("Took the conversation back to here at {{clock}}", {
				clock: formatClock(item.started_at),
			});

/**
 * How much the agent left at its line, and what it has of the rest while a
 * new session still waits for that.
 */
export const rewindNote = (item: RewindLine): string => {
	const { replies, messages } = item;
	const left = t("{{what}} left the conversation. The files stayed as they were.", {
		count: replies + messages,
		what: sizeOf(replies, t("{{count, number}} message", { count: messages })),
	});
	return isOpen(item.status) && item.session === "summary"
		? `${left} ${t("Your next message brings the new session what fits of the rest.")}`
		: left;
};
