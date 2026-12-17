// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The pages of the sheets More opens in the conversation: under the last
// reply of a turn, to fork the agent from there, and under a message of
// yours that started a turn, to take the agent back to it. They're plain
// data, so they can be tested without drawing them.

import { FORK_WORDS } from "@maxhq/shared/agent-view/fork";
import { REWIND_WORDS } from "@maxhq/shared/agent-view/rewind";
import { t } from "@maxhq/shared/i18n";

import type { Choice, SheetPage } from "../../ui/choose-sheet";
import { NEEDS_SWITCH, switchLine } from "../phone/switch-line";

// A page with one choice, which needs the phone's switch. Unless the agent's
// device `lets` this phone do everything, it's grayed out and the footer
// says where to turn that on.
const gated = (title: string, choice: Choice, lets: boolean): SheetPage => ({
	title,
	sections: [{ choices: [lets ? choice : { ...choice, disabled: true, note: t(NEEDS_SWITCH) }] }],
	...(lets ? {} : { footer: switchLine() }),
});

/** The reply's page. Starting an agent needs the phone's switch. */
export const replySheet = (lets: boolean, onFork: () => void): SheetPage =>
	gated(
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
	gated(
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
