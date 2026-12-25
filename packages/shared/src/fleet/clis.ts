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
	tickedFor,
	updatesClis,
} from "../settings/cli-updates";
import type { DeviceFields } from "../settings/device-settings";
import { minutesText } from "../settings/minutes";
import { isLocalAccount } from "../status/agent-kind";
import { formatAgo, sentence } from "../status/format";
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
	/** Where the copy agents run is, when it was found. */
	readonly path: string | null;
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

/** The settings that say how a device's CLIs update. */
export type CliSettings = Pick<DeviceFields, "cli_updates" | "tool_updates">;

/** Whether the device answers now. */
const answers = (view: ViewState, device: DeviceId): boolean =>
	linkForDevice(view, device)?.state.state === "connected";

/**
 * How a CLI updates. A `maxd` from before the modes updates the ones you
 * ticked and the ones in its workspaces, each when you press Update.
 */
const modeOf = (
	tool: AgentToolInfo,
	settings: Partial<CliSettings> | undefined,
	modes: boolean
): CliUpdateMode | null => {
	const cli = tool.kind.tool;
	if (!offersUpdate(tool) || !hasMode(cli)) return null;
	if (modes) return filledCliUpdates(settings?.cli_updates)[cli];
	return mayUpdate(tool, settings) ? "ask" : "off";
};

