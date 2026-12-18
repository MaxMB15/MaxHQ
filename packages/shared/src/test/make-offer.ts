// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a device could make for an agent that moves there, for the tests of
// the card and the Move to form on both apps.

import type { MakeOffer, MakeOption, MoveRoom, MoveWork } from "../bindings";

const GB = 1024 ** 3;

const room = (over: Partial<MoveRoom> = {}): MoveRoom => ({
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
	limits: { memory_gb: 2, disk_gb: 5, cpu_percent: 90 },
	...over,
});

/** The work in the agent's folder, before anything says where it goes. */
const WORK: MoveWork = { commits: 0, files: 2, ignored: 0, bytes: 1200 };

/** A container for the project, on a pool without the room for it. */
export const CONTAINER: MakeOption = {
	place: {
		workspace: "w-box",
		kind: {
			kind: "container",
			name: "mhq-comet",
			image: "images:debian/13",
			image_there: false,
			pool: "agents",
			memory: 8 * GB,
			starts_with_device: true,
		},
		code: { from: "remote", url: "https://github.com/owner/comet.git" },
		bytes: 3 * GB,
		sized: true,
	},
	check: {
		device: "box",
		vendor: "claude",
		account: "Work",
		model: "Opus",
		place: "a new worktree in its container",
		workspace: "w-box",
		mode: "ask",
		container: "mhq-comet",
		room: room({ disk_free: 7 * GB, short: ["disk"] }),
	},
	work: {
		...WORK,
		lands: { path: "/home/agent/work/.worktrees/seek", branch: "seek" },
	},
};

/** A checkout of it, which the agent's own device sends. */
export const CHECKOUT: MakeOption = {
	place: {
		workspace: "w-folder",
		kind: { kind: "checkout", folder: "/home/me/code/comet" },
		code: { from: "device" },
		bytes: GB / 4,
		sized: false,
	},
	check: {
		...CONTAINER.check,
		place: "/home/me/code/comet",
		workspace: "w-folder",
		container: null,
		room: room(),
	},
	work: { ...WORK, lands: { path: "/home/me/trees/comet/seek", branch: "seek" } },
};

/** Both, with the container recommended. */
export const OFFER: MakeOffer = { options: [CONTAINER, CHECKOUT], why: "contained" };
