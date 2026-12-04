// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card an agent's call opens when it reaches past its grant, or
// reaches another agent without one, in the reader's language. maxd words
// the question in English and sends the facts as `consent.reach`; a client
// words the card from those facts, and answers with the English labels
// maxd sent, which it matches on. A card that offers Always offers a time
// limit too when maxd takes one, answered by its option ID.

import { t } from "../i18n";
import { MODE_LABEL } from "../settings/permission";
import { formatClock } from "../status/format";
import type { AnswerKind } from "./access-card";

import type { PermissionMode, Question, ReachAsk } from "../bindings";

/** The question ID of a reach card. */
export const REACH_QUESTION = "agent-reach";

/** maxd's labels for the card's two plain answers. */
export const ALLOW_ONCE = "Allow once";
export const DENY = "Deny";

/** One answer on the card. */
export type ReachOption = {
	/** Which answer it is. */
	readonly kind: AnswerKind;
	/**
	 * The label to answer with, as maxd sent it, or null for Time limit,
	 * which asks how long first and answers with `timeLimitAnswer`.
	 */
	readonly answer: string | null;
	/** The label to show. */
	readonly label: string;
	/** What it does, in a line. */
	readonly description: string;
	/** Whether it lets the call go. */
	readonly allows: boolean;
	/** Whether it lasts past this call. */
	readonly lasting: boolean;
};

/** The card's words, in the reader's language. */
export type ReachCard = {
	/** Such as "Planner wants to message Release notes". */
	readonly title: string;
	/** What the caller reaches now and what could go wrong, in two sentences. */
	readonly risk: string;
	/** The message the call would send, when it sends one, to quote. */
	readonly message: string | null;
	/**
	 * When you pinned the target to the caller, or, when you never did,
	 * where the idea may come from and why nothing lasting is offered.
	 */
	readonly named: string;
	/** Whether you never named the target, so the card warns harder. */
	readonly strong: boolean;
	/** The details to judge it by, in order. */
	readonly facts: readonly { readonly label: string; readonly value: string }[];
	/** The answers, in the order maxd put them, with Time limit after Allow once. */
	readonly options: readonly ReachOption[];
};

/** `text` with its first letter in capitals, to start a sentence. */
const firstUp = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** The reach card a question is, or null when it's another question. */
export const reachOf = (question: Question): ReachAsk | null =>
	question.id === REACH_QUESTION ? (question.consent?.reach ?? null) : null;

/** The card's title, such as "Planner wants to message Release notes". */
export const reachTitle = (ask: ReachAsk): string => {
	const names = { caller: ask.caller, target: ask.target };
	switch (ask.act) {
		case "read":
			return t("{{caller}} wants to read {{target}}", names);
		case "message":
			return t("{{caller}} wants to message {{target}}", names);
		case "interrupt":
			return t("{{caller}} wants to interrupt {{target}}", names);
		case "stop":
			return t("{{caller}} wants to stop {{target}}", names);
		case "move":
			return t("{{caller}} wants to move {{target}}", names);
	}
};

/** What the caller reaches now. */
const opening = (ask: ReachAsk): string => {
	if (!granted(ask)) {
		return t("{{caller}} has no Agent access, so it asks you each time.", {
			caller: ask.caller,
		});
	}
	if (ask.has === "read" && ask.level === "control") {
		return t("{{caller}} may read {{target}} but not control it.", {
			caller: ask.caller,
			target: ask.target,
		});
	}
	return ask.picked
		? t("{{caller}} can reach only the agents it starts and the ones you picked.", {
				caller: ask.caller,
			})
		: t("{{caller}} can reach only the agents it starts.", { caller: ask.caller });
};

/**
 * What a message can make `name` do in `mode` on `device`, for the reach
 * card and the confirm before a Control pill. A null mode isn't known yet.
 */
export const modeRisk = (name: string, device: string, mode: PermissionMode | null): string => {
	const target = firstUp(name);
	if (mode === null) {
		return t(
			"{{target}} runs on {{device}}, so a message can make it change files and run commands.",
			{ target, device }
		);
	}
	const values = { target, device, mode: MODE_LABEL[mode] };
	switch (mode) {
		case "full_access":
		case "auto":
			return t(
				"{{target}} runs in {{mode}} on {{device}}, so a message can make it change files and run commands.",
				values
			);
		case "accept_edits":
			return t(
				"{{target}} runs in {{mode}} on {{device}}, so a message can make it change files.",
				values
			);
		case "ask":
			return t(
				"{{target}} runs in {{mode}} on {{device}}, so a message can make it ask you to let it change files and run commands.",
				values
			);
		case "plan":
			return t(
				"{{target}} runs in {{mode}} on {{device}}, so a message can make it read your files and plan changes.",
				values
			);
	}
};

/** What could go wrong if the call goes. */
const risk = (ask: ReachAsk): string => {
	switch (ask.act) {
		case "message":
			return modeRisk(ask.target, ask.device, ask.mode);
		case "interrupt":
			return t(
				"Interrupting {{target}} ends its current turn, so work it's doing stops partway.",
				{ target: ask.target }
			);
		case "stop":
			return t("Stopping {{target}} ends its work and the agents it started.", {
				target: ask.target,
			});
		case "move":
			return t(
				"Moving {{target}} stops it on {{device}} and starts it again elsewhere, from a summary of its conversation.",
				{ target: ask.target, device: ask.device }
			);
		case "read":
			return t(
				"{{target}}'s conversation can hold your files and keys, and {{caller}} could pass on what it reads.",
				{ target: firstUp(ask.target), caller: ask.caller }
			);
	}
};

