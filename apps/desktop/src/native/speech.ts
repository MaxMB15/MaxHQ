// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Speech to text, which the app runs on this computer: how it stands, the
// models there are, your settings, and the microphone. In a browser there's
// no engine, so nothing offers to dictate.

import type {
	DictationEvent,
	MicrophoneAccess,
	SpeechChoices,
	SpeechPrefs,
	SpeechState,
} from "@maxhq/shared/bindings";
import type { SpeechHost } from "@maxhq/shared/speech/dictation";
import { Channel } from "@tauri-apps/api/core";

import { commands, events } from "@/data/tauri-commands";

import { unwrap } from "./failure";
import { inApp } from "./platform";

/** What a page outside the app shows: no speech to text. */
export const NO_SPEECH: SpeechState = {
	supported: false,
	intel_mac: false,
	prefs: {
		on: false,
		model: null,
		model_hash: null,
		microphone: null,
		language: null,
		words: [],
		stop_after: 15,
		unload_after: 5,
		send: false,
	},
	model: null,
	download: null,
};

/** How it stands now. */
export const speechState = (): Promise<SpeechState> =>
	inApp() ? commands.speechState() : Promise.resolve(NO_SPEECH);

/** Calls `onChange` with each new state. Resolves once it listens, with a function that stops. */
export const onSpeechChanged = async (
	onChange: (state: SpeechState) => void
): Promise<() => void> => {
	if (!inApp()) return () => undefined;
	const stop = await events.speechChanged.listen((event) => onChange(event.payload));
	// Stopping is async, and a window going away may have lost its events
	// already.
	return () =>
		void Promise.resolve()
			.then(stop)
			.catch(() => undefined);
};

/** Looks for speech models on this computer, and lists the ones to download. */
export const speechChoices = (): Promise<SpeechChoices> => unwrap(commands.speechChoices());

/** Uses a model `speechChoices` found. */
export const takeFoundModel = (path: string): Promise<unknown> =>
	unwrap(commands.useFoundSpeechModel(path));

/** Asks for a model file and uses it. Resolves with whether you picked one. */
export const pickModel = (title: string): Promise<boolean> =>
	unwrap(commands.pickSpeechModel(title));

/** Downloads a model and uses it. Resolves once it's done or paused. */
export const downloadModel = (model: string): Promise<unknown> =>
	unwrap(commands.downloadSpeechModel(model));

/** Pauses the download. What came is kept. */
export const pauseDownload = (): Promise<unknown> => commands.pauseSpeechDownload();

/** Stops using the model and deletes what MaxHQ downloaded. */
export const removeModel = (): Promise<unknown> => unwrap(commands.removeSpeechModel());

/** Saves the settings. */
export const setSpeechPrefs = (prefs: SpeechPrefs): Promise<unknown> =>
	unwrap(commands.setSpeechPrefs(prefs));

/** This computer's microphones, the system's own choice first. */
export const microphones = (): Promise<string[]> => unwrap(commands.microphones());

/** Whether the system lets MaxHQ use the microphone. */
export const microphoneAccess = (): Promise<MicrophoneAccess> => commands.microphoneAccess();

/** Opens the system's settings for the microphone. */
export const openMicrophoneSettings = (): Promise<unknown> =>
	unwrap(commands.openMicrophoneSettings());

/** The microphone and the model, as the dictation controller uses them. */
export const speechHost: SpeechHost = {
	start: (words, tell) =>
		unwrap(
			commands.startDictation(
				[...words],
				new Channel<DictationEvent>((event) =>
					// A level that isn't a number arrives as null.
					tell(event.kind === "level" ? { ...event, level: event.level ?? 0 } : event)
				)
			)
		),
	finish: () => unwrap(commands.finishDictation()),
	cancel: () => commands.cancelDictation(),
};
