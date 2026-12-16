// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The snooze choices for some agents, the same in their inbox menu and the
// command palette: the times set in Settings, until the limit resets when
// every one is at its limit, and a time of your own.

import type { Services } from "@/app/services";
import type { AgentId, Timestamp } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import { formatClock, formatWhen } from "@maxhq/shared/status/format";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";
import { type InboxMenu, limitSnoozedText } from "@maxhq/shared/view/inbox-actions";
import {
	pickSnoozePreset,
	resolveSnoozePresets,
	type SnoozePresetSetting,
} from "@maxhq/shared/view/snooze";

import { runSteps } from "./commands";
import { requestCustomSnooze } from "./custom-snooze";
import { noticesOf } from "./notices";

/** What the menu says when a snooze time passed while it was open. */
const PASSED = "That snooze time has passed. Choose another time.";

/** One way to snooze them. */
export type SnoozeChoice = {
	readonly id: string;
	/** Such as "Tomorrow (9:00 AM)". */
	readonly label: string;
	readonly run: () => void;
};

/** The choices for the agents `menu` was made for, worked out at `now`, or none when they can't snooze. */
export const snoozeChoices = (
	services: Services,
	menu: InboxMenu,
	presets: readonly SnoozePresetSetting[],
	now: Timestamp
): { readonly times: readonly SnoozeChoice[]; readonly custom: SnoozeChoice } | null => {
	const agents = menu.snooze;
	if (!agents) return null;
	const formatTime = (date: Date): string => formatClock(date.getTime());
	const shown = resolveSnoozePresets(new Date(now), { presets, formatTime });
	const snooze = (ids: readonly AgentId[], until: Timestamp) =>
		runSteps(services, [{ agents: ids, change: { change: "snooze", until } }]);

	const times = shown.map(({ id, label, whenLabel }): SnoozeChoice => ({
		id,
		label: `${label} (${whenLabel})`,
		run: () => {
			const preset = pickSnoozePreset({
				shown,
				id,
				now: new Date(now),
				presets,
				formatTime,
			});
			if (preset) snooze(agents, preset.until);
			else showFailure(noticesOf(services), t(PASSED));
		},
	}));
	if (menu.untilLimit) {
		const { label, steps } = menu.untilLimit;
		const only = steps.length === 1 ? steps[0]!.change : null;
		times.push({
			id: "limit",
			label: only?.change === "snooze" ? `${label} (${formatWhen(only.until, now)})` : label,
			run: () => runSteps(services, steps, steps.length > 1 ? limitSnoozedText : undefined),
		});
	}
	return {
		times,
		custom: {
			id: "custom",
			label: t("Custom…"),
			run: () => {
				void requestCustomSnooze(services).then((until) => {
					if (until !== null) snooze(agents, until);
				});
			},
		},
	};
};