/** Whether you named the target to the caller, and what follows from it. */
export const reachNamedLine = (ask: ReachAsk): string => {
	if (ask.named) {
		const values = { target: ask.target, time: formatClock(ask.named.at) };
		return ask.named.level === "control"
			? t("You pinned {{target}} in your message at {{time}}, with Control.", values)
			: t("You pinned {{target}} in your message at {{time}}, with Read.", values);
	}
	const why =
		ask.read_last === null
			? t("You haven't named {{target}}, so the idea may come from text {{caller}} read.", {
					target: ask.target,
					caller: ask.caller,
				})
			: t(
					"You haven't named {{target}}. {{caller}} asked after reading {{read}}'s output, so the idea may come from text it read.",
					{ target: ask.target, caller: ask.caller, read: ask.read_last }
				);
	const lasting =
		ask.level === "control"
			? t(
					"No lasting option here. To give lasting control, pin the agent in a message or use the sheet."
				)
			: t(
					"No lasting option here. To give lasting access, pin the agent in a message or use the sheet."
				);
	return `${why} ${lasting}`;
};

/** The Always answer's label. */
export const alwaysLabel = (ask: ReachAsk): string =>
	ask.level === "control"
		? t("Always let {{caller}} control it", { caller: ask.caller })
		: t("Always let {{caller}} read it", { caller: ask.caller });

/** The card's line in the inbox and its notification. */
export const reachSummary = (ask: ReachAsk): string => {
	const short = (): string => {
		switch (ask.act) {
			case "message": {
				if (ask.mode === null) return t("A message can make it change files.");
				const values = { target: firstUp(ask.target), mode: MODE_LABEL[ask.mode] };
				if (ask.mode === "ask") {
					return t(
						"{{target}} runs in {{mode}}, so a message can make it ask you to let it change files.",
						values
					);
				}
				if (ask.mode === "plan") {
					return t(
						"{{target}} runs in {{mode}}, so a message can make it plan changes.",
						values
					);
				}
				return t(
					"{{target}} runs in {{mode}}, so a message can make it change files.",
					values
				);
			}
			case "read":
				return t("Its conversation can hold your files and keys.");
			case "interrupt":
				return t("Its current turn stops partway.");
			case "stop":
				return t("It stops, with the agents it started.");
			case "move":
				return t("It stops here and starts again elsewhere.");
		}
	};
	return t("{{title}}. {{risk}} Hold to answer.", { title: reachTitle(ask), risk: short() });
};

/** Whether the caller holds a grant. A maxd that doesn't say asked only those. */
const granted = (ask: ReachAsk): boolean => ask.granted ?? true;

/** The Time limit answer, which a card offering Always offers too when maxd takes one. */
const timeOption = (ask: ReachAsk): ReachOption => ({
	kind: "time",
	answer: null,
	label: t("Time limit"),
	description:
		ask.level === "control"
			? t("Lets it message and control {{target}} until a time you pick.", {
					target: ask.target,
				})
			: t("Lets it read {{target}} until a time you pick.", { target: ask.target }),
	allows: true,
	lasting: false,
});

/** What Always keeps, in a line. */
const alwaysDescription = (ask: ReachAsk): string => {
	if (!granted(ask)) {
		return ask.level === "control"
			? t("Gives it Agent access that controls only {{target}}. Change it there.", {
					target: ask.target,
				})
			: t("Gives it Agent access that reads only {{target}}. Change it there.", {
					target: ask.target,
				});
	}
	return ask.level === "control"
		? t("Adds it to what this agent may control, for good.")
		: t("Adds it to what this agent may read, for good.");
};

/** One of the answers maxd offered, in the reader's language. */
const optionOf = (ask: ReachAsk, answer: string): ReachOption => {
	if (answer === ALLOW_ONCE) {
		return {
			kind: "once",
			answer,
			label: t("Allow once"),
			description: t("Lets this call go, this once."),
			allows: true,
			lasting: false,
		};
	}
	if (answer === DENY) {
		return {
			kind: "deny",
			answer,
			label: t("Deny"),
			description: t("Refuses this call."),
			allows: false,
			lasting: false,
		};
	}
	return {
		kind: "always",
		answer,
		label: alwaysLabel(ask),
		description: alwaysDescription(ask),
		allows: true,
		lasting: true,
	};
};

/**
 * The card for `ask`, with the answers maxd offered as `offered`, its
 * English labels. A card about an agent you named offers Allow once,
 * Always and Deny, and Time limit after Allow once when maxd takes one;
 * one about an agent you never named puts Deny first and offers nothing
 * lasting, which maxd decides and this keeps.
 */
export const reachCard = (ask: ReachAsk, offered: readonly string[]): ReachCard => {
	const facts = [
		{ label: t("Agent"), value: ask.caller },
		{ label: t("Target"), value: ask.target },
		{ label: t("Device"), value: ask.device },
	];
	if (ask.mode !== null) facts.push({ label: t("Mode"), value: MODE_LABEL[ask.mode] });
	return {
		title: reachTitle(ask),
		risk: `${opening(ask)} ${risk(ask)}`,
		message: ask.message,
		named: reachNamedLine(ask),
		strong: ask.named === null,
		facts,
		options: offered.flatMap((answer) => {
			const option = optionOf(ask, answer);
			const timed = ask.timed === true && offered.length > 2;
			return option.kind === "once" && timed ? [option, timeOption(ask)] : [option];
		}),
	};
};
