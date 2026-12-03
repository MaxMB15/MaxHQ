// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's memory and CPU look like on the phone: the chip on its
// row, its Memory and CPU page with the busiest processes and its own
// limits, and the Stop that ends one of its processes, from that page, its
// runaway card or its device's Load page. Stop asks first, names the
// process and what goes with it, and shows the device's refusal. A Load row
// doesn't carry the start time Stop names a process by, so it comes from
// the agent's usage or else from its process list.

import { t } from "@maxhq/shared/i18n";

import { keepsAgentLimits } from "@maxhq/shared/agent-limits/settings";
import { formatCpu, formatGb, processKey, usageChip } from "@maxhq/shared/agent-limits/usage";
import { failureOf } from "@maxhq/shared/agent-view/answer";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type {
	Agent,
	AgentUsage,
	DeviceId,
	Inbox,
	InboxChange,
	MemoryLimit,
	ProcessUse,
	UsageProcess,
} from "@maxhq/shared/bindings";
import { attempt } from "@maxhq/shared/composer/send";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import { errorText } from "@maxhq/shared/timeline/store";
import { failureLines, inboxFailureOf } from "@maxhq/shared/view/inbox-actions";
import type { ViewState } from "@maxhq/shared/view/replica";

/** Whether the agent's More sheet offers Memory and CPU: a lead MaxHQ holds, on a device that takes the limits. */
export const showsLimits = (view: ViewState, agent: Agent): boolean => {
	if (agent.parent !== null || agent.control !== "held") return false;
	const device = agentDevice(view, agent);
	return device !== null && keepsAgentLimits(view, device);
};

/** The chip on an agent's row: its text, whether it stands out, and what a screen reader says. */
export type ChipLook = { readonly text: string; readonly hot: boolean; readonly spoken: string };

/** The chip by the shared rule, with an arrow while memory keeps growing. */
export const chipLook = (usage: AgentUsage | null | undefined): ChipLook | null => {
	const chip = usageChip(usage);
	if (!chip) return null;
	if (chip.kind === "cpu") return { text: chip.text, hot: true, spoken: chip.text };
	return chip.growing
		? {
				text: `${chip.text} ↗`,
				hot: true,
				spoken: t("{{memory}} and growing", { memory: chip.text }),
			}
		: { text: chip.text, hot: false, spoken: chip.text };
};

/** One of the busiest processes on the agent's page. */
export type BusyRow = {
	readonly key: string;
	readonly process: UsageProcess;
	/** Its CPU and memory, such as "340% CPU  1.2 GB". */
	readonly meta: string;
	/** Whether it runs after the agent's turn ended. */
	readonly after: boolean;
	/** Whether it has Stop: anything but the agent's CLI, which stops with the agent. */
	readonly stops: boolean;
};

/** The agent's busiest processes, as its device sorted them. */
export const busyRows = (usage: AgentUsage | null | undefined): BusyRow[] =>
	(usage?.top ?? []).map((process) => ({
		key: processKey(process),
		process,
		meta: [formatCpu(process.cpu), formatGb(process.memory)].join("  "),
		after: process.after_turn === true,
		stops: process.cli !== true,
	}));

/** What Stop asks before it ends `name`. */
export const stopProcessQuestion = (
	name: string
): { readonly title: string; readonly detail: string } => ({
	title: t("Stop {{name}}", { name }),
	detail: t(
		"MaxHQ asks {{name}} to end and ends it after 5 seconds if it's still running. Processes it started may stop with it, and a command waiting on it fails. The agent keeps running.",
		{ name }
	),
});

/** What Restart CLI now asks first. */
export const restartQuestion = (): { readonly title: string; readonly detail: string } => ({
	title: t("Restart CLI now"),
	detail: t(
		"Ends its CLI to free memory. A turn that's running stops too. The conversation stays, and the CLI starts again with your next message."
	),
});

/** Ends one process of the agent's. Resolves to the device's refusal, or null once it's done. */
export const stopProcess = async (
	source: Pick<DataSource, "stopProcess">,
	agent: Agent,
	process: Pick<UsageProcess, "pid" | "start">
): Promise<string | null> =>
	failureOf(await attempt(() => source.stopProcess(agent.id, process.pid, process.start)));

/** Lets a runaway run. Resolves to why it didn't go through, or null. */
export const letRun = async (
	source: Pick<DataSource, "letProcessRun">,
	agent: Agent,
	process: Pick<UsageProcess, "pid" | "start">
): Promise<string | null> =>
	failureOf(await attempt(() => source.letProcessRun(agent.id, process.pid, process.start)));

/** Starts the agent's turn that waits for memory. Resolves to why it didn't, or null. */
export const startNow = async (
	source: Pick<DataSource, "startNow">,
	agent: Agent
): Promise<string | null> => failureOf(await attempt(() => source.startNow(agent.id)));

/** A process on a device's Load page that Stop can reach: one an agent started, not its CLI. */
export type LoadStop = {
	readonly agent: Agent;
	readonly pid: number;
	/** The process's own name, such as "vitest", where the row shows its agent's. */
	readonly name: string;
};

