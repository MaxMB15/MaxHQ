// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How much memory, disk and idle CPU a device wants left before an agent
// moves to it, and how much of its unpushed work that agent brings. Below
// what it wants left the move's card warns, which you may pass, and an agent
// you let move without asking asks after all. More work than the limit
// stays where it is. Each can be off. A `maxd` from before this checks none
// of it.

import {
	type DeviceId,
	MOVE_SELF_SINCE,
	type MoveLimits as Wire,
	WORK_MOVES_SINCE,
} from "../bindings";
import { formatBytes } from "../agent-view/format";
import { t } from "../i18n";
import { formatFileSize } from "../local-models/wording";
import type { Option } from "../new-agent/spec";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** A device's limits, with none left out. 0 is off. */
export type MoveLimits = Required<Wire>;

/** The limits unless a device says otherwise. */
export const DEFAULT_MOVE_LIMITS: MoveLimits = {
	memory_gb: 2,
	disk_gb: 5,
	cpu_percent: 90,
	work_mb: 1000,
};

/** Whether a device's `maxd` takes the work of an agent that moves there. */
export const takesWork = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= WORK_MOVES_SINCE;
};

/** Whether a device's `maxd` checks its room for an agent that moves there. */
export const checksMoves = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= MOVE_SELF_SINCE;
};

/** A device's limits, with the defaults filled in. */
export const moveLimitsOf = (view: ViewState, device: DeviceId): MoveLimits => ({
	...DEFAULT_MOVE_LIMITS,
	...view.tables.device_settings.get(device)?.move_limits,
});

/** Whether two devices' limits say the same. */
export const sameMoveLimits = (a: Wire, b: Wire): boolean =>
	a.memory_gb === b.memory_gb &&
	a.disk_gb === b.disk_gb &&
	a.cpu_percent === b.cpu_percent &&
	a.work_mb === b.work_mb;

/** One limit, as a settings row. */
export type MoveLimitRow = {
	readonly key: keyof MoveLimits;
	readonly label: string;
	readonly options: readonly Option[];
};

/**
 * The choices for one limit, Off first. One set elsewhere that isn't among
 * them shows too, so the pick never reads as nothing.
 */
const choices = (
	offered: readonly number[],
	current: number,
	words: (value: number) => string,
	off: string = t("Off")
): Option[] =>
	[...new Set([0, ...offered, current])]
		.sort((a, b) => a - b)
		.map((value) => ({
			value: String(value),
			label: value === 0 ? off : words(value),
		}));

/**
 * The rows for a device's limits: free memory, free disk and busy CPUs, and
 * how much work comes along when its `maxd` takes any (`work`).
 */
export const moveLimitRows = (shown: Wire, work: boolean): readonly MoveLimitRow[] => {
	const limits = { ...DEFAULT_MOVE_LIMITS, ...shown };
	const left = (value: number) => t("At least {{value}} GB free", { value });
	return [
		{
			key: "memory_gb",
			label: t("Memory for a moved agent"),
			options: choices([1, 2, 4, 8, 16], limits.memory_gb, left),
		},
		{
			key: "disk_gb",
			label: t("Disk for a moved agent"),
			options: choices([1, 5, 10, 20, 50], limits.disk_gb, left),
		},
		{
			key: "cpu_percent",
			label: t("CPU for a moved agent"),
			options: choices([50, 70, 80, 90], limits.cpu_percent, (value) =>
				t("At most {{value}}% busy", { value })
			),
		},
		...(work
			? [
					{
						key: "work_mb" as const,
						label: t("Work a moved agent brings"),
						options: choices(
							[100, 500, 1000, 2000],
							limits.work_mb,
							(value) =>
								t("At most {{size}}", {
									size:
										value < 1000
											? formatBytes(value * 1e6)
											: formatFileSize(value * 1e6),
								}),
							t("As much as fits")
						),
					},
				]
			: []),
	];
};

/** What the limits do, for the line over the rows. */
export const moveLimitsHint = (name: string): string =>
	t(
		"Before an agent moves to {{name}}, its card shows what's free there. Below one of these it warns, and an agent you let move without asking asks first. Work over the last one stays on the device the agent leaves.",
		{ name }
	);
