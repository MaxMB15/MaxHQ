// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Why something you asked for didn't go through, in words. `refusalIn` is the
// one place that reads which results are a no, so a new kind of no can't pass
// for a yes on one page and not on another. Around it are the three ways to
// say it: a reason for a sentence of your own, a whole sentence, and a note
// under a setting. A reply to a change with a secret in it goes through
// `scrub` before it shows.

import type { CommandError } from "../bindings";
import { t } from "../i18n";
import { sentence } from "../status/format";

import type { ActionResult, CommandResult } from "./source";

/** A line under a form or a setting: how it went, or why it didn't. */
export type Note = {
	readonly text: string;
	readonly error: boolean;
	/** Whether it goes away by itself, as one that a save went through does. */
	readonly passing?: boolean;
};

type Refusal =
	| CommandError
	| { readonly kind: "refused"; readonly reason: string }
	| { readonly kind: "unknown_agent" };

/**
 * What said no, or null when it went through. Any other outcome did, even
 * one that came to something else, such as a worktree that stayed.
 */
const refusalIn = (result: ActionResult | CommandResult): Refusal | null => {
	if (result.status === "error") return result.error;
	switch (result.data?.status) {
		case "refused":
			return { kind: "refused", reason: result.data.reason };
		case "unknown_agent":
			return { kind: "unknown_agent" };
		default:
			return null;
	}
};

const reasonFor = (refusal: Refusal): string => {
	switch (refusal.kind) {
		case "not_found":
			return t("{{sentence_error_what}} isn't there anymore", {
				sentence_error_what: sentence(refusal.what),
			});
		case "not_connected":
			return t("{{error_device}} isn't connected", { error_device: refusal.device });
		case "failed":
			return sentence(refusal.message);
		case "refused":
			return sentence(refusal.reason);
		case "unknown_agent":
			return t("MaxHQ no longer knows this agent");
	}
};

const noWords = (): string => t("It didn't go through.");

const lineFor = (refusal: Refusal): string => {
	if (refusal.kind === "failed") return refusal.message || noWords();
	const reason = reasonFor(refusal);
	return reason === "" ? noWords() : `${reason}.`;
};

/**
 * Why it didn't go through, or null when it did, such as "Mac isn't
 * connected". It has no period, so it fits in a sentence of yours, and it's
 * empty when the device gave no reason.
 */
export const whyNot = (result: ActionResult | CommandResult): string | null => {
	const refusal = refusalIn(result);
	return refusal && reasonFor(refusal);
};

/**
 * The same as a line that stands on its own, period and all. An error's own
 * message shows as it came.
 */
export const failureLine = (result: ActionResult | CommandResult): string | null => {
	const refusal = refusalIn(result);
	return refusal && lineFor(refusal);
};

/**
 * The same for a note under a setting. The device's own words show as they
 * came, since they can be more than one sentence, and a device that isn't
 * there says that the setting stayed as it was.
 */
export const failureOf = (result: ActionResult | CommandResult): string | null => {
	const refusal = refusalIn(result);
	if (refusal === null) return null;
	switch (refusal.kind) {
		case "not_connected":
			return t("The device isn't connected, so nothing changed");
		case "refused":
			return refusal.reason || noWords();
		default:
			return lineFor(refusal);
	}
};

/**
 * Makes a call and says why it didn't go through, or null when it did.
 * `thrown` words an error the call threw, given its message, or "" when it
 * has none, and `words` reads the answer.
 */
export const failureFrom = async (
	call: () => Promise<ActionResult | CommandResult>,
	thrown: (message: string, error: unknown) => string = (message) => message || noWords(),
	words: (result: ActionResult | CommandResult) => string | null = failureLine
): Promise<string | null> => {
	try {
		return words(await call());
	} catch (error) {
		const message = error instanceof Error ? error.message : error;
		return thrown(typeof message === "string" ? message : "", error);
	}
};

/**
 * The text with the secret replaced by `<secret>`. A device that echoes what
 * it was sent in an error would otherwise put the secret on the screen.
 */
export const scrub = (text: string, secret: string): string =>
	secret ? text.split(secret).join("<secret>") : text;
