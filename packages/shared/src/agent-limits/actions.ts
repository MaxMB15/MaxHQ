// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you can do about an agent's memory and CPU, the same in both apps:
// stop one of its processes after a question that names it and what stops
// with it, let a runaway run, send a message waiting for memory now, and
// restart its CLI to free what it holds. `maxd` refuses a process that
// isn't the agent's, one already gone and the agent's own CLI, and its
// words show as they come.

import type { Agent, AgentId, UsageProcess } from "../bindings";
import { failureOf } from "../data/failure";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import { isWorking } from "../status/activity";
import type { ViewState } from "../view/replica";

import { keepsAgentLimits } from "./settings";
import { formatCpu, formatGb } from "./usage";

/**
 * Whether `agent` has memory and CPU settings of its own: a lead agent
 * MaxHQ holds, on a device whose `maxd` takes them. A subagent shares its
 * lead's CLI, and MaxHQ can't restart a CLI it only watches.
 */
export const hasAgentLimits = (view: ViewState, agent: Agent): boolean => {
	if (agent.parent !== null || agent.control !== "held") return false;
	const device = view.tables.workspace.get(agent.workspace)?.device;
	return device !== undefined && keepsAgentLimits(view, device);
};

/** A process to stop: what `maxd` reports, or as much as the app found. */
export type StoppableProcess = Pick<UsageProcess, "name" | "pid" | "start"> &
	Partial<Pick<UsageProcess, "cli" | "after_turn">>;

/** Whether Stop can end the process: anything but the agent's own CLI. */
export const canStopProcess = (process: Pick<UsageProcess, "cli">): boolean => process.cli !== true;

/**
 * What a process or an agent uses, such as "120% CPU, 1.2 GB, after the
 * turn". Without a CPU reading it says the memory alone.
 */
export const processDetail = (
	process: Pick<UsageProcess, "cpu" | "memory"> & { readonly after_turn?: boolean }
): string => {
	const usage =
		process.cpu === null
			? formatGb(process.memory)
			: t("{{cpu}}, {{memory}}", {
					cpu: formatCpu(process.cpu),
					memory: formatGb(process.memory),
				});
	return process.after_turn ? t("{{usage}}, after the turn", { usage }) : usage;
};

/** The question before a Stop. */
export type StopQuestion = {
	readonly title: string;
	readonly detail: string;
	readonly action: string;
};

/**
 * The question before stopping `process` of the agent called `agent`. It
 * names the process and what stops with it: a process gets 5 seconds to
 * end before `maxd` ends it, and its children aren't asked.
 */
export const stopQuestion = (agent: string, process: StoppableProcess): StopQuestion => {
	const { name } = process;
	const pid = String(process.pid);
	return {
		title: t("Stop {{name}}?", { name }),
		detail: process.after_turn
			? t(
					"{{name}} (process {{pid}}) kept running after {{agent}}'s turn ended. It gets 5 seconds to quit, then it's ended, and whatever it serves stops with it, such as a dev server. {{agent}} and its conversation keep going.",
					{ name, pid, agent }
				)
			: t(
					"{{name}} (process {{pid}}) gets 5 seconds to quit, then it's ended. Whatever it does for {{agent}} stops with it, such as a build or a test run, and the command that started it fails. {{agent}} and its conversation keep going.",
					{ name, pid, agent }
				),
		action: t("Stop {{name}}", { name }),
	};
};

/** What `maxd` said back, or null when it did it. */
const reasonOf = (result: ActionResult): string | null =>
	result.status === "ok" && result.data.status === "unknown_agent"
		? t("MaxHQ no longer knows this agent.")
		: failureOf(result);

const settle = async (
	call: () => Promise<ActionResult>,
	thrown: (message: string) => string
): Promise<string | null> => {
	try {
		return reasonOf(await call());
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return thrown(message);
	}
};