/** A command's program, such as "node" for "/usr/local/bin/node server.js". */
export const commandName = (command: string): string => {
	const first = command.trim().split(/\s+/)[0] ?? "";
	return first.split(/[/\\]/).pop() || command;
};

/** The process that keeps an agent's CLI alive, which its Load rows list too. */
const HOLDER = /^maxhq-hold(\.exe)?$/i;

/**
 * Stop for a Load row's process, or null for a row with none: no agent,
 * one the view no longer has, the agent's own CLI or the holder that keeps
 * it, or a device whose maxd can't stop one process.
 */
export const loadStop = (
	view: ViewState,
	device: DeviceId,
	use: Pick<ProcessUse, "agent" | "pid" | "command"> | undefined
): LoadStop | null => {
	if (!use?.agent || !keepsAgentLimits(view, device)) return null;
	const agent = view.tables.agent.get(use.agent);
	const name = commandName(use.command);
	if (!agent || agent.pid === use.pid || HOLDER.test(name)) return null;
	return { agent, pid: use.pid, name };
};

/**
 * Ends a Load row's process. Its start comes from the agent's usage, else
 * from its process list; a process in neither has ended. Resolves to why it
 * didn't stop, or null.
 */
export const stopFromLoad = async (
	source: Pick<DataSource, "stopProcess" | "listProcesses">,
	stop: LoadStop
): Promise<string | null> => {
	let start = stop.agent.usage?.top?.find((p) => p.pid === stop.pid)?.start;
	if (start === undefined) {
		let listed: Awaited<ReturnType<DataSource["listProcesses"]>>;
		try {
			listed = await source.listProcesses(stop.agent.id);
		} catch (error) {
			return error instanceof Error && error.message
				? error.message
				: t("Couldn't reach it. Try again.");
		}
		if (listed.status === "error") return errorText(listed.error);
		if (listed.data.status !== "listed")
			return t("This device's maxd is too old to list processes.");
		start = listed.data.processes.find((p) => p.pid === stop.pid)?.start;
	}
	if (start === undefined) return t("That process already ended.");
	return stopProcess(source, stop.agent, { pid: stop.pid, start });
};

/** The agent's own limits as its page shows them. */
export type OwnLimits = {
	readonly memory_limit: MemoryLimit;
	readonly keep_loaded: boolean;
	readonly full_speed: boolean;
};

/** What you picked on the page that the device hasn't shown back yet. */
export type LimitPicks = Partial<OwnLimits>;

/** The agent's limits from its inbox, with the defaults for what it leaves out. */
export const ownLimits = (inbox: Inbox): OwnLimits => ({
	memory_limit: inbox.memory_limit ?? { kind: "auto" },
	keep_loaded: inbox.keep_loaded ?? false,
	full_speed: inbox.full_speed ?? false,
});

const sameLimit = (a: MemoryLimit, b: MemoryLimit): boolean =>
	a.kind === b.kind && (a.kind !== "gib" || (b.kind === "gib" && a.gib === b.gib));

/** The limits the page shows: what you just picked over what the inbox says. */
export const shownLimits = (inbox: Inbox, picks: LimitPicks): OwnLimits => ({
	...ownLimits(inbox),
	...picks,
});

/** The picks the inbox doesn't show yet, so the page keeps them until it does. */
export const pendingPicks = (inbox: Inbox, picks: LimitPicks): LimitPicks => {
	const own = ownLimits(inbox);
	const left: { -readonly [K in keyof OwnLimits]?: OwnLimits[K] } = {};
	if (picks.memory_limit && !sameLimit(picks.memory_limit, own.memory_limit))
		left.memory_limit = picks.memory_limit;
	if (picks.keep_loaded !== undefined && picks.keep_loaded !== own.keep_loaded)
		left.keep_loaded = picks.keep_loaded;
	if (picks.full_speed !== undefined && picks.full_speed !== own.full_speed)
		left.full_speed = picks.full_speed;
	return left;
};

/** The pick a change stands for. */
export const pickOf = (change: InboxChange): LimitPicks => {
	switch (change.change) {
		case "memory_limit":
			return { memory_limit: change.limit };
		case "keep_loaded":
			return { keep_loaded: change.on };
		case "full_speed":
			return { full_speed: change.on };
		default:
			return {};
	}
};

/**
 * Sends one of the agent's limits. Resolves to the sentence that says why
 * it didn't go through, such as "Couldn't change Keep loaded for Fix the
 * flaky test. Devbox isn't connected.", or null.
 */
export const setLimit = async (
	source: Pick<DataSource, "setInbox">,
	agent: Agent,
	change: InboxChange
): Promise<string | null> => {
	let results: readonly ActionResult[];
	try {
		results = await source.setInbox([agent.id], change);
	} catch (error) {
		results = [
			{
				status: "error",
				error: {
					kind: "failed",
					message: error instanceof Error ? error.message : String(error),
				},
			},
		];
	}
	const reason = results.map(inboxFailureOf).find((why) => why !== null) ?? null;
	return reason === null ? null : failureLines(change, [{ agent, reason }]).join(" ");
};
