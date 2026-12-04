// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a device's `maxd` does when an agent there needs access it doesn't
// have: a test device, starting an agent, or reaching another agent, with
// no grant or past the one it holds. Ask me holds the call and asks on a
// card in the agent's feed; Refuse turns it down as a `maxd` from before
// the cards did, apart from the reach cards those already showed.

import { ACCESS_ASK_SINCE, type DeviceId, type MissingAccess } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** Whether a device's `maxd` asks for missing access, and so has the setting. */
export const knowsMissingAccess = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= ACCESS_ASK_SINCE;
};

/** One choice for the setting. */
export type MissingAccessChoice = {
	readonly value: MissingAccess;
	readonly label: string;
	/** What it does, in a line. */
	readonly detail: string;
};

/** The setting's title. */
export const missingAccessTitle = (): string => t("When an agent needs access it doesn't have");

/** The choices, Ask me first, as the device has it before you change it. */
export const MISSING_ACCESS: readonly MissingAccessChoice[] = [
	{
		value: "ask",
		get label() {
			return t("Ask me");
		},
		get detail() {
			return t(
				"The call waits for your answer on a card in the agent's feed, for up to 10 minutes."
			);
		},
	},
	{
		value: "refuse",
		get label() {
			return t("Refuse");
		},
		get detail() {
			return t(
				"The call fails without asking, as before. An agent with Agent access still asks before it reaches an agent its access doesn't cover."
			);
		},
	},
];
