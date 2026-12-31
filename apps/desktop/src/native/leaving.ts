// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The app's question before it goes, as it quits, closes its window or
// restarts for an update. It asks only while the page said it has unsaved
// files, and waits for the answer. A browser asks by itself.

import { commands, events } from "@/data/tauri-commands";

import { inApp } from "./platform";

const askInBrowser = (event: BeforeUnloadEvent) => event.preventDefault();

/** Says whether this page has unsaved files, which leaving would lose. */
export const saysUnsaved = (unsaved: boolean): void => {
	if (inApp()) return void commands.setUnsaved(unsaved).catch(console.error);
	if (unsaved) window.addEventListener("beforeunload", askInBrowser);
	else window.removeEventListener("beforeunload", askInBrowser);
};

/** Answers the app with `mayLeave` each time it wants to go. Returns a call that stops. */
export const answerLeaving = (mayLeave: () => Promise<boolean>): (() => void) => {
	if (!inApp()) return () => {};
	const listening = events.leaveAsked.listen(({ payload: { id } }) => {
		// The app goes without an answer when nobody hears it.
		void commands.leaveHeard(id).catch(console.error);
		mayLeave()
			// Staying loses nothing.
			.catch(() => false)
			.then((leave) => commands.leaveAnswered(id, leave))
			.catch(console.error);
	});
	listening.catch(console.error);
	return () => void listening.then((stop) => stop()).catch(() => {});
};
