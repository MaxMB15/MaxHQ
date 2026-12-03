// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The level each agent pill in a message goes at, and what a send with a
// Control pill asks first. A pill starts at what the words before it
// suggest, and a tap sets it by hand, which the pill keeps. It can only
// read for itself, when either device's maxd is older than control pills,
// and from a phone the holder's device doesn't let do everything, since
// that maxd refuses the grant. A Control pill the agent doesn't hold yet
// asks in the box before the message goes; once you allow it, control is
// granted first and the message goes after, and a refusal keeps the
// message in the box.

import { t } from "@maxhq/shared/i18n";
import type { Language } from "@maxhq/shared/i18n";

import {
	type ControlFacts,
	controlFacts,
	shownControlRefusal,
} from "@maxhq/shared/agent-access/control";
import { type LevelSuggestion, suggestLevel } from "@maxhq/shared/agent-access/phrases";
import { alreadyControls, knowsAgentAccess } from "@maxhq/shared/agent-access/reach-lines";
import type {
	AccessLevel,
	AgentId,
	ControlUntil,
	DeviceId,
	Permission,
} from "@maxhq/shared/bindings";
import { attempt, failureOf } from "@maxhq/shared/composer/send";
import { MODE_LABEL } from "@maxhq/shared/settings/permission";
import type { DataSource } from "@maxhq/shared/data/source";
import { type AgentRef, markedText, type Segment } from "@maxhq/shared/pills/draft";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

/** Why a pill can only read. */
export type ReadOnly =
	/** It names the agent the message goes to. */
	| "self"
	/** A device's maxd is older than control pills. */
	| "older"
	/** The holder's device doesn't let this phone give control. */
	| "phone";

/** One agent pill in a message, at the level it goes at. */
export type PillLevel = {
	/** Its place among the message's segments. */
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
};

/** Where a message goes, and what this phone may do there. */
export type Holder = {
	/** The agent the message goes to, which would hold control. */
	readonly agent: AgentId;
	/** Its device, or null while the view lacks its folder. */
	readonly device: DeviceId | null;
	/** Whether that device lets this phone give control. */
	readonly lets: boolean;
};

const readOnlyOf = (view: ViewState, holder: Holder, pill: AgentRef): ReadOnly | null => {
	if (pill.agent === holder.agent) return "self";
	if (
		holder.device === null ||
		!knowsAgentAccess(view, holder.device) ||
		!knowsAgentAccess(view, pill.device)
	)
		return "older";
	return holder.lets ? null : "phone";
};

/** The agent pills in `segments`, each at its level, in order. */
export const pillLevels = (
	view: ViewState,
	segments: readonly Segment[],
	holder: Holder,
	language: Language
): PillLevel[] =>
	segments.flatMap((segment, index): PillLevel[] => {
		if (segment.type !== "pill" || segment.pill.type !== "agent") return [];
		const { pill } = segment;
		const suggested = suggestLevel(markedText(segments.slice(0, index)), language);
		const readOnly = readOnlyOf(view, holder, pill);
		const chosen = pill.level !== undefined;
		const level = readOnly === null ? (pill.level ?? suggested.level) : "read";
		return [{ index, pill, level, suggested, chosen, readOnly }];
	});

/** `segments` with the pill at `index` set by hand to the level it isn't at. */
export const toggled = (
	segments: readonly Segment[],
	levels: readonly PillLevel[],
	index: number
) => {
	const at = levels.find((each) => each.index === index);
	if (!at || at.readOnly !== null) return [...segments];
	const level: AccessLevel = at.level === "control" ? "read" : "control";
	return segments.map((segment, each): Segment =>
		each === index ? { type: "pill", pill: { ...at.pill, level } } : segment
	);
};

/**
 * `segments` as they go: each Control pill marked so, and each other
 * agent pill without a level, which reads as Read on any maxd.
 */
export const withLevels = (
	segments: readonly Segment[],
	levels: readonly PillLevel[]
): Segment[] => {
	const control = new Set(
		levels.filter((each) => each.level === "control").map((each) => each.index)
	);
	return segments.map((segment, index): Segment => {
		if (segment.type !== "pill" || segment.pill.type !== "agent") return segment;
		const pill = { ...segment.pill };
		delete pill.level;
		if (control.has(index)) pill.level = "control";
		return { type: "pill", pill };
	});
};

