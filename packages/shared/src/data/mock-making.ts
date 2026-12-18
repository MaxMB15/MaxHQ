// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The places moves make in the sample data: what a device could make for an
// agent whose project it lacks, the steps of making it, and Stop.

import type {
	AgentId,
	DeviceId,
	MakeOffer,
	MakeOption,
	MoveMaking,
	MoveRoom,
	MoveTo,
	MoveWork,
	NewPlace,
	PlaceKind,
	WorkspaceId,
} from "../bindings";
import type { Entity } from "../fleet/wire";
import { DEFAULT_MOVE_LIMITS } from "../settings/move-limits";

import type { ActionResult, DataSource } from "./source";

const GB = 1024 ** 3;

/** The steps of making a place, as maxd names them. */
const STEPS: readonly string[] = [
	"Making the container",
	"Starting the container",
	"Waiting for systemd and DNS",
	"Recipe step apt",
	"Cloning the project",
	"Checking that pushes work",
];

/** What the sample places need of the rest of the sample data. */
export type MockMakingContext = {
	readonly home: DeviceId;
	readonly get: (key: string) => Entity | undefined;
	readonly entities: () => Iterable<Entity>;
	/** Changes the sample data and shows it. */
	readonly change: (edit: (base: readonly Entity[]) => Entity[]) => void;
	/** Runs each step a moment after the one before it. */
	readonly later: (steps: readonly (() => void)[]) => void;
	readonly refused: (reason: string) => ActionResult;
	readonly done: ActionResult;
	/** The move itself, once its place is there. */
	readonly move: (
		agent: AgentId,
		from: DeviceId,
		to: MoveTo,
		stop: boolean,
		work?: MoveWork | null
	) => Promise<unknown>;
	/** What a move to a folder there would do with the agent's work. */
	readonly work: DataSource["lookAtMove"];
};

export type MockMaking = {
	readonly lookAtMake: DataSource["lookAtMake"];
	readonly stopMaking: DataSource["stopMaking"];
	/** Has a place made for a move, which goes on once it's there. */
	readonly make: (
		agent: AgentId,
		from: DeviceId,
		to: MoveTo,
		stop: boolean,
		place: NewPlace,
		work?: MoveWork | null
	) => ActionResult;
};

const room = (): MoveRoom => ({
	mem_available: 12 * GB,
	mem_total: 32 * GB,
	cpu_percent: 15,
	cpu_count: 8,
	disk_free: 120 * GB,
	os: "linux",
	arch: "x86_64",
	cli: true,
	signed_in: true,
	project: true,
	short: [],
	limits: DEFAULT_MOVE_LIMITS,
});

