// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Full Disk Access on the Mac: whether macOS gives it to MaxHQ, whether this
// Mac's maxd needs a switch of its own, and System Settings' page for it.
// In a browser there's nothing to tell.

import type { FullDiskAccess } from "@maxhq/shared/bindings";
import { commands } from "@/data/tauri-commands";

import { unwrap } from "./failure";
import { inApp } from "./platform";

/** What a browser, or a system that isn't macOS, can tell. */
export const UNKNOWN_ACCESS: FullDiskAccess = { granted: null, separate_maxd: null };

/** Whether MaxHQ has Full Disk Access, and whether maxd needs it apart. */
export const fullDiskAccess = (): Promise<FullDiskAccess> =>
	inApp() ? unwrap(commands.fullDiskAccess()) : Promise.resolve(UNKNOWN_ACCESS);

/** Opens Privacy & Security > Full Disk Access in System Settings. */
export const openFullDiskAccessSettings = (): Promise<void> =>
	inApp()
		? unwrap(commands.openFullDiskAccessSettings()).then(() => undefined)
		: Promise.resolve();

export type { FullDiskAccess };
