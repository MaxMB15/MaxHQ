// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Port prompts setting on this phone: whether an agent's feed offers to
// forward the ports its processes start listening on. It stays in a file
// in the app's documents, as the send button's pick does.

import { File, Paths } from "expo-file-system";
import { createStore } from "zustand";

import { readPortPrompts, writePortPrompts } from "@maxhq/shared/ports/stack";

const kept = () => new File(Paths.document, "port-prompts.txt");

const load = (): boolean => {
	try {
		const file = kept();
		return readPortPrompts(file.exists ? file.textSync().trim() : null);
	} catch {
		return readPortPrompts(null);
	}
};

/** Whether this phone shows port prompts. */
export const portPromptsPref = createStore<{ readonly shown: boolean }>(() => ({
	shown: load(),
}));

/** Turns the port prompts on or off and keeps it. */
export const keepPortPrompts = (shown: boolean) => {
	portPromptsPref.setState({ shown });
	try {
		kept().write(writePortPrompts(shown));
	} catch {
		// Kept for this run only; the next launch shows them again.
	}
};
