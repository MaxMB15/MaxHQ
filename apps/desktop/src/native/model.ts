// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The model that suggests replies and writes drafts: the one built into
// macOS, which the app runs on this Mac. There's none in a browser or on another system.

import type { SuggestionModel } from "@/composer/native";
import { commands } from "@/data/tauri-commands";

import { unwrap } from "./failure";
import { inApp, onMac } from "./platform";

// Each run's number, so stopping one that ended can't stop the next.
let runs = 0;

const builtIn: SuggestionModel = {
	supported: () => commands.suggestionsSupported(),
	state: () => commands.suggestionModel(),
	openSettings: () => unwrap(commands.openAppleIntelligenceSettings()).then(() => undefined),
	run: (turns) => {
		const run = ++runs;
		return {
			answer: unwrap(commands.suggestReply(run, [...turns])),
			stop: () => void commands.stopSuggesting(run),
		};
	},
	draft: (turns, again) => {
		const run = ++runs;
		return {
			answer: unwrap(commands.draftText(run, [...turns], again)),
			stop: () => void commands.stopDraft(run),
		};
	},
};

/** This Mac's own model, or undefined where there's none to ask. */
export const model: SuggestionModel | undefined = inApp() && onMac() ? builtIn : undefined;
