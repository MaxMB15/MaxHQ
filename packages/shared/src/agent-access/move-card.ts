// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card of a move an agent asks for, its own or another agent's, in the
// reader's language. maxd words the question in English and sends the facts
// as `consent.moving`; a client words the card from those facts, and
// answers with the English labels maxd sent, which it matches on. The card
// names what the device the agent goes to found out about itself, warns for
// each thing it's short of, and says Not checked for what nobody looked at.
// When another device asks for an agent it runs, the card says first what is
// only that device's word and what could go wrong with it. It also says what
// becomes of the work in the agent's folder. When the agent's project isn't
// there, the card says what gets made for it and lets you pick between a
// container and a checkout.

import { formatGb } from "../agent-limits/usage";
import { followLine } from "../dispatch/plan";
import { t } from "../i18n";
import { MODE_LABEL } from "../settings/permission";
import { needsSwitch } from "../settings/phones";
import { OS_NAME } from "../status/device-page";
import { VENDOR_NAME } from "../status/usage";

import type { AttentionAnswer, MoveAsk, MoveRoom, MoveShort, Question } from "../bindings";
import {
	MAKES_QUESTION,
	makesLine,
	makesNote,
	pickedPlace,
	placeChoices,
	placeFacts,
	type PlacePick,
	placeShort,
	whyLine,
	withPick,
} from "./move-place";
import { leavesContainer, untilTrusted, workGoes, workLimit, workLines } from "./move-work";

/** The question ID of a move's card. */
export const MOVE_QUESTION = "agent-move";

/** maxd's labels for the card's two plain answers. */
const APPROVE = "Approve";
const DECLINE = "Decline";

/** Which answer an option is. */
export type MoveAnswer = "approve" | "higher" | "always" | "decline";

/** One answer on the card. */
export type MoveOption = {
	readonly kind: MoveAnswer;
	/** The label to show. */
	readonly label: string;
	/** What it does, in a line. */
	readonly description: string;
	/** Whether maxd takes it only from the Mac or a phone whose switch is on. */
	readonly gated: boolean;
	/** The answer to send. */
	readonly answer: AttentionAnswer;
};

/** The card's words, in the reader's language. */
export type MoveCard = {
	/** Such as "Site search wants to move to devbox". */
	readonly title: string;
	/** What the move does. */
	readonly what: string;
	/**
	 * What's only the word of the device that asks, and what that could do, or
	 * null when the agent runs on the device that asks you.
	 */
	readonly trust: string | null;
	/** What becomes of the work in its folder, one line each. */
	readonly work: readonly string[];
	/** The risk of crossing a container's wall, or null when it crosses none. */
	readonly wall: string | null;
	/** What gets made there first, or null when the place is there. */
	readonly makes: MoveMakes | null;
	/** What's short there or stays behind, one line each. You may pass them. */
	readonly warnings: readonly string[];
	/** What else follows from it, one line each. */
	readonly notes: readonly string[];
	/** The details to judge it by, in order. */
	readonly facts: readonly { readonly label: string; readonly value: string }[];
	/** The answers, in maxd's order. */
	readonly options: readonly MoveOption[];
};

/** What a move makes first, as its card says it. */
export type MoveMakes = {
	/** What it is and where. */
	readonly line: string;
	/** Why it's the recommended one, when it is and there's another. */
	readonly why: string | null;
	/** When it's made, and when it goes again. */
	readonly note: string;
	/** The kinds to pick from, the recommended one first. Empty with one. */
	readonly choices: readonly { readonly value: PlacePick; readonly label: string }[];
	/** The kind shown. */
	readonly pick: PlacePick;
};

/** The move a question asks about, or null when it's another question. */
export const moveOf = (question: Question): MoveAsk | null =>
	question.id === MOVE_QUESTION || question.id === MAKES_QUESTION
		? (question.consent?.moving ?? null)
		: null;

/**
 * The card's title, such as "Site search wants to move to devbox". A name
 * another device gives its agent is quoted, with the device, so it can't
 * read as MaxHQ's own words.
 */
export const moveTitle = (ask: MoveAsk): string =>
	ask.unproven
		? t('"{{agent}}" on {{from}} wants to move to {{device}}', {
				agent: ask.agent,
				from: ask.from,
				device: ask.to,
			})
		: ask.itself
			? t("{{agent}} wants to move to {{device}}", { agent: ask.agent, device: ask.to })
			: t("Move {{agent}} to {{device}}?", { agent: ask.agent, device: ask.to });

