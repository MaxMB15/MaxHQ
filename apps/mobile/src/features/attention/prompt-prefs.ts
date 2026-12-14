// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// This phone's prompt settings: the colors of questions and actions, how
// long a new action's row pulses, and what Later offers. They only change
// how things show here, so they stay in a file in the app's documents, as
// the agent list's settings do, and each Mac keeps its own.

import { File, Paths } from "expo-file-system";
import { useMemo } from "react";
import { createStore, useStore } from "zustand";

import {
	DEFAULT_PROMPT_PREFS,
	type PromptPrefs,
	promptPrefsOf,
} from "@maxhq/shared/actions/settings";

import { type PromptTone, promptTones } from "./prompt-tones";

const kept = () => new File(Paths.document, "prompts.json");

const load = (): PromptPrefs => {
	try {
		const file = kept();
		return promptPrefsOf(file.exists ? JSON.parse(file.textSync()) : null);
	} catch {
		return DEFAULT_PROMPT_PREFS;
	}
};

/** This phone's prompt settings. */
export const promptPrefs = createStore<PromptPrefs>(load);

/** Reads part of the settings, following changes. */
export const usePromptPrefs = <T>(pick: (prefs: PromptPrefs) => T): T =>
	useStore(promptPrefs, pick);

/** Keeps a change to the settings. */
export const keepPromptPrefs = (change: Partial<PromptPrefs>) => {
	promptPrefs.setState(promptPrefsOf({ ...promptPrefs.getState(), ...change }));
	try {
		kept().write(JSON.stringify(promptPrefs.getState()));
	} catch {
		// Kept for this run only; the next launch starts from the defaults.
	}
};

/** The tones questions and actions take, following the settings. */
export const usePromptTones = (): {
	readonly question: PromptTone;
	readonly action: PromptTone;
} => {
	const question = usePromptPrefs((prefs) => prefs.question);
	const action = usePromptPrefs((prefs) => prefs.action);
	return useMemo(() => promptTones({ question, action }), [question, action]);
};
