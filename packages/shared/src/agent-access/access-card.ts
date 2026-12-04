// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card an agent's call opens when it asks for access it doesn't have: a
// test device, or starting an agent, with or without a grant. maxd words
// the question in English with Allow once and Deny for older apps, and
// sends the facts as `consent.access`; a client words the card from those
// facts and offers Allow once, Time limit, Always and Deny, answered by
// option ID. maxd keeps a time limit or Always in the agent's grant, and
// gives an agent without one a grant holding only what it asked for. An
// agent another agent started asks in its own feed and names that agent;
// its answers change the grant it was started under.

import { t } from "../i18n";
import { kindLabel } from "../test-hosts/hosts";
import { VENDOR_NAME } from "../status/usage";

import type { AccessAsk, AttentionAnswer, Question } from "../bindings";

/** The question ID of an access card. */
export const ACCESS_QUESTION = "agent-access";

/** The option IDs maxd takes on access and reach cards. */
export const ALLOW_ONCE_ID = "allow_once";
export const ALWAYS_ID = "always";
export const DENY_ID = "deny";

/** Which answer an option is. Time limit opens a dialog before it answers. */
export type AnswerKind = "once" | "time" | "always" | "deny";

/** One answer on the card. */
export type AccessOption = {
	readonly kind: AnswerKind;
	/** The label to show. */
	readonly label: string;
	/** What it lets the agent do, in a line. */
	readonly description: string;
	/** Whether it lets the call go. */
	readonly allows: boolean;
	/** Whether it lasts past this call. */
	readonly lasting: boolean;
	/** The answer to send, or null for Time limit, which asks how long first. */
	readonly answer: AttentionAnswer | null;
};

/** The card's words, in the reader's language. */
export type AccessCard = {
	/** Such as "Mobile build wants a test device". */
	readonly title: string;
	/** What it wants, such as "iOS Simulator on Mac". */
	readonly what: string;
	/** What could go wrong if you allow it. */
	readonly risk: string;
	/** Why it asks: no grant, or a grant that doesn't cover this. */
	readonly why: string;
	/** The details to judge it by, in order. */
	readonly facts: readonly { readonly label: string; readonly value: string }[];
	/** Allow once, Time limit, Always and Deny, in that order. */
	readonly options: readonly AccessOption[];
};

/** The access card a question is, or null when it's another question. */
export const accessOf = (question: Question): AccessAsk | null =>
	question.id === ACCESS_QUESTION ? (question.consent?.access ?? null) : null;

/** The card's title, such as "Mobile build wants to start an agent". */
export const accessTitle = (ask: AccessAsk): string =>
	ask.want.type === "lease"
		? t("{{caller}} wants a test device", { caller: ask.caller })
		: t("{{caller}} wants to start an agent", { caller: ask.caller });

/** What it wants, such as "iOS Simulator on Mac" or "Codex in ~/code/app on Mac". */
export const accessWhat = (ask: AccessAsk): string => {
	const want = ask.want;
	if (want.type === "lease") {
		return t("{{kind}} on {{device}}", { kind: kindLabel(want.kind), device: ask.device });
	}
	const vendor = VENDOR_NAME[want.vendor];
	return want.place === null
		? t("{{vendor}} on {{device}}", { vendor, device: ask.device })
		: t("{{vendor}} in {{place}} on {{device}}", {
				vendor,
				place: want.place,
				device: ask.device,
			});
};

/** What could go wrong if you allow it. */
export const accessRisk = (ask: AccessAsk): string => {
	const want = ask.want;
	const risk =
		want.type === "lease"
			? t(
					"{{caller}} would lease the {{kind}} on {{device}}. It runs what the agent sends it: apps it installs and commands it runs.",
					{ caller: ask.caller, kind: kindLabel(want.kind), device: ask.device }
				)
			: t(
					"A new {{vendor}} agent would work on its own with your account and use its usage. {{caller}} can control it and the agents it starts.",
					{ vendor: VENDOR_NAME[want.vendor], caller: ask.caller }
				);
	if (!ask.started_by) return risk;
	return `${risk} ${t(
		"A time limit or Always changes the Agent access it was started with, for every agent that runs under it."
	)}`;
};

