// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the mock devices' saved files take, until you delete them.

import type { DeviceId, SavedSpace } from "../bindings";

const NOTHING: SavedSpace = { bytes: 0, agents: 0, turns: 0 };

/** A Mac full of agents, and a Linux box with a few. */
const TAKES: Readonly<Record<DeviceId, SavedSpace>> = {
	"dev-mac": { bytes: 412_600_000, agents: 14, turns: 386 },
	"dev-devbox": { bytes: 1_340_000_000, agents: 6, turns: 121 },
};

/** The saved files of every mock device. */
export const mockSavedFiles = () => {
	const gone = new Set<DeviceId>();
	return {
		of: (device: DeviceId): SavedSpace =>
			gone.has(device) ? NOTHING : (TAKES[device] ?? NOTHING),
		remove: (device: DeviceId) => {
			gone.add(device);
		},
	};
};
