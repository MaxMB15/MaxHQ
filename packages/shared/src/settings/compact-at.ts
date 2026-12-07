// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When Claude Code and Codex agents compact their conversation: at a token
// count each device sets per vendor, which an agent's own choice overrides.
// Zero, the default, leaves it to the model, which compacts as its window
// fills. A `maxd` from before this setting doesn't report it, and leaves it
// to the model too.

import type { Agent, DeviceId, DeviceSettings, Inbox, Vendor } from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { formatTokens } from "../status/format";
import { inboxOf } from "../view/inbox";
import type { ViewState } from "../view/replica";

/** Where agents compact until you pick otherwise, in tokens: 0, the model's own point. */
export const DEFAULT_COMPACT_AT = 0;

/** The lowest point an agent compacts at, in tokens. */
export const COMPACT_AT_MIN = 100_000;

/** The highest point you can type, in tokens. Past a model's window it compacts where the model does. */
export const COMPACT_AT_MAX = 10_000_000;

/** The points the menus and Settings offer, in tokens, before Model's own. */
export const COMPACT_AT_POINTS = [100_000, 150_000, 200_000, 300_000, 500_000] as const;

/** The picker value of Custom…, which asks for a point instead of setting one. */
export const COMPACT_AT_CUSTOM = "custom";

/** Whether a device's `maxd` has the setting, as its settings show. */
export const knowsCompactAt = (view: ViewState, device: DeviceId): boolean =>
	view.tables.device_settings.get(device)?.claude_compact_at !== undefined;

/** Whether agents of `vendor` take a point: Claude Code and Codex. */
export const compactsVendor = (vendor: Vendor): boolean =>
	vendor === "claude" || vendor === "codex";

/** A point as `maxd` sets it: null for 0, the model's own, and at least 100k otherwise. */
export const compactTokens = (tokens: number): number | null =>
	tokens > 0 ? Math.max(tokens, COMPACT_AT_MIN) : null;

type CompactSettings = Pick<DeviceSettings, "claude_compact_at" | "codex_compact_at">;

/** The device's point for agents of `vendor` without their own, or null for the model's own. */
export const deviceCompactAt = (
	settings: CompactSettings | null | undefined,
	vendor: Vendor
): number | null => {
	switch (vendor) {
		case "claude":
			return compactTokens(settings?.claude_compact_at ?? DEFAULT_COMPACT_AT);
		case "codex":
			return compactTokens(settings?.codex_compact_at ?? DEFAULT_COMPACT_AT);
		default:
			return null;
	}
};

/**
 * Where an agent of `vendor` compacts, in tokens: its own choice, else its
 * device's default, or null for the model's own point. As `maxd` works it
 * out, so only Claude Code and Codex agents have one.
 */
export const compactsAt = (
	inbox: Pick<Inbox, "compact_at"> | null | undefined,
	settings: CompactSettings | null | undefined,
	vendor: Vendor
): number | null => {
	if (!compactsVendor(vendor)) return null;
	const own = inbox?.compact_at;
	return own === null || own === undefined
		? deviceCompactAt(settings, vendor)
		: compactTokens(own);
};

const deviceOf = (view: ViewState, agent: Agent): DeviceId | undefined =>
	view.tables.workspace.get(agent.workspace)?.device;

/**
 * Whether `agent` takes a point of its own: a Claude Code or Codex lead
 * agent MaxHQ holds, on a device whose `maxd` has the setting. A subagent
 * has no inbox, and MaxHQ can't change a CLI it only watches.
 */
export const takesCompactAt = (view: ViewState, agent: Agent): boolean => {
	if (agent.parent !== null || agent.control !== "held" || !compactsVendor(agent.vendor)) {
		return false;
	}
	const device = deviceOf(view, agent);
	return device !== undefined && knowsCompactAt(view, device);
};

/** Where `agent` compacts, in tokens, or null when it doesn't take a point or leaves it to its model. */
export const agentCompactsAt = (view: ViewState, agent: Agent): number | null => {
	if (!takesCompactAt(view, agent)) return null;
	const device = deviceOf(view, agent);
	const settings = device === undefined ? undefined : view.tables.device_settings.get(device);
	return compactsAt(inboxOf(agent), settings, agent.vendor);
};

/** Where `agent`'s device compacts agents like it that have no point of their own. */
export const agentDeviceCompactAt = (view: ViewState, agent: Agent): number | null => {
	const device = deviceOf(view, agent);
	const settings = device === undefined ? undefined : view.tables.device_settings.get(device);
	return deviceCompactAt(settings, agent.vendor);
};

/** A point's name: "200k", or Model's own for none. */
export const compactAtLabel = (tokens: number | null): string =>
	tokens === null ? t("Model's own") : formatTokens(tokens);

/** What a Compact at row says under it. */
export const compactSoonerDetail = (): string =>
	t("Every message sends the whole conversation, so compacting sooner sends less.");

/** What the context meter adds, such as "Compacts at 200k". */
export const compactsAtText = (tokens: number): string =>
	t("Compacts at {{point}}", { point: formatTokens(tokens) });

/**
 * Where a context meter marks the point an agent compacts at, as a percent
 * of its window, or null when it compacts at the window's end or later.
 */
