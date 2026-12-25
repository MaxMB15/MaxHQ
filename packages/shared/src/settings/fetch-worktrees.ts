// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether a device fetches the branch a new worktree starts from first, so
// an agent starts from the remote's newest commit. It's on unless you turn
// it off. A `maxd` from before this setting doesn't report it and fetches
// nothing.

import type { DeviceId } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

/** Whether a device's `maxd` has the setting, as its settings show. */
export const fetchesWorktrees = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.fetch_worktrees !== undefined;

/** The switch's words, for both apps and the settings search. */
export const FETCH_WORDS = {
	get label() {
		return t("Fetch before making a worktree");
	},
	get sub() {
		return t(
			"So it starts from the remote's newest commit. When the remote doesn't answer within a few seconds, it starts from what was fetched last, and the conversation says so. Commits you haven't pushed are never left out."
		);
	},
};
