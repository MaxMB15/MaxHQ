// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long an agent view you can't see keeps its feed before it lets it go,
// a setting each app keeps for itself since it's about that app's memory.
// Letting go closes the feed, which loads again when the view shows.

import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { minuteOptions } from "./minutes";

/** The times to pick from, in minutes, with 0 for never. */
export const LINGER_CHOICES: readonly number[] = [2, 5, 10, 30, 60, 0];

/** The time unless you pick another. */
export const DEFAULT_LINGER_MINUTES = 10;

/** The setting's label. */
export const LINGER_LABEL = "Unload hidden conversations after";

/** What a view loses when it lets go, under the setting. */
export const lingerNote = (): string =>
	t(
		"An agent you can't see, such as a tab behind another or a screen you left, keeps its conversation loaded this long. Then it unloads to save memory and loads again when you come back. Never keeps them all loaded, which uses more memory."
	);

/** The minutes kept as text, or the default for anything that isn't a choice. */
export const lingerOf = (kept: string | null | undefined): number => {
	const text = kept?.trim() ?? "";
	const minutes = /^\d+$/.test(text) ? Number(text) : NaN;
	return LINGER_CHOICES.includes(minutes) ? minutes : DEFAULT_LINGER_MINUTES;
};

/** How long a hidden view keeps its feed, or null to keep it for good. */
export const lingerMs = (minutes: number): number | null =>
	minutes === 0 ? null : minutes * 60_000;

/** The choices in words, Never last. */
export const lingerOptions = (current: number): Option[] => minuteOptions(LINGER_CHOICES, current);
