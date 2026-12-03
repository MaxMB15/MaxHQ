// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The level each agent pill in a draft carries: the one you picked, or the
// one the words before it suggest. The composer shows it on the pill and
// sends it, and asks before a message gives an agent Control.

import type { AccessLevel, AgentId, ControlUntil, DeviceId, Permission } from "../bindings";
import { t, type Language } from "../i18n";
import { agentDevice } from "../agent-view/move-agent";
import { attempt } from "../composer/send";
import type { DataSource } from "../data/source";
import type { AgentRef, Segment } from "../pills/draft";
import type { ViewState } from "../view/replica";

import { controlFailure } from "./control";
import { holdsControl, takesAgentAccess } from "./grant";
import { suggestLevel } from "./phrases";

/**
 * "Read" or "Control", as a pill's badge says it. The context keeps the
 * level apart from "Read" as a past tense elsewhere.
 */
export const pillLevelWord = (level: AccessLevel): string =>
	level === "control" ? t("Control", { context: "level" }) : t("Read", { context: "level" });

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
	const target = view.tables.agent.get(ref.agent);
	const device = (target && agentDevice(view, target)) ?? ref.device;
	const older = [holderDevice, device].find((each) => !takesAgentAccess(view, each)) ?? null;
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

/** What a send needs for a draft's Control pills. */
export type ControlPlan = {
	/** The agents `holder` already controls, which go as Control without asking. */
	readonly held: ReadonlySet<AgentId>;
	/** The pills to confirm first, each agent once. */
	readonly asks: readonly AgentRef[];
};

/**
 * Sorts a draft's Control pills for `holder`: those it holds, and those to
 * confirm. A pill of `holder` itself or across an older device reads only,
 * so it's in neither.
 */
export const controlPlan = (
	view: ViewState,
	permissions: readonly Permission[],
	holder: AgentId,
	holderDevice: DeviceId,
	segments: readonly Segment[],
	language: Language
): ControlPlan => {
	const held = new Set<AgentId>();
	const asks: AgentRef[] = [];
	for (const ref of controlTargets(withPillLevels(segments, language))) {
		const access = pillAccess(view, permissions, holder, holderDevice, ref);
		if (access === null || access.older !== null) continue;
		if (access.held) held.add(ref.agent);
		else asks.push(ref);
	}
	return { held, asks };
};

/**
 * The draft as it goes out: each agent pill at the level it shows, and at
 * Control only for the agents in `allowed`. Only for a maxd that takes
 * agent access; an older one gets its pills without a level.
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
 * Gives `holder` control of each of `targets` you confirmed, one after
 * another, before the message that carries their pills goes. Stops at the
 * first that doesn't go through and says why, or gives null when all did.
 */
export const giveControl = async (
	source: Pick<DataSource, "grantControl">,
	view: ViewState,
	holder: AgentId,
	holderDevice: DeviceId,
	targets: readonly AgentRef[],
	until: ControlUntil
): Promise<string | null> => {
	for (const ref of targets) {
		const target = view.tables.agent.get(ref.agent);
		const device = (target && agentDevice(view, target)) ?? ref.device;
		const failure = controlFailure(
			await attempt(() =>
				source.grantControl(holder, holderDevice, ref.agent, device, until, null)
			)
		);
		if (failure !== null) return failure;
	}
	return null;
};
