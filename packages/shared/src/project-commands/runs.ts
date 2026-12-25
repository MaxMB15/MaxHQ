// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Running the commands a project keeps. One goes as a command typed after
// `!!` does: in a shell of its own in the agent's folder, kept from the
// agent. A folder runs each of them once: agents that share a checkout share
// its dev server, and an agent in a worktree has its own. Whether one runs
// is read from the device's terminals, so it holds after a restart and for
// one started on another client or typed after `!`.

import type { AgentId, ProjectCommand, TerminalId, WorkspaceId } from "../bindings";
import { attempt } from "../composer/send";
import type { ActionResult, DataSource } from "../data/source";
import { t } from "../i18n";
import { runningCommand } from "../terminal/drawer";
import type { TerminalSize } from "../terminal/requests";
import { runnerOf } from "../terminal/runner";
import type { TerminalEntity } from "../terminal/select";
import { startApart } from "../terminal/start-run";
import { all, type ViewState } from "../view/replica";
import type { ViewStore } from "../view/store";

import { commandsFor } from "./saved";

/** A command's terminal in a folder: the one it runs in, or the one it last ended in. */
export type CommandRun = { readonly terminal: TerminalEntity; readonly running: boolean };

/** Whether this terminal runs `command` now. */
const runs = (terminal: TerminalEntity, command: string): boolean =>
	runningCommand(terminal) === command;

/**
 * Where a command runs in a folder, or last ended while its tab is still
 * there. One that runs goes first, then the agent's own, then the newest.
 */
export const runIn = (
	view: ViewState,
	workspace: WorkspaceId,
	{ command }: Pick<ProjectCommand, "command">,
	agent?: AgentId
): CommandRun | null => {
	let best: CommandRun | null = null;
	const rank = ({ terminal, running }: CommandRun) =>
		(running ? 2 : 0) + (terminal.agent === agent ? 1 : 0);
	for (const terminal of all(view, "terminal")) {
		if (view.tables.agent.get(terminal.agent)?.workspace !== workspace) continue;
		const running = runs(terminal, command);
		const ended =
			terminal.kind.type === "run" &&
			terminal.kind.command === command &&
			terminal.status.state === "exited";
		if (!running && !ended) continue;
		const found = { terminal, running };
		const ahead =
			best === null ||
			(rank(found) - rank(best) || terminal.started_at - best.terminal.started_at) > 0;
		if (ahead) best = found;
	}
	return best;
};

/** The same for the folder an agent works in. */
export const runFor = (
	view: ViewState,
	id: AgentId,
	command: Pick<ProjectCommand, "command">
): CommandRun | null => {
	const agent = view.tables.agent.get(id);
	return agent ? runIn(view, agent.workspace, command, id) : null;
};

/** What the client brings. */
export type CommandHost = {
	readonly source: Pick<
		DataSource,
		| "openTerminal"
		| "sessionRun"
		| "moveTerminal"
		| "renameTerminal"
		| "interruptTerminal"
		| "closeTerminal"
	>;
	readonly view: ViewStore;
	/** The size a terminal of this agent's opens at. */
	readonly size: (agent: AgentId) => TerminalSize;
	/** Whether a run goes on as a tab beside the conversation, rather than as a card in it. */
	readonly tabs: boolean;
	/** Hears of each ended terminal it closed, whose place the new one takes. */
	readonly closed?: (terminal: TerminalId) => void;
};

/** What Run came to: the terminal to show, or why there's none. */
export type RunCame =
	| {
			readonly terminal: TerminalId;
			/** The agent whose terminal it is, which may be another in the same folder. */
			readonly agent: AgentId;
			/** Whether it ran already, so nothing started. */
			readonly already: boolean;
			readonly error?: undefined;
	  }
	| { readonly error: string; readonly terminal?: undefined };

/** Runs, stops and starts over a project's commands. */
export type CommandRunner = {
	/** Runs a command in the agent's folder, or finds where it runs already. */
	readonly run: (agent: AgentId, command: ProjectCommand) => Promise<RunCame>;
	/**
	 * Asks it to stop, as Ctrl-C does. True once it did, and false when it
	 * still runs after a while.
	 */
	readonly stop: (agent: AgentId, command: ProjectCommand) => Promise<boolean>;
	/** Ends one that ignored that. */
	readonly kill: (agent: AgentId, command: ProjectCommand) => Promise<boolean>;
	/** Stops it, by force when it won't, and runs it again. */
	readonly again: (agent: AgentId, command: ProjectCommand) => Promise<RunCame>;
};

