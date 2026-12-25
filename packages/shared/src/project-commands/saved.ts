// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The commands you saved for a project, such as Dev, Test and Build. Each
// device keeps its own list, and an agent's buttons are the ones of the
// device it runs on, so what a device says never runs on another.

import {
	type AgentId,
	type DeviceId,
	PROJECT_COMMANDS_SINCE,
	type ProjectCommand,
	type ProjectId,
} from "../bindings";
import { t } from "../i18n";
import { keptSettingsOn } from "../settings/project";
import { type Runner, runnerOf } from "../terminal/runner";
import type { ViewState } from "../view/replica";
import { deviceName, linkForDevice } from "../view/select";

const NONE: readonly ProjectCommand[] = [];

/** Whether a device's `maxd` keeps commands for a project. */
export const keepsCommands = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= PROJECT_COMMANDS_SINCE;

/** The commands a device keeps for a project, in your order. */
export const commandsOn = (
	view: ViewState,
	project: ProjectId,
	device: DeviceId
): readonly ProjectCommand[] => keptSettingsOn(view, project, device)?.commands ?? NONE;

/** An agent's commands: its project's on its device, and why none runs now, if so. */
export type AgentCommands = {
	/**
	 * Whether it's an agent that runs any at all, so a view offers them: not
	 * one in a terminal of yours or in a container.
	 */
	readonly takes: boolean;
	readonly project: ProjectId;
	readonly projectName: string;
	readonly device: DeviceId;
	readonly commands: readonly ProjectCommand[];
	/** Whether the device can keep any. */
	readonly keeps: boolean;
	readonly blocked: string | null;
};

const blockedText = (view: ViewState, runner: Runner): string | null => {
	switch (runner.blocked) {
		case undefined:
			return null;
		case "gone":
			return t("This agent isn't here. It may still be starting.");
		case "terminal":
			return t("This agent is in a terminal, so run its commands there.");
		case "container":
			return t("MaxHQ runs no commands in containers yet.");
		case "away":
			return t("{{error_device}} isn't connected.", {
				error_device: deviceName(view, runner.workspace.device),
			});
		case "old":
			return t("Terminals need a newer maxd on {{device}}.", {
				device: deviceName(view, runner.workspace.device),
			});
	}
};

/** The commands for an agent, or null until its folder's project is known. */
export const commandsFor = (view: ViewState, agent: AgentId): AgentCommands | null => {
	const workspace = view.tables.workspace.get(view.tables.agent.get(agent)?.workspace ?? "");
	const project = view.tables.project.get(workspace?.project ?? "");
	if (!workspace || !project) return null;
	const { device } = workspace;
	const runner = runnerOf(view, agent);
	return {
		takes: runner.blocked !== "terminal" && runner.blocked !== "container",
		project: project.id,
		projectName: project.name,
		device,
		commands: commandsOn(view, project.id, device),
		keeps: keepsCommands(view, device),
		blocked: blockedText(view, runner),
	};
};
