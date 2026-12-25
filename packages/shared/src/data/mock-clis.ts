// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent CLIs of the sample data, and what checking, updating and rolling
// one back does to them. The Mac and devbox hold the states you'd meet on a
// normal day. A scenario adds three more devices for the rest: a CLI about
// to update by itself, one that's off, a `maxd` from before the update
// modes, and a device that's away.

import {
	CLI_UPDATES_SINCE,
	type CliUpdateNotice,
	type CliUpdates,
	type DeviceId,
	type Entity,
	PROTOCOL_VERSION,
	type Timestamp,
	type Tool,
} from "../bindings";
import type { DeviceSettings, ToolInfo, ToolPlace, ToolTarget } from "../fleet/wire";
import { filledCliUpdates, sameCliUpdates } from "../settings/cli-updates";
import { DEVBOX, MAC, MHQ_WORKSPACE } from "./mock-view";

const MIN = 60_000;
const HOST: ToolPlace = { type: "host" };
const MADE: ToolPlace = { type: "workspace", workspace: MHQ_WORKSPACE };

/** The newest version of each CLI in the sample data. */
const LATEST: Readonly<Record<Tool, string | null>> = {
	claude: "2.1.358",
	codex: "0.180.0",
	cursor: null,
};

/** A CLI you installed yourself, up to date unless `over` says otherwise. */
const cli = (tool: Tool, place: ToolPlace, now: Timestamp, over: Partial<ToolInfo>): ToolInfo => ({
	kind: { type: "agent", tool },
	place,
	path: `/usr/local/bin/${tool === "cursor" ? "agent" : tool}`,
	version: LATEST[tool],
	latest: LATEST[tool],
	owner: "user",
	method: "native",
	update: tool === "cursor" ? { type: "never" } : { type: "allowed" },
	state: { type: "idle" },
	...(tool === "cursor" ? {} : { checked_at: now - 24 * MIN }),
	...over,
});

/** The same in a workspace MaxHQ made. */
const madeCli = (tool: Tool, now: Timestamp, over: Partial<ToolInfo>): ToolInfo =>
	cli(tool, MADE, now, {
		path: `/home/agent/.local/bin/${tool}`,
		owner: "max_hq",
		update: { type: "auto" },
		...over,
	});

/** The agent CLIs on each sample device. */
export const mockClis = (now: Timestamp): Readonly<Record<DeviceId, readonly ToolInfo[]>> => ({
	[MAC]: [
		cli("claude", HOST, now, {
			path: "/Users/dev/.local/bin/claude",
			previous: "2.1.352",
			others: [
				{ path: "/opt/homebrew/bin/claude", version: "2.1.340" },
				{ path: "/usr/local/bin/claude", version: null },
			],
		}),
		cli("codex", HOST, now, {
			path: "/opt/homebrew/bin/codex",
			version: "0.179.0",
			method: "brew",
			update: { type: "manual", command: "brew upgrade codex" },
		}),
		cli("cursor", HOST, now, {
			path: "/Users/dev/.local/bin/agent",
			version: "2026.10.22-27dcf5f",
		}),
	],
	[DEVBOX]: [
		cli("claude", HOST, now, {
			path: "/home/dev/.local/bin/claude",
			version: "2.1.352",
			update: { type: "needs_tick" },
		}),
		// You rolled it back, so it stays there until the next version.
		cli("codex", HOST, now, {
			path: "/home/dev/.local/bin/codex",
			version: "0.179.0",
			method: "npm",
		}),
		madeCli("claude", now, {
			version: "2.1.352",
			state: { type: "failed", reason: "The update took longer than 5 minutes" },
		}),
		madeCli("codex", now, {
			version: "0.178.0",
			method: "npm",
			state: {
				type: "running",
				message: "Checking the download",
				phase: "verifying",
			},
		}),
	],
});

/** How each sample device keeps its CLIs current. */
export const MOCK_CLI_UPDATES: Readonly<Record<DeviceId, CliUpdates>> = {
	[MAC]: filledCliUpdates(undefined),
	[DEVBOX]: filledCliUpdates({
		claude: "ask",
		skipped: [{ tool: "codex", version: "0.180.0" }],
	}),
};

/** The CLIs a client from before the modes sees ticked, as `maxd` lists them. */
export const tickedFor = (updates: CliUpdates): Tool[] =>
	(["claude", "codex"] as const).filter((tool) => filledCliUpdates(updates)[tool] !== "off");

/**
 * The settings as `maxd` keeps them once saved: modes that changed decide
 * the ticks, and ticks an older view changed decide the modes.
 */
