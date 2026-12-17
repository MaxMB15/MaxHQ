// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The page of the sheet More opens under the last reply of a turn: fork the
// agent from there. It's plain data, so it can be tested without drawing it.

import { FORK_WORDS } from "@maxhq/shared/agent-view/fork";
import { t } from "@maxhq/shared/i18n";

import type { SheetPage } from "../../ui/choose-sheet";
import { NEEDS_SWITCH, switchLine } from "../phone/switch-line";

/**
 * The reply's page. Starting an agent needs the phone's switch, so unless
 * the agent's device `lets` this phone do everything, the choice is grayed
 * out and the footer says where to turn it on.
 */
export const replySheet = (lets: boolean, onFork: () => void): SheetPage => ({
	title: t("Reply"),
	sections: [
		{
			choices: [
				{
					label: FORK_WORDS.label,
					icon: "fork",
					detail: FORK_WORDS.about,
					...(lets ? {} : { disabled: true, note: t(NEEDS_SWITCH) }),
					pick: onFork,
				},
			],
		},
	],
	...(lets ? {} : { footer: switchLine() }),
});
