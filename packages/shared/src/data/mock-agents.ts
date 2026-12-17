// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent tools calls of the sample data: permissions to run agents,
// access keys, control given with pills and the defaults a new permission
// starts with. They live in memory, and each device holds the permissions
// that name it, the way `maxd` keeps them.

import type {
	AgentAt,
	AgentControls,
	AgentId,
	ControlGrant,
	DeviceId,
	KeyId,
	Permission,
	PermissionId,
	Timestamp,
} from "../bindings";
import { sameTimed } from "../agent-access/grant";
import { DEVBOX, DEVBOX_CODEX, MAC } from "./mock-view";
import {
	AGENT_DEFAULTS,
	NO_LIMITS,
	type AccessKey,
	type ActionResult,
	type AgentDefaults,
	type DataSource,
} from "./source";

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

// Where each sample device keeps `maxd`'s link and the keys it makes.
const HOMES: Record<DeviceId, { maxd: string; keys: string }> = {
	[MAC]: {
		maxd: "/Users/dev/.local/bin/maxd",
		keys: "/Users/dev/Library/Application Support/MaxHQ/keys",
	},
	[DEVBOX]: { maxd: "/home/dev/.local/bin/maxd", keys: "/home/dev/.local/share/maxhq/keys" },
};

// A key's file name: letters, digits, dashes and underscores, anything
// else made a dash, as `maxd` names it.
const keyFile = (name: string) => `${name.trim().replace(/[^A-Za-z0-9_-]/g, "-") || "key"}.key`;

/** A key as its device lists it, with the file and command `maxd` gives. */
const accessKey = (
	id: KeyId,
	device: DeviceId,
	name: string,
	permission: PermissionId
): AccessKey => {
	const home = HOMES[device] ?? HOMES[MAC]!;
	const path = `${home.keys}/${keyFile(name)}`;
	return {
		id,
		device,
		name,
		path,
		permission,
		command: { command: home.maxd, args: ["mcp", "--key-file", path] },
	};
};

/** The access keys the sample data starts with: one on devbox and one on the Mac. */
export const SAMPLE_KEYS: readonly AccessKey[] = [
	accessKey("key-slack-bot", DEVBOX, "slack-bot", "perm-slack-bot"),
	accessKey("key-raycast", MAC, "raycast", "perm-raycast"),
];

/** The agent on the Mac that may run agents on both devices and lease the Mac's phones. */
const AGENT_PERMISSION: Permission = {
	id: "perm-release",
	holder: { kind: "agent", agent: "agent-release" },
	home: MAC,
	devices: [MAC, DEVBOX],
	vendors: ["claude", "codex"],
	accounts: null,
	places: null,
	depth: AGENT_DEFAULTS.depth,
	limits: NO_LIMITS,
	test_kinds: ["ios_simulator", "android_emulator"],
};

/** The devbox key, which may run two Codex agents at once there. */
const SLACK_PERMISSION: Permission = {
	id: "perm-slack-bot",
	holder: { kind: "key", key: "key-slack-bot" },
	home: DEVBOX,
	devices: [DEVBOX],
	vendors: ["codex"],
	accounts: [DEVBOX_CODEX],
	places: [{ type: "folder", path: "/home/dev/work" }],
	depth: 1,
	limits: { ...NO_LIMITS, max_running: 2 },
};

/** The Mac key, which may run Claude agents on the Mac until a week from now. */
const raycastPermission = (now: Timestamp): Permission => ({
	id: "perm-raycast",
	holder: { kind: "key", key: "key-raycast" },
	home: MAC,
	devices: [MAC],
	vendors: ["claude"],
	accounts: null,
	places: null,
	depth: AGENT_DEFAULTS.depth,
	limits: { ...NO_LIMITS, expires_at: now + 7 * 24 * 60 * 60 * 1000 },
});

const names = (permission: Permission, device: DeviceId) =>
	permission.home === device || permission.devices.includes(device);

/** Where the sample data shows control given with pills: each holder device's list. */
export type MockControls = {
	readonly grants: () => readonly ControlGrant[];
	readonly set: (controls: readonly AgentControls[]) => void;
	/** Takes back that an agent may move to a device without asking. */
	readonly dropMove: (agent: AgentAt, to: DeviceId) => void;
};

/** The grants in lists by the device that keeps them. */
const byDevice = (
	grants: readonly ControlGrant[],
	deviceOf: (grant: ControlGrant) => DeviceId
): AgentControls[] => {
	const lists = new Map<DeviceId, ControlGrant[]>();
	for (const grant of grants) {
		const device = deviceOf(grant);
		lists.set(device, [...(lists.get(device) ?? []), grant]);
	}
	return [...lists].map(([device, kept]) => ({ device, grants: kept }));
};

/** `permission` without the pill's control of `target`. */
const withoutPill = (permission: Permission, target: AgentId): Permission => ({
	...permission,
	picks: (permission.picks ?? []).filter(
		(pick) => !(pick.pill && pick.target.type === "agent" && pick.target.agent === target)
	),
});

