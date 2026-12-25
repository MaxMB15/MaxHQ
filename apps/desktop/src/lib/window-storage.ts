// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Places in the webview's localStorage, which every window shares, for the
// settings and drafts shared code keeps.

import type { PrefStorage } from "@maxhq/shared/lib/kept-pref";

/** The place under `key`. Its reads and writes can throw. */
export const storageAt = (key: string): PrefStorage => ({
	read: () => localStorage.getItem(key),
	write: (text) => localStorage.setItem(key, text),
	clear: () => localStorage.removeItem(key),
	watch: (changed) => {
		const onStorage = (event: StorageEvent) => {
			if (event.key === key) changed(event.newValue);
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	},
});