const statusOf = (tool: AgentToolInfo, mode: CliUpdateMode | null, skipped: boolean): CliStatus => {
	const { state, version, latest } = tool;
	if (state.type === "running") return { tone: "busy", text: state.message };
	if (state.type === "failed") {
		const reason = sentence(state.reason);
		return {
			tone: "failed",
			text: hasNewer(tool)
				? t("{{reason}}. {{version}} is out.", { reason, version: latest })
				: `${reason}.`,
		};
	}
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

/** The CLIs on one device, as `settings` has them update. */
const rowsOf = (
	view: ViewState,
	device: DeviceId,
	settings: Partial<CliSettings> | undefined = view.tables.device_settings.get(device)
): CliRow[] => {
	const live = answers(view, device);
	const modes = updatesClis(view, device);
	const picked = new Set<Tool>();
	return agentTools(view.tables.device_tools.get(device)?.tools ?? []).map((tool) => {
		const target = targetOf(tool);
		const { place } = target;
		const mode = modeOf(tool, settings, modes);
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
			path: tool.path,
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

/**
 * One device's CLIs, called `name`. `shown` has the settings as its page
 * shows them, with a pick the device hasn't answered yet, so a row says
 * what you just picked.
 */
export const cliDevice = (
	view: ViewState,
	device: DeviceId,
	name: string,
	shown?: CliSettings
): CliDevice => {
	const live = answers(view, device);
	const modes = updatesClis(view, device);
	const tools = agentTools(view.tables.device_tools.get(device)?.tools ?? []);
	const checks = tools.flatMap((tool) => tool.checked_at ?? []);
	return {
		device,
		name,
		live,
		rows: rowsOf(view, device, shown),
		canCheck: live && modes,
		checkedAt: checks.length > 0 ? Math.max(...checks) : null,
		updatable: live ? updatableTools(view, device).map(targetOf) : [],
		updates: modes
			? filledCliUpdates((shown ?? view.tables.device_settings.get(device))?.cli_updates)
			: null,
	};
};

/** Every linked device's CLIs, this computer first and then by name. */
export const cliDevices = (view: ViewState): CliDevice[] =>
	accountDevices(view).map(({ device, name }) => cliDevice(view, device, name));

/**
 * Whether a CLI waits for you: its update failed, or it's behind and won't
 * get the newest version by itself. One you turned off doesn't wait. On a
 * `maxd` from before the modes, `modes` off, that's how each one started.
 */
const waitsForYou = ({ status: { tone }, mode }: CliRow, modes: boolean): boolean =>
	tone === "failed" || (tone === "behind" && mode !== "automatic" && !(modes && mode === "off"));

/**
 * How the CLIs on `devices`, or on every device, stand in a line, such as
 * "2 CLIs are behind", counted as the sidebar does. One that updates by
 * itself counts only once that failed.
 */
export const clisLine = (view: ViewState, devices = cliDevices(view)): string => {
	const rows = devices.flatMap((device) => device.rows);
	const waiting = devices.flatMap((device) =>
		device.rows.filter((row) => waitsForYou(row, device.updates !== null))
	).length;
	if (waiting > 0) return t("{{count, number}} CLIs are behind", { count: waiting });
	return rows.length === 0 ? t("No device reports its CLIs yet") : t("All up to date");
};

/**
 * What picking `mode` for a CLI changes in a device's settings, `shown` as
 * its page has them. `modes` says whether its `maxd` has modes. The ticks
 * go along then as `maxd` works them out, so what it reports back is what
 * was sent. One from before the modes gets a tick, or none for Off.
 */
export const cliModeChange = (
	shown: CliSettings,
	modes: boolean,
	tool: ModedCli,
	mode: CliUpdateMode
): Partial<CliSettings> => {
	if (modes) {
		const cli_updates = { ...shown.cli_updates, [tool]: mode };
		return { cli_updates, tool_updates: tickedFor(cli_updates) };
	}
	const others = shown.tool_updates.filter((ticked) => ticked !== tool);
	return { tool_updates: mode === "off" ? others : [...others, tool] };
};

/**
 * What picking the idle minutes after which an agent on an old CLI moves
 * to the new one changes in a device's settings, with 0 for never.
 */
export const restartIdleChange = (shown: CliSettings, minutes: number): Partial<CliSettings> => ({
	cli_updates: { ...shown.cli_updates, restart_idle_minutes: minutes },
});

/** What both apps call the parts of a device's CLIs. */
export const CLI_WORDS = {
	get title() {
		return t("Agent CLIs");
	},
	get idle() {
		return t("Restart idle agents on a new version after");
	},
	/** The same in short, for the picker beside it. */
	get idleTime() {
		return t("Idle time");
	},
	get yourself() {
		return t("Update it yourself with");
	},
	get copyCommand() {
		return t("Copy command");
	},
};

/** When a device's newest versions were last looked up, or null when they never were. */
export const checkedText = ({ checkedAt }: CliDevice, now: Timestamp): string | null =>
	checkedAt === null ? null : t("Checked {{ago}}", { ago: formatAgo(checkedAt, now) });

/** What the idle time does, for the line under its picker. */
export const restartIdleHint = (minutes: number): string =>
	minutes === 0
		? t("An agent keeps the CLI it started with until you restart it.")
		: t(
				"An agent keeps the CLI it started with. Once it has been idle this long, it moves to the new one with its conversation."
			);

/** Such as "Roll back to 2.1.352". */
export const rollBackLabel = ({ previous }: CliRow): string =>
	t("Roll back to {{version}}", { version: previous });

/** The question before a roll back on the device called `where`. */
export const rollBackQuestion = (
	{ label, version, previous }: CliRow,
	where: string
): { readonly title: string; readonly detail: string; readonly action: string } => ({
	title: t("Roll {{cli}} back to {{version}}?", { cli: label, version: previous }),
	detail: t(
		"{{device}} goes back to the version before its last update. {{version}} won't install by itself again, but the version after it will.",
		{ device: where, version }
	),
	action: t("Roll back"),
});

/** Such as "2 other copies agents don't use". */
export const othersLabel = ({ others }: CliRow): string =>
	t("{{count, number}} other copies agents don't use", { count: others.length });

/** The copy agents run, then the others, each with its version when it says. */
export const copyLines = ({ path, version, others }: CliRow): string[] => [
	...(path === null
		? []
		: [t("Agents run {{path}}", { path: version ? `${path} (${version})` : path })]),
	...others.map((copy) => (copy.version ? `${copy.path} (${copy.version})` : copy.path)),
];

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

/**
 * What Restart CLI says under it: that the agent's CLI is old and when it
 * moves by itself, else what a restart does, or that one waits already.
 */
export const restartDetail = (view: ViewState, agent: Agent): string =>
	(agent.queued_switch?.restart ? undefined : oldCliNote(view, agent)?.text) ??
	restartCli(view, agent).detail;