/** The pills a message's levels make Control, as the pills themselves. */
export const controlPills = (levels: readonly PillLevel[]): ReadonlySet<AgentRef> =>
	new Set(levels.filter((each) => each.level === "control").map((each) => each.pill));

/** An agent a send would give control of, which the confirm names. */
export type ControlAsk = {
	readonly target: AgentId;
	readonly device: DeviceId;
	readonly title: string;
	readonly facts: ControlFacts;
	/** Whether the target already controls the holder, so each could steer the other. */
	readonly loop: boolean;
};

/**
 * The agents the Control pills in `levels` name that `holder` doesn't
 * control yet, once each, in order. With none, the message goes without
 * asking.
 */
export const controlAsks = (
	view: ViewState,
	permissions: readonly Permission[],
	holder: AgentId,
	levels: readonly PillLevel[]
): ControlAsk[] => {
	const seen = new Set<AgentId>();
	return levels.flatMap(({ pill, level }): ControlAsk[] => {
		if (level !== "control" || seen.has(pill.agent)) return [];
		seen.add(pill.agent);
		if (alreadyControls(view, permissions, holder, pill.agent)) return [];
		return [
			{
				target: pill.agent,
				device: pill.device,
				title: view.tables.agent.get(pill.agent)?.title || pill.title,
				facts: controlFacts(view, holder, pill.agent),
				loop: alreadyControls(view, permissions, pill.agent, holder),
			},
		];
	});
};

/**
 * Why pills in a message stay at Read, a line for each reason, once each.
 * A pill for the agent itself needs none. The line for the phone comes
 * with where to turn on its switch.
 */
export const readOnlyLines = (
	view: ViewState,
	levels: readonly PillLevel[],
	holder: Holder
): string[] => {
	const lines = levels.flatMap(({ pill, readOnly }): string[] => {
		if (readOnly === "phone") return [t("Pills stay at Read from this phone.")];
		if (readOnly !== "older") return [];
		const older =
			holder.device === null || !knowsAgentAccess(view, holder.device)
				? holder.device
				: pill.device;
		return [
			older === null
				? t("{{name}} stays at Read until MaxHQ knows where this agent runs.", {
						name: pill.title,
					})
				: t(
						"{{name}} stays at Read, since maxd on {{device}} is older than control pills.",
						{
							name: pill.title,
							device: deviceName(view, older),
						}
					),
		];
	});
	return [...new Set(lines)];
};

/** What the confirm says about where an agent runs, or null while it's unknown. */
export const factsLine = (facts: ControlFacts, holder: string): string | null => {
	const { mode, deviceName: device, crossesDevices } = facts;
	if (device === null)
		return mode === null ? null : t("Runs in {{mode}}.", { mode: MODE_LABEL[mode] });
	if (mode === null)
		return crossesDevices
			? t("Runs on {{device}}, another device than {{holder}}'s.", { device, holder })
			: t("Runs on {{device}}.", { device });
	const values = { mode: MODE_LABEL[mode], device, holder };
	return crossesDevices
		? t("Runs in {{mode}} on {{device}}, another device than {{holder}}'s.", values)
		: t("Runs in {{mode}} on {{device}}.", values);
};

/** The confirm's warning when the target already controls the holder. */
export const loopLine = (target: string, holder: string): string =>
	t("{{target}} already controls {{holder}}, so each could steer the other.", { target, holder });

/** A refused or failed grant, in a sentence for the box's error line. */
const refusalOf = (
	result: Awaited<ReturnType<DataSource["grantControl"]>>,
	target: string
): string | null => {
	const reason =
		result.status === "ok" && result.data.status === "refused"
			? shownControlRefusal(result.data.reason)
			: failureOf(result);
	if (reason === null) return null;
	const said = /[.!?]$/.test(reason) ? reason : `${reason}.`;
	return t("Couldn't give control of {{target}}. {{reason}}", { target, reason: said });
};

/**
 * Gives `holder` control of each agent in `asks` until `until`, in order.
 * Returns why one didn't go, which stops the rest and keeps the message,
 * or null once all did.
 */
export const grantControls = async (
	source: DataSource,
	holder: AgentId,
	holderDevice: DeviceId,
	asks: readonly ControlAsk[],
	until: ControlUntil
): Promise<string | null> => {
	for (const ask of asks) {
		const result = await attempt(() =>
			source.grantControl(holder, holderDevice, ask.target, ask.device, until, null)
		);
		const refused = refusalOf(result, ask.title);
		if (refused !== null) return refused;
	}
	return null;
};
