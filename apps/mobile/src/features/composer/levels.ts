// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The phone's words for pill levels and the confirm before a send with a
// Control pill. The levels themselves, what a send asks and the grants it
// makes come from the shared pill levels; this words why pills stay at
// Read and what the confirm names. Once you allow it, control is granted
// first and the message goes after, and a refusal keeps the message in the
// box.

import { t } from "@maxhq/shared/i18n";

import type { ControlFacts } from "@maxhq/shared/agent-access/control";
import type { PillLevel } from "@maxhq/shared/agent-access/pill-level";
import type { AgentRef } from "@maxhq/shared/pills/draft";
import { MODE_LABEL } from "@maxhq/shared/settings/permission";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

/** The pills a message's levels make Control, as the pills themselves. */
export const controlPills = (levels: readonly PillLevel[]): ReadonlySet<AgentRef> =>
	new Set(levels.filter((each) => each.level === "control").map((each) => each.pill));

/**
 * Why pills in a message stay at Read, a line for each reason, once each.
 * A pill for the agent itself needs none. The line for the phone comes
 * with where to turn on its switch.
 */
export const readOnlyLines = (view: ViewState, levels: readonly PillLevel[]): string[] => {
	const lines = levels.flatMap(({ pill, readOnly, older }): string[] => {
		if (readOnly === "phone") return [t("Pills stay at Read from this phone.")];
		if (readOnly !== "older") return [];
		return [
			older === null
				? t("{{name}} stays at Read until MaxHQ knows where this agent runs.", {
						name: pill.title,
					})
				: t(
						"{{name}} stays at Read, since maxd on {{device}} is older than control pills.",
						{
							name: pill.title,
							device: deviceName(view, older),
						}
					),
		];
	});
	return [...new Set(lines)];
};

/** What the confirm says about where an agent runs, or null while it's unknown. */
export const factsLine = (facts: ControlFacts, holder: string): string | null => {
	const { mode, deviceName: device, crossesDevices } = facts;
	if (device === null)
		return mode === null ? null : t("Runs in {{mode}}.", { mode: MODE_LABEL[mode] });
	if (mode === null)
		return crossesDevices
			? t("Runs on {{device}}, another device than {{holder}}'s.", { device, holder })
			: t("Runs on {{device}}.", { device });
	const values = { mode: MODE_LABEL[mode], device, holder };
	return crossesDevices
		? t("Runs in {{mode}} on {{device}}, another device than {{holder}}'s.", values)
		: t("Runs in {{mode}} on {{device}}.", values);
};
