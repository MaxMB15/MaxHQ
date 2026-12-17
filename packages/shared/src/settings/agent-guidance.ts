// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether new agents on a device read the short text on writing replies
// you can click, GUIDANCE in crates/core/src/tools.rs: a command in a block
// with Run, a file with its line, data as a visual. It's on unless you turn
// it off, which saves its tokens. A conversation keeps the text it started
// with, since changing it would throw its prompt cache away. A `maxd` from
// before this setting doesn't report it.

import type { DeviceId } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

/** Whether a device's `maxd` has the setting, as its settings show. */
export const knowsGuidance = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.agent_guidance !== undefined;

/** The card's words, for both apps and the settings search. */
export const GUIDANCE_WORDS = {
	get group() {
		return t("Replies");
	},
	get label() {
		return t("Tell new agents what you can click");
	},
	get sub() {
		return t(
			"A short text asks agents to put a command you should run in its own block, name a file with its line, and show data as a visual. It adds about 100 tokens to each conversation. Agents that already started may keep what they have."
		);
	},
};
