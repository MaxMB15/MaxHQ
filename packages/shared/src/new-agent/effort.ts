// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New agent form's effort levels: the ones it offers for the login and
// model you picked, and the one that goes in the spec. They show only for
// Claude Code and Codex on a maxd that sets levels, and Default leaves the
// level to the device.

import { effortChoices, setsEffort, takesEffort } from "../agent-view/effort";
import type { AgentSpec } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

import type { Option, Resolved } from "./spec";

/** The effort picker's entry that leaves the level to the device, whatever you picked last time. */
export const DEFAULT_EFFORT = "";

/**
 * The effort picker's entries: Default, then each level the picked login's
 * model takes. None when the login's vendor takes no level, its device's
 * maxd can't set one, or the model lists none, and the picker then hides.
 */
export const effortOptions = (view: ViewState, r: Resolved): Option[] => {
	const { account, device } = r;
	if (!account || !device || !takesEffort(account.vendor) || !setsEffort(view, device)) return [];
	const levels = effortChoices(null, r.model, account.models);
	if (levels.length === 0) return [];
	return [
		{ value: DEFAULT_EFFORT, label: t("Default") },
		...levels.map((level) => ({ value: level.value, label: level.label })),
	];
};

/**
 * The level to send: the one you picked while the picker still offers it,
 * else null for the device's default. A login or model you change to that
 * lacks your level drops it.
 */
export const effortToSend = (options: readonly Option[], picked: string | null): string | null =>
	picked !== null && picked !== DEFAULT_EFFORT && options.some((o) => o.value === picked)
		? picked
		: null;

/** The spec with the level you picked. With none, the spec leaves it out. */
export const withEffort = (spec: AgentSpec, effort: string | null): AgentSpec =>
	effort === null ? spec : { ...spec, effort };
