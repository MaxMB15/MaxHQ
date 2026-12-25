// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// This phone's prompt settings: the colors of questions and actions, how
// long a new action's row pulses, and what Later offers. They only change
// how things show here, so they stay in a file in the app's documents, as
// the agent list's settings do, and each Mac keeps its own.

import { useMemo } from "react";
import { useStore } from "zustand";

import { type PromptPrefs, promptPrefsOf } from "@maxhq/shared/actions/settings";
import { keptPref } from "@maxhq/shared/lib/kept-pref";

import { documentStorage } from "../../platform/storage";
import { type PromptTone, promptTones } from "./prompt-tones";

const pref = keptPref<PromptPrefs>({
	storage: documentStorage("prompts.json"),
	read: (text) => promptPrefsOf(text === null ? null : JSON.parse(text)),
	write: JSON.stringify,
	what: () => "the prompt settings",
});

/** This phone's prompt settings. */
export const promptPrefs = pref.store;

/** Reads part of the settings, following changes. */
export const usePromptPrefs = <T>(pick: (prefs: PromptPrefs) => T): T =>
	useStore(promptPrefs, pick);

/** Keeps a change to the settings. */
export const keepPromptPrefs = (change: Partial<PromptPrefs>) =>
	pref.set(promptPrefsOf({ ...promptPrefs.getState(), ...change }));

/** The tones questions and actions take, following the settings. */
export const usePromptTones = (): {
	readonly question: PromptTone;
	readonly action: PromptTone;
} => {
	const question = usePromptPrefs((prefs) => prefs.question);
	const action = usePromptPrefs((prefs) => prefs.action);
	return useMemo(() => promptTones({ question, action }), [question, action]);
};