export const compactTick = (compactsAt: number | null, window: number): number | null =>
	compactsAt !== null && window > 0 && compactsAt < window ? (compactsAt / window) * 100 : null;

/** The points to pick from, with `current` among them when it's another. */
const pointsWith = (current: number | null | undefined): number[] => {
	const points: number[] = [...COMPACT_AT_POINTS];
	const shown = current ? compactTokens(current) : null;
	if (shown !== null && !points.includes(shown)) points.push(shown);
	return points.sort((a, b) => a - b);
};

const modelsOwn = (): Option => ({
	value: "0",
	label: t("Model's own"),
	detail: t("Compacts as its context window fills."),
});

const custom = (): Option => ({ value: COMPACT_AT_CUSTOM, label: t("Custom…") });

/** An agent's choice as a picker value: "default", "0" for the model's own, or its tokens. */
export const compactAtValue = (tokens: number | null | undefined): string =>
	tokens === null || tokens === undefined ? "default" : String(compactTokens(tokens) ?? 0);

/** The choice a picker value stands for, null for the device default. Custom… isn't one. */
export const compactAtFrom = (value: string): number | null => {
	const tokens = Number(value);
	return value.trim() !== "" && Number.isInteger(tokens) && tokens >= 0 ? tokens : null;
};

/**
 * An agent's choices: the device default, which says where that is, the
 * points, Model's own, then Custom….
 */
export const compactAtOptions = (
	current: number | null | undefined,
	fallback: number | null
): Option[] => [
	{
		value: "default",
		label: t("Device default ({{point}})", { point: compactAtLabel(fallback) }),
	},
	...pointsWith(current).map((tokens) => ({
		value: String(tokens),
		label: formatTokens(tokens),
	})),
	modelsOwn(),
	custom(),
];

/** A device's choices for one vendor: the points, Model's own, then Custom…. */
export const compactAtDefaultOptions = (current: number | null | undefined): Option[] => [
	...pointsWith(current).map((tokens) => ({
		value: String(tokens),
		label: formatTokens(tokens),
	})),
	modelsOwn(),
	custom(),
];

/** A device default as a picker value: its tokens, or "0" for the model's own. */
export const compactAtDefaultValue = (tokens: number | undefined): string =>
	String(compactTokens(tokens ?? DEFAULT_COMPACT_AT) ?? 0);

/** A device default a picker value stands for, 0 for the model's own. Custom… isn't one. */
export const compactAtDefaultFrom = (value: string): number => {
	const tokens = Number(value);
	return value.trim() !== "" && Number.isInteger(tokens) && tokens >= 0
		? tokens
		: DEFAULT_COMPACT_AT;
};

/**
 * The point you typed, in tokens: thousands, such as "250" or "250k", or a
 * whole count from 100,000, such as "250000". Null when it isn't a point
 * from 100k to 10M, or isn't digits.
 */
export const compactAtTyped = (text: string): number | null => {
	const match = /^(\d+)\s*(k?)$/i.exec(text.trim());
	if (!match) return null;
	const typed = Number(match[1]);
	const tokens = match[2] || typed <= COMPACT_AT_MAX / 1000 ? typed * 1000 : typed;
	return tokens >= COMPACT_AT_MIN && tokens <= COMPACT_AT_MAX ? tokens : null;
};

/** What the field starts with: the point in thousands, or empty for none. */
export const compactAtField = (tokens: number | null): string =>
	tokens === null ? "" : String(Math.round(tokens / 1000));

/** What Custom… says under its field, and in red once a typed point won't do. */
export const compactAtHint = (wrong: boolean): string => {
	const range = { min: formatTokens(COMPACT_AT_MIN), max: formatTokens(COMPACT_AT_MAX) };
	return wrong
		? t("Enter a point from {{min}} to {{max}}.", range)
		: t("Thousands of tokens, from {{min}} to {{max}}.", range);
};

/** The device's points in tokens, 0 for each model's own. */
export type CompactAtDefaults = {
	readonly claude_compact_at: number;
	readonly codex_compact_at: number;
};

/** One vendor's row in a device's New agents card. */
export type CompactAtDefaultRow = {
	readonly vendor: Vendor;
	readonly field: keyof CompactAtDefaults;
	readonly title: string;
	readonly sub: string;
	readonly value: string;
	readonly options: readonly Option[];
};

/** The rows for Claude Code, then Codex, as `shown` has them. */
export const compactAtDefaultRows = (shown: CompactAtDefaults): CompactAtDefaultRow[] => [
	{
		vendor: "claude",
		field: "claude_compact_at",
		title: t("Claude Code compacts at"),
		sub: t(
			"Agents here compact at this point unless you pick one for an agent. Compacting sooner sends less with each message."
		),
		value: compactAtDefaultValue(shown.claude_compact_at),
		options: compactAtDefaultOptions(shown.claude_compact_at),
	},
	{
		vendor: "codex",
		field: "codex_compact_at",
		title: t("Codex compacts at"),
		sub: t("The same for Codex agents."),
		value: compactAtDefaultValue(shown.codex_compact_at),
		options: compactAtDefaultOptions(shown.codex_compact_at),
	},
];
