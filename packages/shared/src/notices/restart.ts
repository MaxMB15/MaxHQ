// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agents a restart of a device cut off: the ones that were working, or
// waiting on you, when it went down. One notification names them all, and
// its click, its push and its row in the bell open the list of them, those
// that wait for you first, so you see at once which to look at.

import { t } from "../i18n";

import type { AgentId, DeviceId, DeviceRestart, Notice } from "../bindings";
import type { ViewState } from "../view/replica";
import { deviceName } from "../view/select";

/** How maxd names a restart where a push names an agent: `restart:<device>`. */
export const RESTART_PUSH = "restart:";

/** The device a push about a restart names, or null for a push about anything else. */
export const restartOfPush = (about: string): DeviceId | null =>
	about.startsWith(RESTART_PUSH) ? about.slice(RESTART_PUSH.length) || null : null;

/**
 * The device a notification's click names when it's about the device's
 * restart rather than an agent, or null. A restart's notification names
 * the device where an agent would be.
 */
export const restartClicked = (view: ViewState, id: string): DeviceId | null =>
	view.tables.agent.has(id) || !view.tables.device.has(id) ? null : id;

/** A restart to list: the device it happened on and the agents it cut off. */
export type RestartShown = { readonly device: DeviceId; readonly restart: DeviceRestart };

/** The restart a device's record names now, or null. */
export const restartOf = (view: ViewState, device: DeviceId): RestartShown | null => {
	const restart = view.tables.device.get(device)?.restart;
	return restart ? { device, restart } : null;
};

/** The restart a notice in the bell is about, or null for any other notice. */
export const restartOfNotice = (notice: {
	readonly device: DeviceId;
	readonly kind: Notice["kind"] | undefined;
	readonly restart?: DeviceRestart | null;
}): RestartShown | null =>
	notice.kind === "restart" && notice.restart
		? { device: notice.device, restart: notice.restart }
		: null;

/** One agent in the list. */
export type RestartRow = {
	readonly agent: AgentId;
	/** Its title, or what stands in for one. */
	readonly title: string;
	/** Whether it's gone since, so the row can't open it. */
	readonly gone: boolean;
};

/** The list: those that wait for you, then those that carry on, each in the device's order. */
export type RestartList = {
	readonly waiting: readonly RestartRow[];
	readonly carrying: readonly RestartRow[];
};

/** The agents a restart cut off, as the list shows them. */
export const restartList = (view: ViewState, restart: DeviceRestart): RestartList => {
	const row = (agent: AgentId): RestartRow => {
		const found = view.tables.agent.get(agent);
		return {
			agent,
			title: found ? found.title || t("This agent") : t("This agent is gone"),
			gone: !found,
		};
	};
	return { waiting: restart.stopped.map(row), carrying: restart.resumed.map(row) };
};

/** The list's title, such as "studio-mac restarted". */
export const restartTitle = (view: ViewState, device: DeviceId): string =>
	t("{{device}} restarted", { device: deviceName(view, device) });

/**
 * What a restart did to the agents it cut off, such as "Restarted while 3
 * agents were busy. 1 waits for you.".
 */
export const restartText = (resumed: number, stopped: number): string => {
	const total = resumed + stopped;
	const busy =
		total === 1
			? t("Restarted while an agent was busy.")
			: t("Restarted while {{count, number}} agents were busy.", { count: total });
	const then =
		stopped === 0
			? total === 1
				? t("It carries on.")
				: t("They carry on.")
			: resumed === 0
				? total === 1
					? t("It waits for you.")
					: t("They wait for you.")
				: t("{{count, number}} wait for you.", { count: stopped });
	return `${busy} ${then}`;
};

/** The words the list uses. */
export const RESTART_WORDS = {
	get waiting() {
		return t("Wait for you");
	},
	get waitingHint() {
		return t("Paused, or couldn't start again. Open one to carry on.");
	},
	get carrying() {
		return t("Carry on");
	},
	get carryingHint() {
		return t("Started again by themselves, or once their usage limit resets.");
	},
	get none() {
		return t("No agent was busy.");
	},
};
