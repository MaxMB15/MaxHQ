// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When a device cleans up after finished work, as its settings have it. A
// `maxd` from before this leaves the settings out and cleans nothing up.

import {
	CLEAN_UP_BY_ITSELF,
	CLEAN_UP_DEFAULTS,
	type CleanUpMode,
	type CleanUpSettings,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { plural } from "../status/format";

/** A device's settings for the clean-up, with none left out. */
export type CleanUp = Required<CleanUpSettings>;

/** The settings with the defaults filled in. */
export const filledCleanUp = (kept: CleanUpSettings | undefined): CleanUp => ({
	...CLEAN_UP_DEFAULTS,
	...kept,
});

/**
 * How much a device cleans up now. While nothing goes by itself anywhere,
 * automatic comes down to suggesting, and what's stored stays as it is.
 */
export const modeNow = (kept: CleanUp): CleanUpMode =>
	!CLEAN_UP_BY_ITSELF && kept.mode === "automatic" ? "suggest" : kept.mode;

/** Whether two devices' settings say the same. */
export const sameCleanUp = (a: CleanUp, b: CleanUp): boolean =>
	a.mode === b.mode &&
	a.after_days === b.after_days &&
	a.build_days === b.build_days &&
	a.hold_days === b.hold_days &&
	a.notice_gb === b.notice_gb;

const MODES: readonly CleanUpMode[] = CLEAN_UP_BY_ITSELF
	? ["automatic", "suggest", "off"]
	: ["suggest", "off"];

const modeLabel = (mode: CleanUpMode): string => {
	switch (mode) {
		case "automatic":
			return t("Automatic and suggest");
		case "suggest":
			return t("Suggest only");
		case "off":
			return t("Off");
	}
};

/** One setting, as a row with a pick. */
export type CleanUpRow = {
	readonly key: keyof CleanUp;
	readonly label: string;
	readonly sub: string;
	readonly value: string;
	readonly options: readonly Option[];
	/** The settings with another pick. */
	readonly with: (value: string) => CleanUp;
};

/** A row that picks a number, with one set elsewhere among the choices. */
const numberRow = (
	shown: CleanUp,
	key: "after_days" | "build_days" | "hold_days" | "notice_gb",
	words: { readonly label: string; readonly sub: string },
	offered: readonly number[],
	name: (value: number) => string
): CleanUpRow => ({
	key,
	...words,
	value: String(shown[key]),
	options: [...new Set([...offered, shown[key]])]
		.sort((a, b) => a - b)
		.map((value) => ({ value: String(value), label: name(value) })),
	with: (value) => ({ ...shown, [key]: Number(value) }),
});

/** The rows for a device: how much goes by itself, how long it waits and when it says so. */
export const cleanUpRows = (shown: CleanUp): readonly CleanUpRow[] => {
	const days = (value: number): string => plural(value, "day");
	return [
		{
			key: "mode",
			label: t("Clean up finished worktrees"),
			sub: CLEAN_UP_BY_ITSELF
				? t(
						"Looks at the git worktrees of the repositories you use here, whoever made them. Automatic removes the ones that MaxHQ made for agents, or Claude Code for sub-agents, once they're certainly finished, a few a day, after you've checked the first list. It suggests the rest."
					)
				: t(
						"Looks at the git worktrees of the repositories you use here, whoever made them, and suggests which ones you can remove. Nothing goes by itself."
					),
			value: modeNow(shown),
			options: MODES.map((mode) => ({ value: mode, label: modeLabel(mode) })),
			with: (value) => ({
				...shown,
				mode: MODES.find((mode) => mode === value) ?? shown.mode,
			}),
		},
		numberRow(
			shown,
			"after_days",
			{
				label: t("Finished after"),
				sub: t(
					"How long nothing may have changed or used a worktree before it counts as finished."
				),
			},
			[1, 3, 7, 14, 30],
			days
		),
		numberRow(
			shown,
			"build_days",
			{
				label: t("Suggest clearing build folders after"),
				sub: t(
					"For worktrees that aren't finished and that nothing used for this long. Only what a build or an install made goes, such as node_modules, and only when you say so."
				),
			},
			[7, 14, 30, 60, 90],
			days
		),
		numberRow(
			shown,
			"hold_days",
			{
				label: t("Keep removed worktrees for"),
				sub: t(
					"With every file in them, so you can bring one back as it was. Then they're deleted for good, which is when their disk space is free."
				),
			},
			[3, 7, 14, 30, 60],
			days
		),
		numberRow(
			shown,
			"notice_gb",
			{
				label: t("Tell me from"),
				sub: t(
					"One notice a week at most, once there's this much to clean up. A disk that's almost full says so sooner, and what went by itself is named the same day."
				),
			},
			[5, 10, 25, 50, 100],
			(value) => t("{{value1}} GB", { value1: value })
		),
	];
};