const what = (ask: MoveAsk): string =>
	ask.itself
		? t(
				"When its turn ends, {{agent}} stops on {{from}}, and a new agent carries on with the task on {{to}}, from a summary of the conversation. Commands it left running stop.",
				{ agent: ask.agent, from: ask.from, to: ask.to }
			)
		: t(
				"{{agent}} stops on {{from}}, and a new agent starts on {{to}} under the same name, from a summary of the conversation.",
				{ agent: ask.agent, from: ask.from, to: ask.to }
			);

const trust = (ask: MoveAsk): string | null => {
	if (!ask.unproven) return null;
	const names = { from: ask.from, to: ask.to, mode: MODE_LABEL[ask.mode] };
	const risk = t(
		"{{from}} asks for this. The agent's name, its mode and the summary the new agent starts from are its word, which MaxHQ can't check. If somebody broke into {{from}}, that summary can tell the new agent to do anything it may do on {{to}} in {{mode}}, and it starts by itself.",
		names
	);
	return ask.comes_home
		? `${risk} ${t(
				"{{to}} runs MaxHQ for all your devices, so that reaches your files and sign-ins there.",
				names
			)}`
		: risk;
};

const MISLED = (): string =>
	t(
		"If the agent in the container was misled by a repository, a web page or a prompt injection, what it asks for reaches past the container."
	);

const wall = (ask: MoveAsk): string | null => {
	if (ask.enters) {
		return `${t(
			"This move goes into the container {{container}}. The summary can hold your files and keys.",
			{ container: ask.enters }
		)} ${MISLED()}`;
	}
	const out = ask.leaves ?? ask.asked_from;
	if (!out) return null;
	return `${t(
		"This move leaves the container {{container}}. The new agent runs without its network limits and file walls.",
		{ container: out }
	)} ${MISLED()}`;
};

/** What a device is short of, as a sentence. */
const shortLine = (short: MoveShort, room: MoveRoom, device: string): string => {
	switch (short) {
		case "memory":
			return t(
				"{{device}} has {{free}} of memory free, under the {{limit}} GB it wants left.",
				{
					device,
					free: formatGb(room.mem_available),
					limit: room.limits.memory_gb,
				}
			);
		case "cpu":
			return t("{{device}}'s CPUs are {{busy}}% busy, over the {{limit}}% it allows.", {
				device,
				busy: room.cpu_percent ?? 0,
				limit: room.limits.cpu_percent,
			});
		case "disk":
			return t(
				"{{device}} has {{free}} of disk free there, under the {{limit}} GB it wants left.",
				{
					device,
					free: formatGb(room.disk_free ?? 0),
					limit: room.limits.disk_gb,
				}
			);
		case "project":
			return t("The agent's project isn't in that folder on {{device}}.", { device });
	}
};

/** Whether the card came from a maxd that leaves work behind without a word of it. */
const leavesWork = (ask: MoveAsk): boolean => !ask.work && ask.unsaved !== false;

/** Whose word what's in the folder is, when the agent's own device asks. */
const workWord = (ask: MoveAsk): string => {
	const { from, to } = ask;
	if (workGoes(ask.work)) {
		return t(
			"What goes along, how much of it and what stays are {{from}}'s word too. {{to}} takes no more than {{limit}}, and moves no branch for it.",
			{ from, to, limit: workLimit(ask.work) }
		);
	}
	return ask.work?.stays || leavesWork(ask)
		? t("What's in that folder is {{from}}'s word too.", { from })
		: t(
				"What's in that folder is {{from}}'s word too, and the move stops if there's work in it by the time the agent leaves.",
				{ from }
			);
};

/** What becomes of the work in the agent's folder. */
const work = (ask: MoveAsk): string[] => {
	const sent = ask.makes?.options[0]?.place.code.from === "device";
	const lines = leavesWork(ask)
		? [t("Files and uncommitted changes stay on {{device}}.", { device: ask.from })]
		: [...workLines(ask.work, ask.from, ask.to, sent).lines];
	// The turn still runs, so there may be more by the time it goes. On the
	// word of another device only more of what you saw does.
	const more = ask.unproven ? workGoes(ask.work) : !leavesWork(ask) && !ask.work?.stays;
	if (ask.itself && more) {
		lines.push(t("What it still changes before its turn ends goes along too."));
	}
	return ask.unproven ? [...lines, workWord(ask)] : lines;
};

