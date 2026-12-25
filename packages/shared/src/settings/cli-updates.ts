// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a device keeps its agent CLIs current: whether Claude Code and Codex
// each update by themselves, the version you rolled back from, which stays
// out, and how long an agent on an old CLI sits idle before it moves to the
// new one. Cursor's CLI updates itself, so it has no mode. A `maxd` from
// before the modes has only the CLIs you ticked, and updates none by itself.

import {
	CLI_UPDATE_DEFAULTS,
	CLI_UPDATES_SINCE,
	type CliUpdateMode,
	type CliUpdates,
	type DeviceId,
	type Tool,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

import { minuteOptions } from "./minutes";

/** A CLI with an update mode. */
export type ModedCli = "claude" | "codex";

/** The settings with none left out. */
export type FilledCliUpdates = Required<CliUpdates>;

/** The settings with the defaults filled in. */
export const filledCliUpdates = (kept: CliUpdates | undefined): FilledCliUpdates => ({
	skipped: [],
	...(CLI_UPDATE_DEFAULTS as Required<Omit<CliUpdates, "skipped">>),
	...kept,
});

/** Whether a device's `maxd` keeps its CLIs current by itself. */
export const updatesClis = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= CLI_UPDATES_SINCE;
};

/** Whether a CLI has an update mode: any but Cursor's. */
export const hasMode = (tool: Tool): tool is ModedCli => tool !== "cursor";

/** The CLIs MaxHQ may update, as `maxd` lists them for a client from before the modes. */
export const tickedFor = (updates: CliUpdates): Tool[] =>
	(["claude", "codex"] as const).filter((tool) => filledCliUpdates(updates)[tool] !== "off");

/** Whether you rolled `tool` back from `version`, so it stays out. */
export const skipsVersion = (
	updates: CliUpdates | undefined,
	tool: Tool,
	version: string | null
): boolean =>
	updates?.skipped?.some((skip) => skip.tool === tool && skip.version === version) ?? false;

/** Whether two devices' settings say the same, skipped versions in any order. */
export const sameCliUpdates = (a: CliUpdates, b: CliUpdates): boolean => {
	const [one, two] = [filledCliUpdates(a), filledCliUpdates(b)];
	return (
		one.claude === two.claude &&
		one.codex === two.codex &&
		one.restart_idle_minutes === two.restart_idle_minutes &&
		one.skipped.length === two.skipped.length &&
		one.skipped.every((skip) => skipsVersion(two, skip.tool, skip.version))
	);
};

/** One mode to pick. */
export type CliModeOption = Option & { readonly value: CliUpdateMode };

/** What each mode is called and does. */
const MODES: Readonly<Record<CliUpdateMode, () => CliModeOption>> = {
	automatic: () => ({
		value: "automatic",
		label: t("Automatic"),
		detail: t("Installs each new version by itself"),
	}),
	ask: () => ({
		value: "ask",
		label: t("Ask"),
		detail: t("Shows when a new version is out, and you press Update"),
	}),
	off: () => ({
		value: "off",
		label: t("Off"),
		detail: t("MaxHQ doesn't update it"),
	}),
};

/**
 * The modes to pick from for a device's CLIs. One whose `maxd` is from
 * before the modes updates nothing by itself, so it has no Automatic.
 */
export const cliModeOptions = (view: ViewState, device: DeviceId): CliModeOption[] =>
	(updatesClis(view, device)
		? (["automatic", "ask", "off"] as const)
		: (["ask", "off"] as const)
	).map((mode) => MODES[mode]());

/** The idle times Settings offers, in minutes, with 0 for never. */
export const RESTART_IDLE_MINUTES = [0, 5, 10, 30, 60, 240] as const;

/** The longest idle time you can type: a week. */
export const MAX_RESTART_IDLE_MINUTES = 7 * 24 * 60;

/** The idle times to pick from, Never first. */
export const restartIdleOptions = (current: number): Option[] =>
	minuteOptions(RESTART_IDLE_MINUTES, current);
