// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you can do about an agent's memory and CPU, the same in both apps:
// stop one of its processes after a question that names it and what stops
// with it, from its page, its runaway card or its device's Load rows, let
// a runaway run, clear runaways from the bell on every device, send a
// message waiting for memory now, and restart its CLI in place to free
// what it holds. `maxd` refuses a process that isn't the agent's, one
// already gone and the agent's own CLI, and its words show as they come.

import { behindSwitchText, keepsSwitch, waitsForSwitch } from "../agent-view/switching";
import type { Agent, AgentId, ProcessUse, SwitchAsk, UsageProcess } from "../bindings";
import { failureOf } from "../data/failure";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import { isWorking } from "../status/activity";
import type { ViewState } from "../view/replica";

import { keepsAgentLimits } from "./settings";
import { formatCpu, formatGb, type OpenRunaway } from "./usage";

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
 * Clears runaways from the bell on every device: `maxd` keeps each clear
 * while its process runs away, and a new runaway shows again. Resolves
 * with why one didn't clear, or null.
 */
export const clearRunawaysFor = async (
	source: Pick<DataSource, "clearRunaway">,
	runaways: readonly OpenRunaway[]
): Promise<string | null> => {
	const reasons = await Promise.all(
		runaways.map(({ agent, runaway: { kind, process } }) =>
			settle(
				() => source.clearRunaway(agent, kind, process.pid, process.start),
				(message) => message || t("Couldn't reach it. Try again.")
			)
		)
	);
	return reasons.find((why) => why !== null) ?? null;
};

/** A command's program, such as "node" for "/usr/local/bin/node server.js". */
export const commandName = (command: string): string => {
	const first = command.trim().split(/\s+/)[0] ?? "";
	return first.split(/[/\\]/).pop() || command;
};

/** A process on a device's Load page that Stop can reach. */
export type LoadStop = {
	readonly agent: Agent;
	/** The process, named by its program, such as "vitest". */
	readonly process: StoppableProcess;
};

/**
 * Stop for a Load row's process, or null for a row with none: no agent,
 * one the view no longer has or that has no limits, the agent's own CLI
 * or the holder `maxd` keeps it in, or a row from a `maxd` that sends no
 * start time to name the process by.
 */
export const loadStop = (
	view: ViewState,
	use: Pick<ProcessUse, "agent" | "pid" | "command" | "start" | "holder">
): LoadStop | null => {
	const agent = use.agent ? view.tables.agent.get(use.agent) : undefined;
	if (!agent || !hasAgentLimits(view, agent) || use.holder || use.start == null) return null;
	// The agent's own reading says whether it's the CLI and whether it
	// outlived the turn, so the question says what goes with it.
	const known = agent.usage?.top?.find((process) => process.pid === use.pid);
	if (agent.pid === use.pid || known?.cli) return null;
	return {
		agent,
		process: {
			name: commandName(use.command),
			pid: use.pid,
			start: use.start,
			...(known?.after_turn && known.start === use.start ? { after_turn: true } : {}),
		},
	};
};

/**
 * The id prefix `maxd` gives a message it holds back itself: until memory
 * frees up, or until the agent's worktree is ready.
 */
const HELD_MESSAGE = "maxhq-memory-";

/** Whether a queued message waits for memory rather than for the turn to end. */
export const waitsForMemory = (message: { readonly id: string }): boolean =>
	message.id.startsWith(HELD_MESSAGE);

/**
 * Whether a queued message waits for the agent's worktree instead: while
 * its setup command runs, or while `maxd` makes one again that went. An
 * agent in the line for memory says its place there.
 */
export const waitsForWorktree = (
	message: { readonly id: string },
	agent: Pick<Agent, "worktree" | "usage">
): boolean =>
	waitsForMemory(message) &&
	agent.worktree != null &&
	(agent.worktree.setup === "running" || agent.usage?.waiting == null);

/** What a queued message says it waits for: memory, the agent's switch, or the turn to end. */
export const queuedText = (
	message: { readonly id: string },
	agent: Pick<Agent, "queued_switch">
): string =>
	waitsForMemory(message)
		? t("Waits for memory")
		: waitsForSwitch(message)
			? behindSwitchText(agent)
			: t("Queued, sends when this turn ends");

/** What Stop says about the agent's own CLI, before asking `maxd`. */
export const itsCliText = (): string => t("That's the agent's CLI. Stop the agent instead.");

/** Restart CLI: its words and why it can't restart, if it can't. */
export type RestartCli = {
	readonly label: string;
	readonly detail: string;
	/** Why it can't restart now, or null when it can. */
	readonly off: string | null;
	/** What it asks of the agent's queued switch, or null to restart it now. */
	readonly ask: SwitchAsk | null;
};

/**
 * Restarts `agent`'s CLI in place, as `restartCli` offers it: `maxd` ends
 * it and starts it again on the same conversation, now or once its turn
 * ends. Resolves with why it didn't, or null.
 */
export const restartCliFor = async (
	source: Pick<DataSource, "restartCli" | "switchAgent">,
	agent: AgentId,
	ask: SwitchAsk | null
): Promise<string | null> => {
	const what = t("restart its CLI");
	let why: string | null;
	try {
		why = reasonOf(
			await (ask === null ? source.restartCli(agent) : source.switchAgent(agent, ask))
		);
	} catch (error) {
		why = error instanceof Error ? error.message : String(error);
		if (!why) return t("Couldn't {{what}}.", { what });
	}
	return why === null ? null : t("Couldn't {{what}}. {{why}}", { what, why });
};

/**
 * Restarts the agent's CLI, which frees its memory and starts the version
 * installed now, on the same conversation. While a turn runs it's queued
 * for the turn's end, where the device's `maxd` can, and picking it again
 * takes it back. Not when no CLI runs, as while it's asleep.
 */
export const restartCli = (view: ViewState, agent: Agent): RestartCli => {
	const running = agent.control === "held" && agent.session !== null && agent.asleep !== true;
	const detail = t("Frees its memory. It starts again at once and picks up the conversation.");
	const restart = (on: boolean): SwitchAsk => ({
		ask: "queue",
		change: { change: "restart", on },
	});
	if (agent.queued_switch?.restart)
		return {
			label: t("Don't restart CLI after this turn"),
			detail: t("A restart waits for the turn to end."),
			off: null,
			ask: restart(false),
		};
	if (!running || agent.link.state === "down")
		return {
			label: t("Restart CLI now"),
			detail,
			off: t("Its CLI isn't running."),
			ask: null,
		};
	const turn = isWorking(agent.activity) || agent.activity.state === "needs_input";
	return turn && keepsSwitch(view, agent)
		? { label: t("Restart CLI after this turn"), detail, off: null, ask: restart(true) }
		: {
				label: t("Restart CLI now"),
				detail,
				off: turn ? t("Not while a turn runs.") : null,
				ask: null,
			};
};
