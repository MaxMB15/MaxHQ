// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether the sidebar lists every folder an agent ran in on a device as a
// project, rather than only yours with the rest under Other places. Off by
// default. A `maxd` from before this setting doesn't report it, and lists
// every one.

import type { DeviceId } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

/** Whether a device's `maxd` has the setting, as its settings show. */
export const knowsEveryProject = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.every_project !== undefined;

/** What the setting is called, and what it does. */
export const EVERY_PROJECT_WORDS = {
	get label() {
		return t("List every folder an agent runs in");
	},
	get sub() {
		return t(
			"Off, the sidebar lists the projects you added or started an agent in, and the other places agents run in are under Other places."
		);
	},
};
