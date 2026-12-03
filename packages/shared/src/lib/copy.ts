// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Copying to the clipboard, and saying for a moment whether it worked. Each
// client passes its own way to write to the clipboard.

import { t } from "../i18n";

import { useOutcome } from "./outcome";

/** How the last copy went, until it's forgotten a moment later. */
export type CopyState = "idle" | "copied" | "failed";

/** What a copy control says: `idle` until it's used, then how it went. */
export const copyLabel = (state: CopyState, idle: string): string =>
	state === "copied" ? t("Copied") : state === "failed" ? t("Couldn't copy") : idle;

/** How the last copy went, and the function that copies through `write`. */
export const useCopyWith = (
	write: (text: string) => Promise<unknown>
): [CopyState, (text: string) => void] => {
	const [outcome, run] = useOutcome(t("Couldn't copy"));
	const copy = (text: string) =>
		run(async () => {
			await write(text);
		});
	return [outcome.state === "done" ? "copied" : outcome.state, copy];
};
