// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The commands a project keeps, in an agent's More sheet: a page that runs
// one in the agent's folder, and stops or starts over one that runs there.
// Its card in the conversation shows what it prints. A device takes a
// command only from a phone it lets do everything, as one typed after `!`,
// so without the switch the page grays out all but Stop. The desktop's
// settings are where the list is kept.

import type { Agent, AgentId, ProjectCommand } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import {
	type CommandRunner,
	createCommandRunner,
	runFor,
} from "@maxhq/shared/project-commands/runs";
import { commandsFor } from "@maxhq/shared/project-commands/saved";
import { endedText } from "@maxhq/shared/terminal/ended";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

import type { Services } from "../../services";
import { type Choice, confirm, type SheetPage } from "../../ui/choose";
import { notifyError } from "../../ui/notice";
import { NEEDS_SWITCH, switchLine } from "../phone/switch-line";

/** What the page's choices do. */
export type CommandActs = {
	readonly run: (command: ProjectCommand) => void;
	readonly stop: (command: ProjectCommand) => void;
	readonly again: (command: ProjectCommand) => void;
};

/** Whether the agent's project keeps any on its device that the agent can run. */
export const hasCommands = (view: ViewState, agent: AgentId): boolean => {
	const kept = commandsFor(view, agent);
	return kept !== null && kept.takes && kept.commands.length > 0;
};

/** The names of the ones that run in the agent's folder now. */
export const runningNames = (view: ViewState, agent: AgentId): string =>
	(commandsFor(view, agent)?.commands ?? [])
		.filter((command) => runFor(view, agent, command)?.running)
		.map(({ name }) => name)
		.join(", ");

/** The page: the ones to run, then each that runs with Stop and Run again. */
export const commandsPage = (
	view: ViewState,
	agent: Agent,
	lets: boolean,
	acts: CommandActs
): SheetPage => {
	const kept = commandsFor(view, agent.id);
	const lines = (kept?.commands ?? []).map((command) => ({
		command,
		run: runFor(view, agent.id, command),
	}));
	const off = !lets || kept?.blocked != null;
	const gate = {
		disabled: off,
		...(lets ? {} : { note: t(NEEDS_SWITCH) }),
	};
	const footer = kept?.blocked ?? (lets ? null : switchLine());
	const idle = lines.flatMap(({ command, run }): Choice[] => {
		if (run?.running) return [];
		const status = run?.terminal.status;
		return [
			{
				label: command.name,
				icon: "run",
				detail: command.command,
				...(status?.state === "exited" ? { value: endedText(status, null) } : {}),
				...gate,
				pick: () => acts.run(command),
			},
		];
	});
	return {
		title: t("Commands"),
		...(kept ? { subtitle: `${kept.projectName} · ${deviceName(view, kept.device)}` } : {}),
		sections: [
			...(idle.length > 0 ? [{ choices: idle }] : []),
			...lines.flatMap(({ command, run }) =>
				run?.running
					? [
							{
								title: t("{{name}} is running", { name: command.name }),
								choices: [
									// Any phone may send Ctrl-C.
									{
										label: t("Stop"),
										icon: "stop" as const,
										pick: () => acts.stop(command),
									},
									{
										label: t("Run again"),
										icon: "run" as const,
										detail: command.command,
										...gate,
										pick: () => acts.again(command),
									},
								],
							},
						]
					: []
			),
		],
		...(footer === null ? {} : { footer }),
	};
};

const runners = new WeakMap<Services, CommandRunner>();

// The phone shows no live terminal, so a run stays a card, at a size its
// output reads well at.
const runnerOf = (services: Services): CommandRunner => {
	let runner = runners.get(services);
	if (!runner) {
		const { source, view } = services;
		runner = createCommandRunner({
			source,
			view,
			size: () => ({ cols: 80, rows: 24 }),
			tabs: false,
		});
		runners.set(services, runner);
	}
	return runner;
};

/**
 * Runs, stops and starts over the agent's commands, and says why when one
 * didn't. Only a phone the device `lets` may force one to stop.
 */
export const commandActs = (services: Services, agent: AgentId, lets: boolean): CommandActs => {
	const { run, stop, kill, again } = runnerOf(services);
	const say = ({ error }: { readonly error?: string }) => {
		if (error !== undefined) notifyError(error);
	};
	return {
		run: (command) => void run(agent, command).then(say),
		again: (command) => void again(agent, command).then(say),
		stop: (command) =>
			void stop(agent, command).then((stopped) => {
				if (stopped) return;
				const { name } = command;
				if (!lets) return notifyError(t("{{name}} didn't stop.", { name }));
				confirm(
					{
						title: t("{{name}} is still running", { name }),
						detail: t(
							"It ignored Stop. Forcing it ends it without a chance to clean up."
						),
					},
					t("Force stop"),
					() =>
						void kill(agent, command).then((ended) => {
							if (!ended) notifyError(t("{{name}} didn't stop.", { name }));
						})
				);
			}),
	};
};