/** Why the agent asks. */
export const accessWhy = (ask: AccessAsk): string => {
	if (!ask.granted) {
		return t("{{caller}} has no Agent access, so it asks you each time.", {
			caller: ask.caller,
		});
	}
	const want = ask.want;
	if (ask.started_by) {
		if (want.type === "lease") {
			return ask.outside
				? t(
						"It runs under the Agent access it was started with, which doesn't list the {{kind}}.",
						{ kind: kindLabel(want.kind) }
					)
				: t(
						"It runs under the Agent access it was started with, which asks you before each lease."
					);
		}
		return ask.outside
			? t(
					"It runs under the Agent access it was started with, which lets it start agents, but not this one."
				)
			: t(
					"It runs under the Agent access it was started with, which doesn't let it start agents."
				);
	}
	if (want.type === "lease") {
		return ask.outside
			? t("Its Agent access doesn't list the {{kind}}.", { kind: kindLabel(want.kind) })
			: t("Its Agent access asks you before each lease.");
	}
	return ask.outside
		? t("Its Agent access lets it start agents, but not this one.")
		: t("Its Agent access doesn't let it start agents.");
};

/** The card's line for a notification or a list, such as "Mobile build wants a test device: iOS Simulator on Mac". */
export const accessLine = (ask: AccessAsk): string =>
	t("{{title}}: {{what}}", { title: accessTitle(ask), what: accessWhat(ask) });

const DENIED = (): string => t("The call fails and the agent reads that you said no.");

/** What Always keeps, in a line. */
const alwaysLine = (ask: AccessAsk): string => {
	const want = ask.want;
	const what = accessWhat(ask);
	if (ask.started_by) {
		if (want.type === "lease") {
			return t(
				"Saved in the Agent access it was started with, under Test devices. Change it there."
			);
		}
		return ask.outside
			? t("Adds {{what}} to the start rules of the Agent access it was started with.", {
					what,
				})
			: t("Turns on Start agents in the Agent access it was started with, for {{what}}.", {
					what,
				});
	}
	if (want.type === "lease") {
		return ask.granted
			? t("Saved in its Agent access, under Test devices. Change it there.")
			: t("Gives it Agent access for the {{what}} only. Change it there.", { what });
	}
	if (!ask.granted) {
		return t("Gives it Agent access that starts only {{what}}. Change it there.", { what });
	}
	return ask.outside
		? t("Adds {{what}} to its start rules.", { what })
		: t("Turns on Start agents in its Agent access, for {{what}}.", { what });
};

/** The card for `ask`. */
export const accessCard = (ask: AccessAsk): AccessCard => {
	const want = ask.want;
	const facts = [{ label: t("Agent"), value: ask.caller }];
	if (ask.started_by) facts.push({ label: t("Started by"), value: ask.started_by });
	if (want.type === "lease") {
		facts.push({ label: t("Test device"), value: kindLabel(want.kind) });
	} else {
		facts.push({ label: t("Vendor"), value: VENDOR_NAME[want.vendor] });
		if (want.place !== null) facts.push({ label: t("Place"), value: want.place });
	}
	facts.push({ label: t("Device"), value: ask.device });
	const lease = want.type === "lease";
	const options: AccessOption[] = [
		{
			kind: "once",
			label: t("Allow once"),
			description: lease
				? t("This one lease, until it closes or its time runs out.")
				: t("This one agent. {{caller}} can control it and the agents it starts.", {
						caller: ask.caller,
					}),
			allows: true,
			lasting: false,
			answer: { type: "option", id: ALLOW_ONCE_ID },
		},
		{
			kind: "time",
			label: t("Time limit"),
			description: lease
				? t("{{kind}} leases on {{device}} until a time you pick.", {
						kind: kindLabel(want.kind),
						device: ask.device,
					})
				: t("Starting agents on {{device}} until a time you pick, within its limits.", {
						device: ask.device,
					}),
			allows: true,
			lasting: false,
			answer: null,
		},
		{
			kind: "always",
			label: t("Always"),
			description: alwaysLine(ask),
			allows: true,
			lasting: true,
			answer: { type: "option", id: ALWAYS_ID },
		},
		{
			kind: "deny",
			label: t("Deny"),
			description: DENIED(),
			allows: false,
			lasting: false,
			answer: { type: "option", id: DENY_ID },
		},
	];
	return {
		title: accessTitle(ask),
		what: accessWhat(ask),
		risk: accessRisk(ask),
		why: accessWhy(ask),
		facts,
		options,
	};
};

/**
 * The options a phone may pick: all but Always while its switch to change
 * access is off, which maxd checks too.
 */
export const phoneOptions = <T extends { readonly kind: AnswerKind }>(
	options: readonly T[],
	mayChangeAccess: boolean
): T[] => options.filter((option) => mayChangeAccess || option.kind !== "always");