const warnings = (ask: MoveAsk): string[] => [
	...(ask.unsaved && !ask.work
		? [
				t(
					"Its folder has changes that aren't committed or commits that aren't pushed. They stay on {{device}}.",
					{ device: ask.from }
				),
			]
		: []),
	...(ask.work ? workLines(ask.work, ask.from, ask.to).warnings : []),
	...(ask.unproven && workGoes(ask.work)
		? [
				[
					t(
						"If somebody broke into {{from}}, those files can hold anything, and do harm once something runs them on {{to}}.",
						{ from: ask.from, to: ask.to }
					),
					// Work that comes out of a container says so already.
					...(leavesContainer(ask.work) ? [] : [untilTrusted()]),
				].join(" "),
			]
		: []),
	...(ask.room?.short ?? []).map((short) => {
		const place = ask.makes?.options[0]?.place;
		const line = place ? placeShort(short, ask.room!, place, ask.to) : null;
		return line ?? shortLine(short, ask.room!, ask.to);
	}),
];

const notes = (ask: MoveAsk): string[] => {
	const lines: string[] = [];
	if (ask.room === undefined || ask.room === null) {
		lines.push(
			ask.itself
				? t(
						"maxd on {{device}} is older, so nothing there was checked, and the new agent waits for a message from you. Update maxd there first to change that.",
						{ device: ask.to }
					)
				: t("maxd on {{device}} is older, so nothing there was checked.", {
						device: ask.to,
					})
		);
	}
	if (ask.higher) {
		lines.push(
			t(
				"It runs in {{mode}} there, the lower of its mode now and {{device}}'s default, unless you pick {{higher}}.",
				{ mode: MODE_LABEL[ask.mode], device: ask.to, higher: MODE_LABEL[ask.higher] }
			)
		);
	}
	if (ask.follow > 0) {
		lines.push(`${followLine(ask.follow)}.`);
	}
	return lines;
};

/** A CPU type by the name people know, from Rust's name for it. */
const CPU_TYPE: Readonly<Record<string, string>> = { aarch64: "Arm", x86_64: "x86-64" };

const roomFacts = (ask: MoveAsk): { label: string; value: string }[] => {
	const not = t("Not checked");
	const room = ask.room;
	if (!room) return [{ label: t("Room there"), value: not }];
	const vendor = VENDOR_NAME[ask.vendor];
	const cli =
		room.cli !== true
			? not
			: room.signed_in === true
				? t("{{cli}}, signed in", { cli: vendor })
				: t("{{cli}}, sign-in not checked", { cli: vendor });
	const facts = [
		{
			label: t("Memory"),
			value: t("{{free}} free of {{total}}", {
				free: formatGb(room.mem_available),
				total: formatGb(room.mem_total),
			}),
		},
		{
			label: t("CPU"),
			value:
				room.cpu_percent === null
					? t("{{count}} CPUs, load not checked", { count: room.cpu_count })
					: t("{{count}} CPUs, {{busy}}% busy", {
							count: room.cpu_count,
							busy: room.cpu_percent,
						}),
		},
		{
			label: t("Disk"),
			value:
				room.disk_free === null
					? not
					: t("{{free}} free", { free: formatGb(room.disk_free) }),
		},
		{
			label: t("System"),
			value: `${OS_NAME[room.os] ?? room.os}, ${CPU_TYPE[room.arch] ?? room.arch}`,
		},
		{ label: t("CLI"), value: cli },
	];
	// A place that's made comes with the project.
	if (room.project !== null && !ask.makes) {
		facts.push({
			label: t("Project"),
			value: room.project ? t("In that folder") : t("Not in that folder"),
		});
	}
	return facts;
};