export const mockMaking = (ctx: MockMakingContext): MockMaking => {
	let count = 0;
	const makings = (edit: (list: readonly MoveMaking[]) => MoveMaking[]) =>
		ctx.change((base) => {
			const own = base.find((e) => e.entity === "agent_controls" && e.device === ctx.home);
			const kept =
				own?.entity === "agent_controls"
					? own
					: { entity: "agent_controls" as const, device: ctx.home, grants: [] };
			return [...base.filter((e) => e !== own), { ...kept, making: edit(kept.making ?? []) }];
		});
	const stands = (key: string, next: MoveMaking["stands"]) =>
		makings((list) => list.map((one) => (one.key === key ? { ...one, stands: next } : one)));
	const isOn = (key: string) =>
		[...ctx.entities()].some(
			(e) => e.entity === "agent_controls" && e.making?.some((one) => one.key === key)
		);

	const lookAtMake: DataSource["lookAtMake"] = async (home, id, from, to, accountId, model) => {
		const agent = ctx.get(`agent:${id}`);
		const workspace = agent?.entity === "agent" && ctx.get(`workspace:${agent.workspace}`);
		const project =
			workspace &&
			workspace.entity === "workspace" &&
			ctx.get(`project:${workspace.project}`);
		const device = ctx.get(`device:${to}`);
		const account = ctx.get(`account:${accountId}`);
		if (
			!project ||
			project.entity !== "project" ||
			device?.entity !== "device" ||
			account?.entity !== "account"
		) {
			return ctx.refused("The agent is in no project.");
		}
		const name =
			project.repo
				?.split("/")
				.pop()
				?.replace(/\.git$/, "") ?? project.name;
		const option = (
			workspaceId: WorkspaceId,
			kind: PlaceKind,
			bytes: number,
			place: string,
			container: string | null,
			work: MoveWork | null
		): MakeOption => ({
			...(work ? { work } : {}),
			place: {
				workspace: workspaceId,
				kind,
				code: project.repo ? { from: "remote", url: project.repo } : { from: "device" },
				bytes,
				sized: true,
			},
			check: {
				device: device.name,
				vendor: account.vendor,
				account: account.label,
				model: model ?? "its default model",
				place,
				workspace: workspaceId,
				mode: "ask",
				container,
				room: room(),
			},
		});
		const there: MoveTo = {
			device: to,
			account: accountId,
			model,
			place: { type: "workspace", workspace: "new" },
		};
		const goes = await ctx.work(home, id, from, there);
		const folder = `${device.os === "macos" ? "/Users/you" : "/home/you"}/code/${name}`;
		const instance = `mhq-${name.toLowerCase()}`;
		const checkout = option(
			`ws-make-folder-${to}-${name}`,
			{ kind: "checkout", folder },
			GB / 4,
			folder,
			null,
			goes
		);
		const container = option(
			`ws-make-box-${to}-${name}`,
			{
				kind: "container",
				name: instance,
				image: "images:debian/13",
				image_there: false,
				pool: device.workspace_host?.pools[0] ?? "agents",
				memory: 8 * GB,
				starts_with_device: true,
			},
			3.2 * GB,
			"a new worktree in its container",
			instance,
			goes?.lands
				? {
						...goes,
						lands: {
							...goes.lands,
							path: `/home/agent/work/.worktrees/${goes.lands.branch}`,
						},
					}
				: goes
		);
		const offer: MakeOffer = device.workspace_host
			? { options: [container, checkout], why: "contained" }
			: { options: [checkout], why: "only" };
		return { status: "ok", data: { status: "could_make", offer } };
	};

	const make: MockMaking["make"] = (agent, from, to, stop, place, work) => {
		count += 1;
		const key = `making-${count}`;
		const at = (done: number): MoveMaking["stands"] => ({
			at: "making",
			step: STEPS[done] ?? "",
			done,
			of: STEPS.length,
		});
		makings((list) => [
			...list,
			{ key, agent: { device: from, agent }, to: to.device, place, stands: at(0) },
		]);
		const project = () => {
			const found = ctx.get(`agent:${agent}`);
			const workspace = found?.entity === "agent" && ctx.get(`workspace:${found.workspace}`);
			return workspace && workspace.entity === "workspace" ? workspace.project : null;
		};
		const step = (run: () => void) => () => {
			if (isOn(key)) run();
		};
		ctx.later([
			...STEPS.slice(1).map((_, i) => step(() => stands(key, at(i + 1)))),
			step(() => {
				const { kind } = place;
				ctx.change((base) => [
					...base,
					{
						entity: "workspace",
						id: place.workspace,
						project: project(),
						device: to.device,
						location:
							kind.kind === "checkout"
								? { type: "folder", path: kind.folder }
								: {
										type: "container",
										instance: kind.name,
										path: "/home/agent/work",
									},
						managed: null,
					},
				]);
				stands(key, { at: "made" });
			}),
			step(() => {
				makings((list) => list.filter((one) => one.key !== key));
				void ctx.move(agent, from, to, stop, work);
			}),
		]);
		return ctx.done;
	};

	return {
		lookAtMake,
		stopMaking: async (_home, key) => {
			if (!isOn(key)) return ctx.refused("Nothing is being made for that move any more.");
			makings((list) => list.filter((one) => one.key !== key));
			return ctx.done;
		},
		make,
	};
};
