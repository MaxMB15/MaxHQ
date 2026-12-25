// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Dictating into a box: what the microphone button and its key do, and
// where the words go. There's one microphone, so a window has one of these
// and the boxes share it. A press in another box ends the recording that's
// on, whose words still land where it started.

import { createStore, type StoreApi } from "zustand/vanilla";

import { landing } from "./landing";
import { IDLE, nextRecording, type Recording, type RecordingEvent } from "./session";
import { vocabulary } from "./vocabulary";

/** What the app tells about a recording. */
export type Heard =
	| { readonly kind: "level"; readonly level: number }
	| { readonly kind: "text"; readonly settled: string; readonly live: string }
	| { readonly kind: "quiet" }
	| { readonly kind: "done"; readonly text: string }
	| { readonly kind: "failed"; readonly reason: string };

/** The app's microphone and speech model. */
export type SpeechHost = {
	/** Opens the microphone, and tells about the recording until it's done or failed. */
	readonly start: (
		words: readonly string[],
		tell: (heard: Heard) => void
	) => Promise<"listening" | "needs_model" | "no_access">;
	readonly finish: () => Promise<unknown>;
	readonly cancel: () => Promise<unknown>;
};

/** A box you can dictate in. */
export type DictationTarget = {
	/** The text before and after the caret, or around what's selected, which the words replace. */
	readonly around: () => readonly [before: string, after: string];
	/** Names from what the box is about, such as its files and branch. */
	readonly names: () => readonly string[];
	/** Puts text in at the caret, as one step to undo. */
	readonly land: (text: string) => void;
	/** Sends what the box holds, where a box sends. */
	readonly send?: () => void;
};

/** Your settings the controller reads as each recording starts and ends. */
export type DictationSettings = {
	readonly words: readonly string[];
	readonly send: boolean;
};

/** What a box shows. */
export type DictationView = {
	readonly recording: Recording;
	/** The box it's in, or null while idle. */
	readonly target: DictationTarget | null;
	/** How loud it is, from 0 to 1. */
	readonly level: number;
	/** Why the last one didn't work, until the next press. */
	readonly trouble: string | null;
};

const REST: DictationView = { recording: IDLE, target: null, level: 0, trouble: null };

export type Dictation = {
	readonly view: StoreApi<DictationView>;
	/** The button or key went down in `target`. */
	readonly press: (target: DictationTarget) => void;
	/** It went up. */
	readonly release: () => void;
	/** Forgets the recording and leaves the box as it was. Says whether there was one. */
	readonly cancel: () => boolean;
	/** Ends the recording in `target` and sends once its words are in. Says whether there was one. */
	readonly finishAndSend: (target: DictationTarget) => boolean;
};

/** The controller for one window. */
export const createDictation = ({
	host,
	settings,
	needsModel,
	noAccess,
	now = Date.now,
}: {
	readonly host: SpeechHost;
	readonly settings: () => DictationSettings;
	/** Shows the dialog that picks a model. */
	readonly needsModel: (target: DictationTarget) => void;
	/** Says that the system keeps the microphone from MaxHQ. */
	readonly noAccess: () => void;
	readonly now?: () => number;
}): Dictation => {
	const view = createStore<DictationView>(() => REST);
	// Counts recordings, so what a canceled one still tells is left out.
	let turn = 0;
	let sending = false;

	const fail = (error: unknown) => {
		const trouble = error instanceof Error ? error.message : String(error);
		view.setState({ ...REST, trouble });
	};

	const over = (text: string) => {
		const { target } = view.getState();
		view.setState(REST);
		if (target === null) return;
		const words = landing(...target.around(), text);
		if (words !== "") target.land(words);
		// Send, pressed while you spoke, also sends what was typed before.
		if (sending || (settings().send && words !== "")) target.send?.();
	};

	const step = (event: RecordingEvent) => {
		const [recording, ask] = nextRecording(view.getState().recording, event);
		view.setState({ recording });
		if (ask === "finish") host.finish().catch(fail);
		if (ask === "cancel") host.cancel().catch(() => undefined);
		return ask;
	};

	const heard = (from: number) => (told: Heard) => {
		if (from !== turn) return;
		switch (told.kind) {
			case "level":
				view.setState({ level: told.level });
				return;
			case "text":
				step({ type: "text", settled: told.settled, live: told.live });
				return;
			case "quiet":
				step({ type: "quiet" });
				return;
			case "done":
				turn += 1;
				over(told.text);
				return;
			case "failed":
				turn += 1;
				fail(told.reason);
				return;
		}
	};

	const press = (target: DictationTarget) => {
		const current = view.getState();
		if (current.recording.at !== "idle") {
			step({ type: "press", now: now() });
			return;
		}
		turn += 1;
		const mine = turn;
		sending = false;
		view.setState({ ...REST, target });
		step({ type: "press", now: now() });
		const words = vocabulary({ yours: settings().words, names: target.names() });
		host.start(words, heard(mine)).then(
			(started) => {
				if (mine !== turn) return;
				if (started === "listening") {
					// It was let go or pressed again while the microphone
					// opened, when there was nothing to finish yet.
					if (view.getState().recording.at === "finishing") {
						host.finish().catch(fail);
					}
					return;
				}
				turn += 1;
				view.setState(REST);
				if (started === "needs_model") needsModel(target);
				else noAccess();
			},
			(error: unknown) => {
				if (mine === turn) fail(error);
			}
		);
	};

	return {
		view,
		press,
		release: () => {
			step({ type: "release", now: now() });
		},
		cancel: () => {
			if (view.getState().recording.at === "idle") return false;
			turn += 1;
			step({ type: "cancel" });
			view.setState(REST);
			return true;
		},
		finishAndSend: (target) => {
			const current = view.getState();
			if (current.recording.at === "idle" || current.target !== target) return false;
			sending = true;
			if (current.recording.at === "listening") {
				view.setState({ recording: { ...current.recording, heldSince: null } });
				step({ type: "press", now: now() });
			}
			return true;
		},
	};
};
