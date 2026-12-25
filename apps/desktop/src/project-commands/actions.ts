// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the header's Run menu, the command palette and a command's key do
// with the commands a project keeps: run one, or show where it runs, stop
// it, end it by force and run it again. Its terminal shows in the panel
// under the agent, and the composer keeps the keys.

import { createStore, type StoreApi } from "zustand/vanilla";

import { openAgent } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { chordFrom, type KeyPress, pressMatches } from "@/keys/chord";
import { openSettings } from "@/settings/store";
import { noticesOf } from "@/sidebar/notices";
import { showInDrawer, tabSize } from "@/terminal/actions";
import { registryOf } from "@/terminal/live";
import type { AgentId, ProjectCommand, TerminalId } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import {
	type CommandRunner,
	createCommandRunner,
	type RunCame,
	runFor,
} from "@maxhq/shared/project-commands/runs";
import { commandsFor } from "@maxhq/shared/project-commands/saved";
import { inDrawer, terminalById } from "@maxhq/shared/terminal/select";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";

/** One window's runner, and the terminals whose command ignored Stop. */
type Held = {
	readonly runner: CommandRunner;
	readonly ignored: StoreApi<{ readonly terminals: ReadonlySet<TerminalId> }>;
};

const windows = new WeakMap<Services, Held>();

const heldIn = (services: Services): Held => {
	let held = windows.get(services);
	if (!held) {
		held = {
			runner: createCommandRunner({
				source: services.source,
				view: services.view,
				size: (agent) => tabSize(services, agent),
				tabs: true,
				closed: (terminal) => registryOf(services)?.forget(terminal),
			}),
			ignored: createStore(() => ({ terminals: new Set() })),
		};
		windows.set(services, held);
	}
	return held;
};

/** The terminals whose command ignored Stop, which Force stop is for. */
export const ignoredStops = (services: Services): Held["ignored"] => heldIn(services).ignored;

const say = (services: Services) => (text: string) => showFailure(noticesOf(services), text);

/** Shows a run's tab. One that ended before it was a tab has its card in the conversation. */
const show = (services: Services, came: RunCame, fail: (text: string) => void): void => {
	if (came.terminal === undefined) return fail(came.error);
	const terminal = terminalById(services.view.getState().view, came.terminal);
	// It may run for another agent in the same folder.
	if (services.ui.getState().selectedAgent !== came.agent) openAgent(services, came.agent);
	if (terminal && inDrawer(terminal)) showInDrawer(services, came.agent, came.terminal, false);
};

/** Runs a command in the agent's folder, or shows where it runs already. */
export const runCommand = async (
	services: Services,
	agent: AgentId,
	command: ProjectCommand,
	fail = say(services)
): Promise<void> => show(services, await heldIn(services).runner.run(agent, command), fail);

/** Stops it and runs it again. */
export const runAgain = async (
	services: Services,
	agent: AgentId,
	command: ProjectCommand,
	fail = say(services)
): Promise<void> => show(services, await heldIn(services).runner.again(agent, command), fail);

/** Stops it as Ctrl-C does. One that ignores that gets Force stop in the Run menu. */
export const stopCommand = async (
	services: Services,
	agent: AgentId,
	command: ProjectCommand,
	fail = say(services)
): Promise<void> => {
	const { runner, ignored } = heldIn(services);
	if (await runner.stop(agent, command)) return;
	const run = runFor(services.view.getState().view, agent, command);
	if (!run?.running) return;
	ignored.setState(({ terminals }) => ({ terminals: new Set(terminals).add(run.terminal.id) }));
	fail(
		t("{{name}} is still running. The Run menu can force it to stop.", { name: command.name })
	);
};

/** Ends one that ignored Stop. */
export const killCommand = async (
	services: Services,
	agent: AgentId,
	command: ProjectCommand,
	fail = say(services)
): Promise<void> => {
	if (!(await heldIn(services).runner.kill(agent, command)))
		fail(t("{{name}} didn't stop.", { name: command.name }));
};

/** Opens the project's settings, where its commands are kept. */
export const editCommands = (services: Services, project: string): void =>
	openSettings(services, { kind: "project", project });

/**
 * What a key press runs: the command of the agent you're looking at that has
 * the key, or null. It comes after every key of the app's own.
 */
export const commandForKey = (services: Services, press: KeyPress): (() => void) | null => {
	const agent = services.ui.getState().selectedAgent;
	const kept = agent && commandsFor(services.view.getState().view, agent);
	if (!kept) return null;
	const command = kept.commands.find(({ key }) => {
		const chord = chordFrom(key);
		return chord !== null && pressMatches(press, chord);
	});
	return command ? () => void runCommand(services, agent, command) : null;
};
