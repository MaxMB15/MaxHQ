// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether this computer is online, as its system tells the webview. It's
// the first check in the chain to a device: offline, nothing past it can
// work, so the chain stops there instead of at SSH. Online only says the
// computer has a network, which is all that check claims.

import { useSyncExternalStore } from "react";

/** Whether the system says this computer is online, or undefined where nothing says. */
export const computerOnline = (): boolean | undefined =>
	typeof navigator === "undefined" || typeof navigator.onLine !== "boolean"
		? undefined
		: navigator.onLine;

const subscribe = (changed: () => void) => {
	window.addEventListener("online", changed);
	window.addEventListener("offline", changed);
	return () => {
		window.removeEventListener("online", changed);
		window.removeEventListener("offline", changed);
	};
};

/** {@link computerOnline}, drawn again when it changes. */
export const useComputerOnline = (): boolean | undefined =>
	useSyncExternalStore(subscribe, computerOnline);
