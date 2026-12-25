// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an app remembers of the tours: whether it offers them in the
// sidebar, whether you closed that line, which ones you finished, and the
// sample project it made, so quitting halfway loses nothing.

import type { Kept } from "../lib/kept-pref";
import { t } from "../i18n";

import type { SampleProject } from "./sample";
import { TOUR_IDS, type TourId } from "./tour";

export type TourPrefs = {
	/** Whether the sidebar may offer to show you how. */
	readonly offers: boolean;
	/** Whether the line there was opened or closed, or never needed. */
	readonly told: boolean;
	/** The tours you finished. */
	readonly finished: readonly TourId[];
	/** The sample project that's still there. */
	readonly sample: SampleProject | null;
};

const DEFAULTS: TourPrefs = { offers: true, told: false, finished: [], sample: null };

const sampleOf = (value: unknown): SampleProject | null => {
	if (typeof value !== "object" || value === null) return null;
	const { path, git } = value as Record<string, unknown>;
	return typeof path === "string" && path !== "" ? { path, git: git === true } : null;
};

/** Reads and writes them as JSON. What isn't there or makes no sense takes its default. */
export const TOUR_PREFS: Pick<Kept<TourPrefs>, "read" | "write" | "what"> = {
	read: (text) => {
		if (text === null) return DEFAULTS;
		const held = JSON.parse(text) as Partial<Record<keyof TourPrefs, unknown>> | null;
		const finished: readonly unknown[] = Array.isArray(held?.finished) ? held.finished : [];
		return {
			offers: held?.offers !== false,
			told: held?.told === true,
			finished: TOUR_IDS.filter((id) => finished.includes(id)),
			sample: sampleOf(held?.sample),
		};
	},
	write: (value) => JSON.stringify(value),
	what: () => t("what the tours remember"),
};
