// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent CLIs across every device and the workspaces MaxHQ made there:
// the version each has and the newest one, how it updates, what you can do
// about it now, and the changes a pick sends. Also the two lines that say
// so elsewhere: in the model picker, when a newer CLI may bring the model
// you miss, and at an agent whose own CLI is older than the device's.

import { type RestartCli, restartCli } from "../agent-limits/actions";
import type { Account, Agent, CliUpdateMode, DeviceId, Timestamp, WorkspaceId } from "../bindings";
import { t } from "../i18n";
import { accountDevices } from "../settings/accounts";
import {
	type FilledCliUpdates,
	filledCliUpdates,
	hasMode,
	type ModedCli,
	skipsVersion,
	updatesClis,
} from "../settings/cli-updates";
import { type DeviceFields, deviceSettingsOf } from "../settings/device-settings";
import { minutesText } from "../settings/minutes";
import { isLocalAccount } from "../status/agent-kind";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

import {
	type AgentToolInfo,
	agentTools,
	hasNewer,
	mayUpdate,
	offersUpdate,
	targetOf,
	TOOL_NAME,
	toolLabel,
	updatableTools,
} from "./update-view";
import type { Tool, ToolTarget } from "./wire";

/** What a CLI's row says about it, and how the row shows that. */
export type CliStatus = {
	/**
	 * `current` is on the newest version, `behind` has a newer one out,
	 * `busy` installs one, `failed` couldn't, and `quiet` has nothing to say
	 * but what it can't know or won't do.
	 */
	readonly tone: "current" | "behind" | "busy" | "failed" | "quiet";
	readonly text: string;
};

/** One CLI in one place. */
export type CliRow = {
	/** Tells the rows of one device apart, for a key. */
	readonly key: string;
	readonly device: DeviceId;
	/** Which CLI and where, for `updateTools` and `rollBackTool`. */
	readonly target: ToolTarget;
	/** Such as "Claude", or "Codex in mhq-one" in a workspace. */
	readonly label: string;
	/** The version installed, or null when it didn't say. */
	readonly version: string | null;
	/** The newest version, when it's known. */
	readonly latest: string | null;
	/** Whether `latest` is newer than `version`. */
	readonly newer: boolean;
	/** Whether you rolled back from `latest`, so it installs only when you press Update. */
	readonly skipped: boolean;
	/** How it updates, or null for one MaxHQ can't update. */
	readonly mode: CliUpdateMode | null;
	/**
	 * Whether the row carries the mode's picker. A mode covers a CLI on the
	 * device and in all its workspaces, so only the first of its rows does.
	 */
	readonly picksMode: boolean;
	readonly status: CliStatus;
	/** What to run to update it yourself, for one MaxHQ can't. */
	readonly command: string | null;
	/** The other copies on the device, which agents don't run. */
	readonly others: NonNullable<AgentToolInfo["others"]>;
	/** The version Roll back puts back, or null. */
	readonly previous: string | null;
	/** Whether Update applies now. */
	readonly canUpdate: boolean;
	/** Whether Roll back applies now. */
	readonly canRollBack: boolean;
};

/** A device's CLIs. */
export type CliDevice = {
	readonly device: DeviceId;
	readonly name: string;
	/** Whether it answers, so changes reach it. */
	readonly live: boolean;
	/** Its CLIs, those on the device itself first, as `maxd` lists them. */
	readonly rows: readonly CliRow[];
	/** Whether Check now applies: it answers and its `maxd` can. */
	readonly canCheck: boolean;
	/** When its `maxd` last looked up the newest versions, or null. */
	readonly checkedAt: Timestamp | null;
	/** What Update all updates here: not the versions you rolled back from. */
	readonly updatable: readonly ToolTarget[];
	/**
	 * Its settings, or null while its `maxd` is from before the modes, which
	 * keeps only Ask and Off.
	 */
	readonly updates: FilledCliUpdates | null;
};

/** Whether the device answers now. */
const answers = (view: ViewState, device: DeviceId): boolean =>
	linkForDevice(view, device)?.state.state === "connected";

/**
 * How a CLI updates. A `maxd` from before the modes updates the ones you
 * ticked and the ones in its workspaces, each when you press Update.
 */
export const modeOf = (
	view: ViewState,
	device: DeviceId,
	tool: AgentToolInfo
): CliUpdateMode | null => {
	const cli = tool.kind.tool;
	if (!offersUpdate(tool) || !hasMode(cli)) return null;
	const settings = view.tables.device_settings.get(device);
	if (updatesClis(view, device)) return filledCliUpdates(settings?.cli_updates)[cli];
	return mayUpdate(tool, settings) ? "ask" : "off";
};

const statusOf = (tool: AgentToolInfo, mode: CliUpdateMode | null, skipped: boolean): CliStatus => {
	const { state, version, latest } = tool;
	if (state.type === "running") return { tone: "busy", text: state.message };
	if (state.type === "failed") return { tone: "failed", text: state.reason };
	if (tool.update.type === "never") return { tone: "quiet", text: t("Updates itself") };
	if (version === null) return { tone: "quiet", text: t("Its version is unknown") };
	if (latest === null)
		return {
			tone: "quiet",
			text:
				tool.checked_at == null
					? t("Not checked yet")
					: t("Couldn't look up the newest version"),
		};
	if (!hasNewer(tool)) return { tone: "current", text: t("Up to date") };
	if (skipped)
		return {
			tone: "quiet",
			text: t("Skips {{version}}, which you rolled back from", { version: latest }),
		};
	return {
		tone: "behind",
		text:
			mode === "automatic"
				? t("{{version}} is out and installs by itself", { version: latest })
				: t("{{version}} is out", { version: latest }),
	};
};

