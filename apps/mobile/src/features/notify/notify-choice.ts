// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which notifications reach you, as a line of an agent's or a project's
// sheet that opens the choices in place: Default, which leaves it to the
// settings, or one of its own. The words are the desktop's.

import type { NotifyLevel } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import type { NotifyChoice } from "@maxhq/shared/notices/quiet";

import type { Choice } from "../../ui/choose-sheet";

/** The line. `now` shows on its right, when there's something to say. */
export const notifyChoice = (
	{
		choices,
		picked,
		now,
	}: {
		readonly choices: readonly NotifyChoice[];
		readonly picked: NotifyLevel | null | "mixed";
		readonly now?: string;
	},
	pick: (level: NotifyLevel | null) => void
): Choice => ({
	label: t("Notifications"),
	value: now,
	page: () => ({
		title: t("Notifications"),
		sections: [
			{
				choices: choices.map(({ level, label, detail }) => ({
					label,
					detail,
					checked: level === picked,
					pick: () => {
						if (level !== picked) pick(level);
					},
				})),
			},
		],
	}),
});