/** Stops one process of `agent`. Resolves with why it didn't, or null. */
export const stopProcessFor = (
	source: Pick<DataSource, "stopProcess">,
	agent: AgentId,
	process: Pick<UsageProcess, "pid" | "start">
): Promise<string | null> =>
	settle(
		() => source.stopProcess(agent, process.pid, process.start),
		(message) =>
			message
				? t("Couldn't stop that process: {{message}}", { message })
				: t("Couldn't stop that process.")
	);

/** Stops warning about a runaway. Resolves with why it didn't, or null. */
export const letProcessRunFor = (
	source: Pick<DataSource, "letProcessRun">,
	agent: AgentId,
	process: Pick<UsageProcess, "pid" | "start">
): Promise<string | null> =>
	settle(
		() => source.letProcessRun(agent, process.pid, process.start),
		(message) => message || t("Couldn't reach it. Try again.")
	);

/** Sends `agent`'s messages waiting for memory now. Resolves with why it didn't, or null. */
export const startNowFor = (
	source: Pick<DataSource, "startNow">,
	agent: AgentId
): Promise<string | null> =>
	settle(
		() => source.startNow(agent),
		(message) => message || t("Couldn't reach it. Try again.")
	);

/**
 * The process with `pid` in `agent`'s tree, for a row that knows only the
 * pid, such as the device's busiest processes: from what `maxd` last
 * reported on the agent, else from its process list. Null when it's gone.
 */
export const findProcess = async (
	source: Pick<DataSource, "listProcesses">,
	agent: Agent,
	pid: number
): Promise<StoppableProcess | null> => {
	const shown = agent.usage?.top?.find((process) => process.pid === pid);
	if (shown) return shown;
	const listed = await source.listProcesses(agent.id);
	if (listed.status !== "ok" || listed.data.status !== "listed") return null;
	const found = listed.data.processes.find((process) => process.pid === pid);
	return found ? { name: found.name, pid: found.pid, start: found.start, cli: found.cli } : null;
};

/** The id prefix `maxd` gives a message it holds back until memory frees up. */
const MEMORY_MESSAGE = "maxhq-memory-";

/** Whether a queued message waits for memory rather than for the turn to end. */
export const waitsForMemory = (message: { readonly id: string }): boolean =>
	message.id.startsWith(MEMORY_MESSAGE);

/** What Stop says about the agent's own CLI, before asking `maxd`. */
export const itsCliText = (): string => t("That's the agent's CLI. Stop the agent instead.");

/** What Stop says about a process that's no longer there. */
export const goneText = (): string => t("That process already ended.");

/** Restart CLI now: its words and why it can't now, if it can't. */
export type RestartCli = {
	readonly label: string;
	readonly detail: string;
	/** Why it can't restart now, or null when it can. */
	readonly off: string | null;
};

/**
 * Restarts `agent`'s CLI by ending it; the next message starts it again.
 * Resolves with why it didn't, or null.
 */
export const restartCliFor = async (
	source: Pick<DataSource, "stopAgent">,
	agent: AgentId
): Promise<string | null> => {
	const what = t("restart its CLI");
	let why: string | null;
	try {
		why = reasonOf(await source.stopAgent(agent));
	} catch (error) {
		why = error instanceof Error ? error.message : String(error);
		if (!why) return t("Couldn't {{what}}.", { what });
	}
	return why === null ? null : t("Couldn't {{what}}. {{why}}", { what, why });
};

/**
 * Ends the agent's CLI to free its memory; the next message starts it
 * again on the same conversation. Not while a turn runs, which it would
 * cut off, nor when no CLI runs, as while it's asleep.
 */
export const restartCli = (agent: Agent): RestartCli => {
	const running = agent.control === "held" && agent.session !== null && agent.asleep !== true;
	const turn = isWorking(agent.activity) || agent.activity.state === "needs_input";
	return {
		label: t("Restart CLI now"),
		detail: t(
			"Frees its memory. The next message starts it again and picks up the conversation."
		),
		off:
			!running || agent.link.state === "down"
				? t("Its CLI isn't running.")
				: turn
					? t("Not while a turn runs.")
					: null,
	};
};