/** The CLIs on one device. */
const rowsOf = (view: ViewState, device: DeviceId): CliRow[] => {
	const live = answers(view, device);
	const modes = updatesClis(view, device);
	const settings = view.tables.device_settings.get(device);
	const picked = new Set<Tool>();
	return agentTools(view.tables.device_tools.get(device)?.tools ?? []).map((tool) => {
		const target = targetOf(tool);
		const { place } = target;
		const mode = modeOf(view, device, tool);
		// An older maxd's ticks cover only the device's own CLIs.
		const picksMode =
			mode !== null && !picked.has(target.tool) && (modes || place.type === "host");
		if (picksMode) picked.add(target.tool);
		const idle = tool.state.type !== "running";
		const newer = hasNewer(tool);
		const skipped = skipsVersion(settings?.cli_updates, target.tool, tool.latest);
		const previous = tool.previous ?? null;
		return {
			key: `${target.tool}-${place.type === "host" ? "host" : place.workspace}`,
			device,
			target,
			label: toolLabel(view, tool),
			version: tool.version,
			latest: tool.latest,
			newer,
			skipped,
			mode,
			picksMode,
			status: statusOf(tool, mode, skipped),
			command: tool.update.type === "manual" ? tool.update.command : null,
			others: tool.others ?? [],
			previous,
			canUpdate: live && idle && newer && mayUpdate(tool, settings),
			canRollBack: live && idle && modes && previous !== null && previous !== tool.version,
		};
	});
};

/** Every linked device's CLIs, this computer first and then by name. */
export const cliDevices = (view: ViewState): CliDevice[] =>
	accountDevices(view).map(({ device, name }) => {
		const live = answers(view, device);
		const modes = updatesClis(view, device);
		const tools = agentTools(view.tables.device_tools.get(device)?.tools ?? []);
		const checks = tools.flatMap((tool) => tool.checked_at ?? []);
		return {
			device,
			name,
			live,
			rows: rowsOf(view, device),
			canCheck: live && modes,
			checkedAt: checks.length > 0 ? Math.max(...checks) : null,
			updatable: live ? updatableTools(view, device).map(targetOf) : [],
			updates: modes
				? filledCliUpdates(view.tables.device_settings.get(device)?.cli_updates)
				: null,
		};
	});

/**
 * A device's settings with `mode` for one CLI, to save. For a `maxd` from
 * before the modes it ticks the CLI, or unticks it for Off.
 */
export const withCliMode = (
	view: ViewState,
	device: DeviceId,
	tool: ModedCli,
	mode: CliUpdateMode
): DeviceFields => {
	const fields = deviceSettingsOf(view, device);
	if (updatesClis(view, device))
		return { ...fields, cli_updates: { ...fields.cli_updates, [tool]: mode } };
	const others = fields.tool_updates.filter((ticked) => ticked !== tool);
	return { ...fields, tool_updates: mode === "off" ? others : [...others, tool] };
};

/**
 * A device's settings with the idle minutes after which an agent on an old
 * CLI moves to the new one, to save, with 0 for never.
 */
export const withRestartIdle = (
	view: ViewState,
	device: DeviceId,
	minutes: number
): DeviceFields => {
	const fields = deviceSettingsOf(view, device);
	return { ...fields, cli_updates: { ...fields.cli_updates, restart_idle_minutes: minutes } };
};

/** The model picker's line about a newer CLI, and the row to update it from. */
export type NewerCli = { readonly text: string; readonly row: CliRow };

/**
 * What the model picker says under an account's models when a newer version
 * of its CLI is out, since the CLI lists the models. `workspace` is where
 * the agent runs, whose own CLI counts when MaxHQ made it, else the
 * device's. Null while it's current or stays off a version you rolled back
 * from, and for a local model's account, whose server lists its models.
 */
export const newerCli = (
	view: ViewState,
	account: Pick<Account, "device" | "vendor" | "login">,
	workspace: WorkspaceId | null
): NewerCli | null => {
	if (isLocalAccount(account)) return null;
	const rows = rowsOf(view, account.device).filter((row) => row.target.tool === account.vendor);
	const row =
		rows.find(
			({ target: { place } }) => place.type === "workspace" && place.workspace === workspace
		) ?? rows.find((other) => other.target.place.type === "host");
	if (!row?.newer || row.skipped) return null;
	return {
		row,
		text: t("{{cli}} {{version}} is out and may bring new models.", {
			cli: TOOL_NAME[row.target.tool],
			version: row.latest,
		}),
	};
};

/** The note at an agent whose CLI is older than the installed one. */
export type OldCliNote = {
	readonly text: string;
	/** Restart CLI, which moves it now, or once its turn ends. */
	readonly restart: RestartCli;
};

/**
 * What an agent says while its own CLI is older than the one installed
 * where it runs, and when it moves to that one. Null when it's current or
 * its `maxd` doesn't say.
 */
export const oldCliNote = (view: ViewState, agent: Agent): OldCliNote | null => {
	const newer = agent.cli?.newer;
	if (!agent.cli || !newer) return null;
	const device = view.tables.workspace.get(agent.workspace)?.device;
	const minutes = filledCliUpdates(
		device ? view.tables.device_settings.get(device)?.cli_updates : undefined
	).restart_idle_minutes;
	const { version } = agent.cli;
	return {
		text:
			minutes === 0
				? t("Its CLI runs {{version}}. Restart it to move to {{newer}}.", {
						version,
						newer,
					})
				: t("Its CLI runs {{version}}. It moves to {{newer}} once idle for {{time}}.", {
						version,
						newer,
						time: minutesText(minutes),
					}),
		restart: restartCli(view, agent),
	};
};