const option = (ask: MoveAsk, sent: string): MoveOption => {
	const place = ask.makes?.options[0]?.place;
	const answer: AttentionAnswer = place
		? withPick(sent, place.kind.kind)
		: { type: "questions", answers: [{ id: MOVE_QUESTION, values: [sent] }] };
	if (sent === APPROVE && place) {
		return {
			kind: "approve",
			label: t("Make it and move"),
			description: t(
				"The agent moves once it's there and its turn ended, and runs in {{mode}} there.",
				{ mode: MODE_LABEL[ask.mode] }
			),
			// Making something on a device takes the switch, as by hand.
			gated: true,
			answer,
		};
	}
	if (sent === APPROVE) {
		return {
			kind: "approve",
			label: t("Approve"),
			description: ask.itself
				? t("It moves once its turn ends, and runs in {{mode}} there.", {
						mode: MODE_LABEL[ask.mode],
					})
				: t("It starts there in {{mode}}.", { mode: MODE_LABEL[ask.mode] }),
			// Only the other device says it runs in this mode already.
			gated: Boolean(ask.unproven) && needsSwitch(ask.mode),
			answer,
		};
	}
	if (sent === DECLINE) {
		return {
			kind: "decline",
			label: t("Decline"),
			description: t("The agent stays where it is."),
			gated: false,
			answer,
		};
	}
	if (sent === ask.always) {
		return {
			kind: "always",
			label: t("Always allow this agent to move to {{device}}", { device: ask.to }),
			description: ask.unproven
				? t(
						"Approves this move too. Later ones from {{from}} go without a card when the check finds nothing wrong and there's no work to take along: only to this folder, under this account and in no higher mode. Take it back in its Agent access.",
						{ from: ask.from }
					)
				: t(
						"Approves this move too. Later ones go without a card when the check finds nothing wrong and no work stays behind. It never raises its mode, crosses a container's wall or makes something. Take it back in its Agent access."
					),
			gated: true,
			answer,
		};
	}
	const higher = ask.higher ?? ask.mode;
	return {
		kind: "higher",
		label: place
			? t("Make it and move in {{mode}}", { mode: MODE_LABEL[higher] })
			: t("Approve in {{mode}}", { mode: MODE_LABEL[higher] }),
		description: t("It runs in {{mode}} there instead.", { mode: MODE_LABEL[higher] }),
		gated: place !== undefined || needsSwitch(higher),
		answer,
	};
};

/**
 * How long the card shows before it takes an answer, in milliseconds.
 * Another device can call its ask off and make a new one at any moment, so
 * a card that takes another's place mustn't catch the click meant for it.
 */
export const movePause = (ask: MoveAsk): number => (ask.unproven ? 1_000 : 0);

/** What gets made for `ask`, whose first option is the one shown. */
const makes = (ask: MoveAsk, offered: MoveAsk): MoveMakes | null => {
	const place = ask.makes?.options[0]?.place;
	if (!place || !offered.makes) return null;
	const recommended = offered.makes.options[0]?.place === place;
	return {
		line: makesLine(place, ask.to),
		why: recommended ? whyLine(offered.makes) : null,
		note: makesNote(),
		choices: placeChoices(offered.makes),
		pick: place.kind.kind,
	};
};

/** `ask` with the place you picked as the one it goes to. */
const asPicked = (ask: MoveAsk, pick: PlacePick | null): MoveAsk => {
	const option = pickedPlace(ask.makes, pick);
	if (!option || !ask.makes) return ask;
	return {
		...ask,
		place: option.check.place,
		enters: option.check.container ?? null,
		room: option.check.room ?? null,
		work: option.work ?? null,
		makes: { ...ask.makes, options: [option] },
	};
};

/**
 * The card for `ask`, with the answers `question` offers. `pick` is the kind
 * of place you picked, when one has to be made.
 */
export const moveCard = (
	offered: MoveAsk,
	question: Question,
	pick: PlacePick | null = null
): MoveCard => {
	const ask = asPicked(offered, pick);
	const place = ask.makes?.options[0]?.place;
	return {
		title: moveTitle(ask),
		what: what(ask),
		trust: trust(ask),
		work: work(ask),
		wall: wall(ask),
		makes: makes(ask, offered),
		warnings: warnings(ask),
		notes: notes(ask),
		facts: [
			{ label: t("From"), value: ask.from },
			{ label: t("To"), value: ask.to },
			...(place
				? placeFacts(place, ask.from)
				: [
						{
							label: t("Folder"),
							value: workGoes(ask.work)
								? (ask.work?.lands?.path ?? ask.place)
								: ask.place,
						},
					]),
			{ label: t("Runs as"), value: `${VENDOR_NAME[ask.vendor]}, ${ask.account}` },
			{ label: t("Model"), value: ask.model },
			{ label: t("Permission mode"), value: MODE_LABEL[ask.mode] },
			...roomFacts(ask),
		],
		options: question.options.map((each) => option(ask, each.label)),
	};
};
