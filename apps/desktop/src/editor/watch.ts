// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the editor keeps up for as long as its window lives: its settings, the
// checkout its column is on, and the question before the window closes over
// unsaved files. None of it asks a device anything.

import type { Services } from "@/app/services";
import { watchEditorGroup } from "@/layout/editor-tabs";
import { panesOf } from "@/layout/panes";

import { watchWindowClose } from "./closing";
import { columnWidthPref, followPanes } from "./column-store";
import { watchEditorLook } from "./prefs";

/** Starts it. Returns a call that stops. */
export const watchEditor = (services: Services): (() => void) => {
	let stopGroup: (() => void) | null = null;
	const stops = [
		watchEditorLook(services),
		columnWidthPref.watch(services),
		followPanes(services),
		watchWindowClose(services),
		panesOf(services).watch((api) => {
			stopGroup?.();
			stopGroup = api && watchEditorGroup(api);
		}),
	];
	return () => {
		for (const stop of stops) stop();
		stopGroup?.();
	};
};
