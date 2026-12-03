// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The level each agent pill in a draft carries: the one you picked, or the
// one the words before it suggest. The composer shows it on the pill and
// sends it, and asks before a message gives an agent Control. A pill can
// only read for the agent itself, when either device's maxd is older than
// control pills, and from a phone the holder's device doesn't let give
// control, since that maxd refuses the grant.

import type { AccessLevel, AgentId, ControlUntil, DeviceId, Permission } from "../bindings";
import { t, type Language } from "../i18n";
import { agentDevice } from "../agent-view/move-agent";
import { attempt } from "../composer/send";
import type { DataSource } from "../data/source";
import type { AgentRef, Segment } from "../pills/draft";
import type { ViewState } from "../view/replica";

import { type ControlFacts, controlFacts, controlReason } from "./control";
import { holdsControl, takesAgentAccess } from "./grant";
import { type LevelSuggestion, suggestLevel } from "./phrases";

/**
 * "Read" or "Control", as a pill's badge says it. The context keeps the
 * level apart from "Read" as a past tense elsewhere.
 */
export const pillLevelWord = (level: AccessLevel): string =>
	level === "control" ? t("Control", { context: "level" }) : t("Read", { context: "level" });

/** The device at either end whose maxd is too old for control pills, or null. */
const olderEnd = (view: ViewState, holderDevice: DeviceId, ref: AgentRef): DeviceId | null => {
	const target = view.tables.agent.get(ref.agent);
	const device = (target && agentDevice(view, target)) ?? ref.device;
	return [holderDevice, device].find((each) => !takesAgentAccess(view, each)) ?? null;
};

/** What a pill can give the agent a draft goes to, past its level. */
export type PillAccess = {
	/** Whether that agent already controls the pill's, so Control asks nothing at send. */
	readonly held: boolean;
	/** A device at either end whose maxd is too old for control, so the pill only reads. */
	readonly older: DeviceId | null;
};

/**
 * What `holder`'s pill for `ref` can give, or null for a pill of `holder`
 * itself, which gives nothing.
 */
export const pillAccess = (
	view: ViewState,
	permissions: readonly Permission[],
	holder: AgentId,
	holderDevice: DeviceId,
	ref: AgentRef
): PillAccess | null => {
	if (ref.agent === holder) return null;
	const older = olderEnd(view, holderDevice, ref);
	return { held: older === null && holdsControl(view, permissions, holder, ref.agent), older };
};

/** The text on a pill's line before it, without the pills there. */
export const textBeforePill = (segments: readonly Segment[], index: number): string => {
	const text = segments
		.slice(0, index)
		.map((segment) => (segment.type === "text" ? segment.text : ""))
		.join("");
	return text.slice(text.lastIndexOf("\n") + 1);
};

/** The level a pill shows: the one you picked, else the one its words suggest. */
export const pillLevel = (ref: AgentRef, before: string, language: Language): AccessLevel =>
	ref.level ?? suggestLevel(before, language).level;

/** The draft with every agent pill at the level it shows, so the message names it. */
export const withPillLevels = (segments: readonly Segment[], language: Language): Segment[] =>
	segments.map((segment, index) =>
		segment.type === "pill" && segment.pill.type === "agent"
			? {
					type: "pill",
					pill: {
						...segment.pill,
						level: pillLevel(segment.pill, textBeforePill(segments, index), language),
					},
				}
			: segment
	);

/** The agent a draft goes to, where it runs, and whether this app may give it control. */
export type PillHolder = {
	readonly agent: AgentId;
	/** Its device, or null while the view lacks its folder. */
	readonly device: DeviceId | null;
	/** Whether that device lets this app give control: the Mac always, a phone with its switch on. */
	readonly lets: boolean;
};

/** Why a pill can only read. */
export type ReadOnly =
	/** It names the agent the message goes to. */
	| "self"
	/** A device's maxd is older than control pills, or the holder's device is unknown. */
	| "older"
	/** The holder's device doesn't let this phone give control. */
	| "phone";

/** One agent pill in a draft, at the level it goes at. */
export type PillLevel = {
	/** Its place among the draft's segments. */
	readonly index: number;
	readonly pill: AgentRef;
	/** The level it goes at. */
	readonly level: AccessLevel;
	/** What the words before it suggest. */
	readonly suggested: LevelSuggestion;
	/** Whether you set its level by hand. */
	readonly chosen: boolean;
	/** Why it can only read, or null when it can control. */
	readonly readOnly: ReadOnly | null;
	/** The device whose maxd is too old, or null, also while the holder's device is unknown. */
	readonly older: DeviceId | null;
};

/** The agent pills in `segments`, each at its level, in order. */
export const pillLevels = (
	view: ViewState,
	segments: readonly Segment[],
	holder: PillHolder,
	language: Language
): PillLevel[] =>
	segments.flatMap((segment, index): PillLevel[] => {
		if (segment.type !== "pill" || segment.pill.type !== "agent") return [];
		const { pill } = segment;
		const suggested = suggestLevel(textBeforePill(segments, index), language);
		const older = holder.device === null ? null : olderEnd(view, holder.device, pill);
		const readOnly: ReadOnly | null =
			pill.agent === holder.agent
				? "self"
				: holder.device === null || older !== null
					? "older"
					: holder.lets
						? null
						: "phone";
		const level = readOnly === null ? (pill.level ?? suggested.level) : "read";
		return [
			{ index, pill, level, suggested, chosen: pill.level !== undefined, readOnly, older },
		];
	});