/** How long a command gets to end after Ctrl-C, as a server that shuts down cleanly may need. */
export const STOP_WAIT = 8_000;

/** How long a terminal gets to show up here, or to go, once its device agreed. */
const SHOW_WAIT = 5_000;

/** Waits until `is` holds of the view. False when it doesn't in time. */
const until = (view: ViewStore, is: (view: ViewState) => boolean, wait: number): Promise<boolean> =>
	new Promise((resolve) => {
		if (is(view.getState().view)) return resolve(true);
		const done = (held: boolean) => {
			clearTimeout(timer);
			stop();
			resolve(held);
		};
		const stop = view.subscribe(({ view: now }) => {
			if (is(now)) done(true);
		});
		const timer = setTimeout(() => done(false), wait);
	});

export const createCommandRunner = (host: CommandHost): CommandRunner => {
	const { source, view } = host;
	const now = () => view.getState().view;
	// The runs on their way by folder and command, so two clicks start one.
	const starting = new Map<string, Promise<RunCame>>();

	/** Makes a run a tab named after the command. One that ended first stays a card. */
	const keep = async (terminal: TerminalEntity | undefined, id: TerminalId, name: string) => {
		if (!host.tabs || terminal?.moved || (terminal && terminal.kind.type !== "run")) return;
		await attempt(() => source.moveTerminal(id));
		await attempt(() => source.renameTerminal(id, name));
	};

	const start = async (id: AgentId, { name, command }: ProjectCommand): Promise<RunCame> => {
		const runner = runnerOf(now(), id);
		if (runner.blocked !== undefined)
			return {
				error:
					commandsFor(now(), id)?.blocked ??
					t("This agent isn't here. It may still be starting."),
			};
		const agent = runner.agent.id;
		const found = runIn(now(), runner.workspace.id, { command }, agent);
		if (found?.running) {
			await keep(found.terminal, found.terminal.id, name);
			return { terminal: found.terminal.id, agent: found.terminal.agent, already: true };
		}
		const started = await startApart(source, now(), agent, command, host.size(agent));
		if (started.terminal === undefined) return started;
		const { terminal } = started;
		// Until it shows here, a second Run wouldn't see it.
		await until(view, ({ tables }) => tables.terminal.has(terminal), SHOW_WAIT);
		await keep(undefined, terminal, name);
		if (found?.terminal.agent === agent) {
			await attempt(() => source.closeTerminal(found.terminal.id, true));
			host.closed?.(found.terminal.id);
		}
		return { terminal, agent, already: false };
	};

	const run: CommandRunner["run"] = (id, command) => {
		const key = `${now().tables.agent.get(id)?.workspace ?? id}\n${command.command}`;
		const under = starting.get(key);
		if (under)
			return under.then((came) =>
				came.terminal === undefined ? came : { ...came, already: true }
			);
		const going = start(id, command).finally(() => starting.delete(key));
		starting.set(key, going);
		return going;
	};

	/** Ends a running command with `ask`, and waits for it. */
	const end = async (
		id: AgentId,
		command: ProjectCommand,
		wait: number,
		ask: (terminal: TerminalEntity) => Promise<ActionResult>
	): Promise<boolean> => {
		const found = runFor(now(), id, command);
		if (!found?.running) return true;
		const { terminal } = found;
		await attempt(() => ask(terminal));
		return until(
			view,
			({ tables }) => {
				const held = tables.terminal.get(terminal.id);
				return !held || !runs(held, command.command);
			},
			wait
		);
	};

	const stop: CommandRunner["stop"] = (id, command) =>
		end(id, command, STOP_WAIT, ({ id: terminal }) => source.interruptTerminal(terminal));

	const kill: CommandRunner["kill"] = (id, command) =>
		end(id, command, SHOW_WAIT, ({ id: terminal, kind }) =>
			// A shell of yours stays, and only what runs in it ends.
			kind.type === "run"
				? source.closeTerminal(terminal, true)
				: source.interruptTerminal(terminal, true)
		);

	const again: CommandRunner["again"] = async (id, command) => {
		if (!(await stop(id, command)) && !(await kill(id, command)))
			return { error: t("{{name}} didn't stop.", { name: command.name }) };
		return run(id, command);
	};

	return { run, stop, kill, again };
};
