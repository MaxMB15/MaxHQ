// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long a workflow run that may run without its agents can go without
// a change before its device shows it as having no updates rather than
// running. A run whose agents stopped shows as stopped at once either way.
// Never keeps such a run running for as long as it hasn't finished. A
// `maxd` from before this setting doesn't report it, and shows every run
// that hasn't finished as running.

import {
	DEFAULT_WORKFLOW_QUIET_MINUTES,
	type DeviceId,
	WORKFLOW_QUIET_MAX_MINUTES,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import type { ViewState } from "../view/replica";

import { minuteOptions } from "./minutes";

/** The quiet period unless a device says otherwise: an hour. */
export const DEFAULT_QUIET_MINUTES: number = DEFAULT_WORKFLOW_QUIET_MINUTES;

/** The longest quiet period a device keeps, in minutes: a week. */
export const MAX_QUIET_MINUTES: number = WORKFLOW_QUIET_MAX_MINUTES;

/** The periods Settings offers, in minutes, with 0 for never. */
export const QUIET_MINUTES = [15, 30, 60, 180, 360, 1440, 0] as const;

/** Whether a device's `maxd` says when a run stopped or went quiet. */
export const knowsWorkflowQuiet = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.workflow_quiet_minutes !== undefined;

/** The periods to pick from, Never last. */
export const workflowQuietOptions = (current: number): Option[] =>
	minuteOptions(QUIET_MINUTES, current);

/** A period typed after Custom…, kept within what a device keeps. */
export const quietInRange = (minutes: number): number =>
	Math.min(MAX_QUIET_MINUTES, Math.max(0, Math.round(minutes)));

/** The card's words, for the settings page, its search and the guide. */
export const WORKFLOW_QUIET_WORDS = {
	get group() {
		return t("Workflow runs");
	},
	get hint() {
		return t("1 hour by default");
	},
	get quiet() {
		return t("Show a run as quiet after");
	},
	get quietHint() {
		return t(
			"A run that may go on without its agents, such as one a script or another tool moves, shows as having no updates once it hasn't changed for this long. A run whose agents stopped shows as stopped at once."
		);
	},
	get reset() {
		return t("Reset to default");
	},
};
