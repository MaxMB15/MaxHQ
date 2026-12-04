// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a background command or monitor an agent didn't mark with wait_on
// counts as once its turn ends: left running, so the agent is Done ·
// serving, or waited on, so it stays Waiting until the command ends. A
// `maxd` from before this setting doesn't report it, and counts such
// commands as left running. One that has it leaves the default out of
// its settings, so its link's protocol says whether it does.

import { type DeviceId, STATUSES_SINCE, type UnmarkedWork } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** What a device counts unmarked commands as unless it says otherwise. */
export const DEFAULT_UNMARKED_WORK: UnmarkedWork = "left_running";

/** Whether a device's `maxd` has the setting. */
export const knowsUnmarkedWork = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= STATUSES_SINCE;
};

/** One way to count unmarked commands, with the hint under the segment. */
export type UnmarkedWorkOption = {
	readonly value: UnmarkedWork;
	readonly label: string;
	readonly hint: string;
};

/** The choices, in the order the segment shows them. */
export const UNMARKED_WORK_OPTIONS: readonly UnmarkedWorkOption[] = [
	{
		value: "left_running",
		get label() {
			return t("Left running");
		},
		get hint() {
			return t("Counted as left running: the agent is Done · serving when its turn ends.");
		},
	},
	{
		value: "waiting",
		get label() {
			return t("Waiting");
		},
		get hint() {
			return t(
				"Counted as waiting: no Done until they end. A dev server it forgot to mark keeps it Waiting."
			);
		},
	},
];

/** The hint for a choice. */
export const unmarkedWorkHint = (value: UnmarkedWork): string =>
	UNMARKED_WORK_OPTIONS.find((option) => option.value === value)?.hint ?? "";
