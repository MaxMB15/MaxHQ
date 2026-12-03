// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The choices for agents' memory and CPU: what a device's `maxd` does when
// memory runs short (Off, Gentle, Firm), an optional cap on what all its
// agents use, on Linux a cap on their cores, and for each agent a memory
// limit, Keep loaded and Full speed. A `maxd` from before
// AGENT_LIMITS_SINCE has none of them.

import {
	AGENT_LIMITS_SINCE,
	type AgentLimits,
	type DeviceId,
	type MemoryLimit,
	type MemoryMode,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { plural } from "../status/format";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

import { GIB, formatGb } from "./usage";

/** Whether `device`'s `maxd` takes these choices. */
export const keepsAgentLimits = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= AGENT_LIMITS_SINCE;
};

/** `limits` with the defaults for what it leaves out. */
export const filledAgentLimits = (
	limits: AgentLimits | null | undefined
): Required<AgentLimits> => ({
	memory_mode: limits?.memory_mode ?? "gentle",
	memory_cap_gib: limits?.memory_cap_gib ?? null,
	cores: limits?.cores ?? null,
});

/** A device's choices, with the defaults for what it leaves out. */
export const agentLimitsOf = (view: ViewState, device: DeviceId): Required<AgentLimits> =>
	filledAgentLimits(view.tables.device_settings.get(device)?.agent_limits);

/** The modes, mildest first. */
export const MEMORY_MODES: readonly MemoryMode[] = ["off", "gentle", "firm"];

/** A mode's name. */
export const memoryModeLabel = (mode: MemoryMode): string =>
	mode === "off" ? t("Off") : mode === "firm" ? t("Firm") : t("Gentle");

/** What a mode does, shown under the switch. */
export const memoryModeDetail = (mode: MemoryMode): string => {
	switch (mode) {
		case "off":
			return t(
				"MaxHQ leaves memory to the system. Idle agents still stop after the time below."
			);
		case "gentle":
			return t(
				"When the system warns, MaxHQ releases idle agents sooner and restarts big CLIs between turns. Running turns are never stopped."
			);
		case "firm":
			return t(
				"Starts at the first warning and also makes new turns wait in a fair line until memory frees up. Running turns are never stopped."
			);
	}
};

/** The modes to pick from, mildest first. */
export const memoryModeOptions = (): Option[] =>
	MEMORY_MODES.map((mode) => ({
		value: mode,
		label: memoryModeLabel(mode),
		detail: memoryModeDetail(mode),
	}));

/** What the Idle agents setting adds while memory is short. */
export const idleUnderPressure = (): string => t("Under memory pressure MaxHQ uses 10 minutes.");

/** The agent caps Settings offers, in GB, after No cap. */
export const MEMORY_CAPS_GIB = [8, 12, 16, 24] as const;

/** The caps to pick from: No cap, then the sizes, with "0" for none. */
export const memoryCapOptions = (current: number | null | undefined): Option[] => {
	const sizes: number[] = [...MEMORY_CAPS_GIB];
	if (current && !sizes.includes(current)) sizes.push(current);
	sizes.sort((a, b) => a - b);
	return [
		{ value: "0", label: t("No cap") },
		...sizes.map((gib) => ({ value: String(gib), label: formatGb(gib * GIB) })),
	];
};

/** What the cap line says under it. */
export const memoryCapDetail = (): string =>
	t("Starts the same steps once agents pass this, even when the device has room.");

/** The cap a picked value stands for, in GB, or null for No cap. */
export const memoryCapFrom = (value: string): number | null => {
	const gib = Number(value);
	return Number.isInteger(gib) && gib > 0 ? gib : null;
};

/** The core caps a Linux device offers, up to its own count when known. */
export const coreCapOptions = (
	current: number | null | undefined,
	cores?: number | null
): Option[] => {
	const counts = [1, 2, 4, 8, 16, 32, 64].filter((count) => !cores || count < cores);
	if (current && !counts.includes(current)) counts.push(current);
	counts.sort((a, b) => a - b);
	return [
		{ value: "0", label: t("No cap") },
		...counts.map((count) => ({ value: String(count), label: plural(count, "core") })),
	];
};

/** The agent limits Settings offers, in GB, between Auto and No limit. */
export const MEMORY_LIMITS_GIB = [2, 4, 8] as const;

/** A limit as a picker value: "auto", "no_limit" or its GB. */
export const memoryLimitValue = (limit: MemoryLimit | null | undefined): string =>
	!limit || limit.kind === "auto"
		? "auto"
		: limit.kind === "no_limit"
			? "no_limit"
			: String(limit.gib);

/** The limit a picker value stands for. Anything unknown reads as Auto. */
export const memoryLimitFrom = (value: string): MemoryLimit => {
	if (value === "no_limit") return { kind: "no_limit" };
	const gib = Number(value);
	return Number.isInteger(gib) && gib > 0 ? { kind: "gib", gib } : { kind: "auto" };
};

/** An agent's limits to pick from: Auto, the sizes, then No limit. */
export const memoryLimitOptions = (current: MemoryLimit | null | undefined): Option[] => {
	const sizes: number[] = [...MEMORY_LIMITS_GIB];
	if (current?.kind === "gib" && !sizes.includes(current.gib)) sizes.push(current.gib);
	sizes.sort((a, b) => a - b);
	return [
		{
			value: "auto",
			label: t("Auto"),
			detail: t("Restarts its CLI between turns past 1.5 GB while memory is short."),
		},
		...sizes.map((gib) => ({
			value: String(gib),
			label: formatGb(gib * GIB),
			detail: t("Past this, its CLI restarts between turns and new turns wait."),
		})),
		{
			value: "no_limit",
			label: t("No limit"),
			detail: t("MaxHQ never restarts its CLI for its size."),
		},
	];
};

/** What Keep loaded does, under the switch. */
export const keepLoadedDetail = (): string =>
	t("MaxHQ doesn't stop or restart this agent's CLI to free memory.");

/** What Full speed does, under the switch. */
export const fullSpeedDetail = (): string =>
	t(
		"Runs this agent at normal priority instead of below your apps. It applies from its CLI's next start, which MaxHQ makes between turns."
	);