/** `segments` with the pill at `index` set by hand to the level it isn't at. */
export const toggled = (
	segments: readonly Segment[],
	levels: readonly PillLevel[],
	index: number
): Segment[] => {
	const at = levels.find((each) => each.index === index);
	if (!at || at.readOnly !== null) return [...segments];
	const level: AccessLevel = at.level === "control" ? "read" : "control";
	return segments.map((segment, each): Segment =>
		each === index ? { type: "pill", pill: { ...at.pill, level } } : segment
	);
};

/** The agents a draft's pills give Control, each once. */
export const controlTargets = (segments: readonly Segment[]): AgentRef[] => {
	const seen = new Set<string>();
	return segments.flatMap((segment) => {
		if (segment.type !== "pill" || segment.pill.type !== "agent") return [];
		const ref = segment.pill;
		if (ref.level !== "control" || seen.has(ref.agent)) return [];
		seen.add(ref.agent);
		return [ref];
	});
};

/** The draft with the pills for `agents` at Read, for a message sent without giving Control. */
export const readOnlyFor = (segments: readonly Segment[], agents: ReadonlySet<string>): Segment[] =>
	segments.map((segment) =>
		segment.type === "pill" && segment.pill.type === "agent" && agents.has(segment.pill.agent)
			? { type: "pill", pill: { ...segment.pill, level: "read" } }
			: segment
	);

/** An agent a send would give control of, as the confirm names it. */
export type ControlAsk = {
	readonly ref: AgentRef;
	/** Its title, as the view knows it or the pill kept it. */
	readonly title: string;
	readonly facts: ControlFacts;
	/** Whether it already controls the holder, so the two would control each other. */
	readonly loop: boolean;
};

/** The confirm's warning when the target already controls the holder. */
export const loopLine = (target: string, holder: string): string =>
	t("{{target}} already controls {{holder}}, so they would control each other.", {
		target,
		holder,
	});

/** What a send needs for a draft's Control pills. */
export type ControlPlan = {
	/** The agents `holder` already controls, which go as Control without asking. */
	readonly held: ReadonlySet<AgentId>;
	/** The agents to confirm first, each once. */
	readonly asks: readonly ControlAsk[];
};

/**
 * Sorts a draft's Control pills for `holder`: those it holds, and those to
 * confirm. A pill that can only read is in neither.
 */
export const controlPlan = (
	view: ViewState,
	permissions: readonly Permission[],
	holder: PillHolder,
	segments: readonly Segment[],
	language: Language
): ControlPlan => {
	const held = new Set<AgentId>();
	const asks: ControlAsk[] = [];
	const seen = new Set<AgentId>();
	for (const { pill, level } of pillLevels(view, segments, holder, language)) {
		if (level !== "control" || seen.has(pill.agent)) continue;
		seen.add(pill.agent);
		if (holdsControl(view, permissions, holder.agent, pill.agent)) held.add(pill.agent);
		else
			asks.push({
				ref: pill,
				title: view.tables.agent.get(pill.agent)?.title || pill.title,
				facts: controlFacts(view, holder.agent, pill.agent),
				loop: holdsControl(view, permissions, pill.agent, holder.agent),
			});
	}
	return { held, asks };
};

/**
 * The draft as it goes out: each agent pill at the level it shows, and at
 * Control only for the agents in `allowed`. Only for a maxd that takes
 * agent access; an older one gets its pills as they were.
 */
export const sentLevels = (
	segments: readonly Segment[],
	language: Language,
	allowed: ReadonlySet<AgentId>
): Segment[] => {
	const levelled = withPillLevels(segments, language);
	const denied = controlTargets(levelled)
		.map((ref) => ref.agent)
		.filter((agent) => !allowed.has(agent));
	return readOnlyFor(levelled, new Set(denied));
};

/**
 * Gives `holder` control of each agent in `asks` you confirmed, one after
 * another, before the message that carries their pills goes. Stops at the
 * first that doesn't go through and says why in a sentence for the error
 * line, or gives null when all did.
 */
export const giveControl = async (
	source: Pick<DataSource, "grantControl">,
	view: ViewState,
	holder: AgentId,
	holderDevice: DeviceId,
	asks: readonly ControlAsk[],
	until: ControlUntil
): Promise<string | null> => {
	for (const { ref, title } of asks) {
		const target = view.tables.agent.get(ref.agent);
		const device = (target && agentDevice(view, target)) ?? ref.device;
		const reason = controlReason(
			await attempt(() =>
				source.grantControl(holder, holderDevice, ref.agent, device, until, null)
			)
		);
		if (reason !== null)
			return t("Couldn't give control of {{target}}. {{reason}}", { target: title, reason });
	}
	return null;
};