/** A grant that isn't `holder`'s over `target`. */
const other = (holder: AgentId, target: AgentId) => (grant: ControlGrant) =>
	!(grant.holder === holder && grant.target === target);

/** The agent tools calls over sample permissions and keys. */
export const mockAgents = (
	now: () => Timestamp,
	controls: MockControls = { grants: () => [], set: () => {}, dropMove: () => {} }
): Pick<
	DataSource,
	| "listPermissions"
	| "grantPermission"
	| "revokePermission"
	| "grantControl"
	| "takeBackControl"
	| "takeBackMove"
	| "mintKey"
	| "listKeys"
	| "agentDefaults"
	| "setAgentDefaults"
> => {
	const permissions = new Map<PermissionId, Permission>(
		[AGENT_PERMISSION, SLACK_PERMISSION, raycastPermission(now())].map((p) => [p.id, p])
	);
	let keys = [...SAMPLE_KEYS];
	let defaults: AgentDefaults = AGENT_DEFAULTS;
	let minted = 0;
	// The device each holder runs on, which keeps its grants.
	const holderDevices = new Map<AgentId, DeviceId>();
	const publish = (grants: readonly ControlGrant[]) =>
		controls.set(byDevice(grants, (grant) => holderDevices.get(grant.holder) ?? MAC));
	const heldBy = (holder: AgentId) =>
		[...permissions.values()].find(
			(p) => p.holder.kind === "agent" && p.holder.agent === holder
		);

	return {
		listPermissions: async (device) => ({
			status: "ok",
			data: [...permissions.values()].filter((p) => device === null || names(p, device)),
		}),
		// As maxd does, a grant keeps the rights given for a time but those
		// removed. A new one keeps what it brings, so samples can hold some.
		grantPermission: async (permission, removed = []) => {
			const old = permissions.get(permission.id);
			const timed = old
				? (old.timed ?? []).filter(
						(kept) =>
							!removed.some(
								(gone) =>
									gone.until === kept.until && sameTimed(gone.right, kept.right)
							)
					)
				: (permission.timed ?? []);
			permissions.set(permission.id, { ...permission, timed });
			return DONE;
		},
		revokePermission: async (permission) => {
			if (!permissions.delete(permission)) {
				return {
					status: "error",
					error: { kind: "not_found", what: `permission ${permission}` },
				};
			}
			keys = keys.filter((key) => key.permission !== permission);
			return DONE;
		},
		// Control from a pill: a pick on the holder's permission, or on a new
		// one that reaches only its own agents and can't start any, and a
		// grant on the holder's device.
		grantControl: async (holder, holderDevice, target, targetDevice, until, message) => {
			if (holder === target) {
				return {
					status: "ok",
					data: { status: "refused", reason: "An agent already controls itself." },
				};
			}
			const pill = { until, message, at: now() };
			const held = withoutPill(
				heldBy(holder) ?? {
					id: `perm-${holder}`,
					holder: { kind: "agent", agent: holder },
					home: holderDevice,
					devices: [holderDevice],
					vendors: ["claude", "codex"],
					accounts: null,
					places: null,
					depth: AGENT_DEFAULTS.depth,
					limits: NO_LIMITS,
					test_kinds: [],
					reach: "own",
					starts: false,
				},
				target
			);
			permissions.set(held.id, {
				...held,
				picks: [
					...(held.picks ?? []),
					{
						target: { type: "agent", agent: target, device: targetDevice },
						level: "control",
						pill,
					},
				],
			});
			holderDevices.set(holder, holderDevice);
			publish([
				...controls.grants().filter(other(holder, target)),
				{ permission: held.id, holder, target, target_device: targetDevice, pill },
			]);
			return DONE;
		},
		takeBackControl: async (holder, _holderDevice, target) => {
			const held = heldBy(holder);
			if (held) permissions.set(held.id, withoutPill(held, target));
			publish(controls.grants().filter(other(holder, target)));
			return DONE;
		},
		takeBackMove: async (_home, agent, to) => {
			controls.dropMove(agent, to);
			return DONE;
		},
		mintKey: async (device, name, permission) => {
			minted += 1;
			const key = accessKey(`key-${minted}`, device, name, permission.id);
			permissions.set(permission.id, { ...permission, holder: { kind: "key", key: key.id } });
			keys = [...keys, key];
			return {
				status: "ok",
				data: {
					status: "key_minted",
					id: key.id,
					path: key.path,
					permission: permission.id,
					command: key.command,
				},
			};
		},
		listKeys: async (device) => ({
			status: "ok",
			data: keys.filter((key) => device === null || key.device === device),
		}),
		agentDefaults: async () => defaults,
		setAgentDefaults: async (next) => {
			defaults = next;
			return { status: "ok", data: null };
		},
	};
};