export const savedCliUpdates = (
	before: DeviceSettings | undefined,
	saved: DeviceSettings
): Pick<DeviceSettings, "cli_updates" | "tool_updates"> => {
	const updates = filledCliUpdates(saved.cli_updates);
	const ticks = saved.tool_updates ?? [];
	const kept = before?.tool_updates ?? [];
	const ticked = ticks.length !== kept.length || !ticks.every((tool) => kept.includes(tool));
	if (ticked && sameCliUpdates(updates, before?.cli_updates ?? {})) {
		for (const tool of ["claude", "codex"] as const) {
			if (!ticks.includes(tool)) updates[tool] = "off";
			else if (updates[tool] === "off") updates[tool] = "ask";
		}
	}
	return { cli_updates: updates, tool_updates: tickedFor(updates) };
};

/** The settings after a roll back of `tool`, which keeps `version` out. */
export const withSkipped = (updates: CliUpdates | undefined, tool: Tool, version: string) => {
	const filled = filledCliUpdates(updates);
	return {
		...filled,
		skipped: [...filled.skipped.filter((skip) => skip.tool !== tool), { tool, version }],
	};
};

/** Whether a tool is the CLI in the place `target` names. */
export const isTarget = (tool: ToolInfo, target: ToolTarget): boolean =>
	tool.kind.type === "agent" &&
	tool.kind.tool === target.tool &&
	tool.place.type === target.place.type &&
	(tool.place.type === "host" ||
		(target.place.type === "workspace" && tool.place.workspace === target.place.workspace));

/** An update's notice in the sample log, and its words in English. */
export type MockCliNotice = {
	readonly title: string;
	readonly summary: string;
	readonly cli_update: CliUpdateNotice;
	readonly device: DeviceId;
};

/** One that brought new models and one that failed. */
export const MOCK_CLI_NOTICES: readonly [MockCliNotice, MockCliNotice] = [
	{
		device: MAC,
		title: "Claude on Mac",
		summary: "Updated to 2.1.358, with Opus 5.6 and Sonnet 5.6.",
		cli_update: {
			tool: "claude",
			version: "2.1.358",
			new_models: ["Opus 5.6", "Sonnet 5.6"],
		},
	},
	{
		device: DEVBOX,
		title: "Codex on devbox",
		summary: "Couldn't update to 0.180.0: the download didn't match its checksum.",
		cli_update: {
			tool: "codex",
			version: "0.180.0",
			failed: "the download didn't match its checksum",
		},
	},
];

/** The scenario that adds {@link mockCliStates}. */
export const CLI_SCENARIO = { id: "clis", label: "More devices, with CLIs in every state" };

/** The devices {@link CLI_SCENARIO} adds. */
export const BUILD_BOX = "dev-build-box";
export const OLD_BOX = "dev-old-box";
export const AWAY_BOX = "dev-away-box";

/** Three more devices, for the states the Mac's and devbox's CLIs aren't in. */
export const mockCliStates = (now: Timestamp): Entity[] => {
	const device = (
		id: DeviceId,
		name: string,
		protocol: number,
		connected: boolean,
		updates: Pick<DeviceSettings, "cli_updates" | "tool_updates">,
		tools: ToolInfo[]
	): Entity[] => [
		{
			entity: "device",
			id,
			name,
			os: "linux",
			boot_id: `boot-${name}`,
			maxd_version: "1.0.0",
			winding_down_until: null,
			workspace_host: null,
		},
		{
			entity: "device_link",
			id: `link-${name}`,
			name,
			device: id,
			route: { type: "ssh", host: `dev@${name}` },
			state: connected
				? { state: "connected", since: now - 60 * MIN }
				: {
						state: "unreachable",
						reason: `${name} didn't answer`,
						last_seen: now - 90 * MIN,
					},
			network: null,
			peer: null,
			via: [],
			capabilities: { transfers: true, tunnels: true, workspaces: false, tools: true },
			waiting: [],
			protocol,
		},
		{
			entity: "device_settings",
			device: id,
			default_permission: "ask",
			workspace_network: null,
			workspace_pool: null,
			...updates,
		},
		{ entity: "device_tools", device: id, tools },
	];
	const off = filledCliUpdates({ codex: "off" });
	return [
		...device(
			BUILD_BOX,
			"build-box",
			PROTOCOL_VERSION,
			true,
			{ cli_updates: off, tool_updates: tickedFor(off) },
			[
				cli("claude", HOST, now, { version: "2.1.352" }),
				cli("codex", HOST, now, { version: "0.179.0", update: { type: "needs_tick" } }),
			]
		),
		...device(OLD_BOX, "old-box", CLI_UPDATES_SINCE - 1, true, { tool_updates: ["claude"] }, [
			cli("claude", HOST, now, { version: "2.1.352", checked_at: null }),
			cli("codex", HOST, now, {
				version: "0.179.0",
				update: { type: "needs_tick" },
				checked_at: null,
			}),
		]),
		...device(
			AWAY_BOX,
			"away-box",
			PROTOCOL_VERSION,
			false,
			{ tool_updates: ["claude", "codex"] },
			[
				cli("claude", HOST, now, { version: null }),
				cli("codex", HOST, now, { latest: null, checked_at: null }),
			]
		),
	];
};
