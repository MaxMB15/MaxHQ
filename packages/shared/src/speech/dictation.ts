// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Dictating into a box: what the microphone button and its key do, and
// where the words go. There's one microphone, so a window has one of these
// and the boxes share it. A press in another box ends the recording that's
// on, whose words still land where it started.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { StopReason } from "../bindings";

import { landing } from "./landing";
import { IDLE, nextRecording, type Recording, type RecordingEvent } from "./session";
import { vocabulary } from "./vocabulary";

/** What the app tells about a recording. */
export type Heard =
	| { readonly kind: "level"; readonly level: number }
	| { readonly kind: "text"; readonly settled: string; readonly live: string }
	/** The microphone closed by itself. The text so far still comes. */
	| { readonly kind: "stopped"; readonly why: StopReason }
	| { readonly kind: "done"; readonly text: string }
	| { readonly kind: "failed"; readonly reason: string };

/** The app's microphone and speech model. */
export type SpeechHost = {
	/** Opens the microphone, and tells about the recording until it's done or failed. */
	readonly start: (
		words: readonly string[],
		tell: (heard: Heard) => void
	) => Promise<"listening" | "needs_model" | "no_access" | "canceled">;
	readonly finish: () => Promise<unknown>;
	readonly cancel: () => Promise<unknown>;
};

/** A box you can dictate in. */
export type DictationTarget = {
	/** The text before and after the caret, or around what's selected, which the words replace. */
	readonly around: () => readonly [before: string, after: string];
	/** Names from what the box is about, such as its files and branch. */
	readonly names: () => readonly string[];
	/** Puts text in at the caret, as one step to undo. With `focus`, the box gets the focus too. */
	readonly land: (text: string, focus: boolean) => void;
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
	/** Why it ended by itself, until the next press. */
	readonly stopped: StopReason | null;
};

const REST: DictationView = {
	recording: IDLE,
	target: null,
	level: 0,
	trouble: null,
	stopped: null,
};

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
	/** Ends the recording in `target`, whose microphone button you can't see any more. */
	readonly outOfSight: (target: DictationTarget) => void;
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
	// Settles once the recordings before are open or closed. A start waits
	// for it, so there's never an open one the view has lost sight of.
	let before: Promise<unknown> = Promise.resolve();

	const fail = (error: unknown) => {
		const trouble = error instanceof Error ? error.message : String(error);
		view.setState({ ...REST, trouble });
	};

	const over = (text: string) => {
		const { target, stopped } = view.getState();
		view.setState({ ...REST, stopped });
		if (target === null) return;
		const words = landing(...target.around(), text);
		// You may be in another box by now.
		if (words !== "") target.land(words, stopped !== "out_of_sight");
		// Send, pressed while you spoke, also sends what was typed before.
		// One that ended by itself waits for you, since you didn't end it.
		if (sending || (settings().send && words !== "" && stopped === null)) target.send?.();
	};

	const step = (event: RecordingEvent) => {
		const [recording, ask] = nextRecording(view.getState().recording, event);
		view.setState({ recording });
		if (ask === "finish") host.finish().catch(fail);
		if (ask === "cancel") before = Promise.allSettled([before, host.cancel()]);
		return ask;
	};

	/** Ends the recording however its press began. */
	const end = () => {
		const { recording } = view.getState();
		if (recording.at !== "listening") return;
		view.setState({ recording: { ...recording, heldSince: null } });
		step({ type: "press", now: now() });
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
			case "stopped":
				// After your own end it changes nothing.
				if (view.getState().recording.at === "listening")
					view.setState({ stopped: told.why });
				step({ type: "stopped" });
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
		const start = async () => {
			const started = mine === turn ? await host.start(words, heard(mine)) : "canceled";
			// You canceled before the app knew of it, so its cancel did nothing.
			if (started === "listening" && mine !== turn) await host.cancel();
			return started;
		};
		const starting = before.then(start);
		before = Promise.allSettled([starting]);
		starting.then(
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
				else if (started === "no_access") noAccess();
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
			end();
			return true;
		},
		outOfSight: (target) => {
			const { recording, target: on } = view.getState();
			if (on !== target || recording.at !== "listening") return;
			view.setState({ stopped: "out_of_sight" });
			end();
		},
	};
};
