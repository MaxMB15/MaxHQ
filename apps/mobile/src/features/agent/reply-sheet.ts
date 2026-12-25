// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The pages of the sheets More opens in the conversation: under the last
// reply of a turn, to fork the agent from there, and under a message of
// yours that started a turn, to take the agent back to it. They're plain
// data, so they can be tested without drawing them.

import { FORK_WORDS } from "@maxhq/shared/agent-view/fork";
import { REWIND_WORDS } from "@maxhq/shared/agent-view/rewind";
import { t } from "@maxhq/shared/i18n";

import type { SheetPage } from "../../ui/choose-sheet";
import { gatedPage } from "../phone/switch-line";

/** The reply's page. Starting an agent needs the phone's switch. */
export const replySheet = (lets: boolean, onFork: () => void): SheetPage =>
	gatedPage(
		t("Reply"),
		{ label: FORK_WORDS.label, icon: "fork", detail: FORK_WORDS.about, pick: onFork },
		lets
	);

/**
 * Your message's page. Going back needs the phone's switch too, and while
 * `blocked` says why the agent can't go back, that shows in its place.
 */
export const messageSheet = (
	blocked: string | null,
	lets: boolean,
	onRewind: () => void
): SheetPage =>
	gatedPage(
		t("Your message"),
		{
			label: REWIND_WORDS.label,
			icon: "edit",
			detail: blocked ?? REWIND_WORDS.about,
			...(blocked === null ? {} : { disabled: true }),
			pick: onRewind,
		},
		lets
	);
