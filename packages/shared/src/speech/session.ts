// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One recording, from the press that starts it to the text that lands. The
// button and the key work the same: a short press starts it and another
// ends it, and a press you hold ends it when you let go. Which one it is
// shows only at the release, so recording starts with the press and no
// first word is lost.

/** A press this long, in milliseconds, is one you hold to talk. */
export const HOLD = 350;

/** Where a recording is. */
export type Recording =
	| { readonly at: "idle" }
	| {
			/** `listening` while the microphone is open, `finishing` while the last words are worked out. */
			readonly at: "listening" | "finishing";
			/** When the press that's still down began, or null once it's let go. */
			readonly heldSince: number | null;
			/** Words that won't change any more. */
			readonly settled: string;
			/** Words that may still change. */
			readonly live: string;
	  };

/** What happens to a recording. */
export type RecordingEvent =
	| { readonly type: "press"; readonly now: number }
	| { readonly type: "release"; readonly now: number }
	| { readonly type: "text"; readonly settled: string; readonly live: string }
	/** Nobody spoke for as long as Settings allows, so the microphone closed. */
	| { readonly type: "quiet" }
	| { readonly type: "cancel" }
	/** It's over: its text landed, or it failed. */
	| { readonly type: "over" };

/** What to ask of the microphone when a recording changes. */
export type RecordingAsk = "start" | "finish" | "cancel" | null;

export const IDLE: Recording = { at: "idle" };

/** `recording` after `event`, and what to ask of the microphone. */
export const nextRecording = (
	recording: Recording,
	event: RecordingEvent
): readonly [Recording, RecordingAsk] => {
	if (recording.at === "idle") {
		return event.type === "press"
			? [{ at: "listening", heldSince: event.now, settled: "", live: "" }, "start"]
			: [recording, null];
	}
	if (event.type === "over") return [IDLE, null];
	if (event.type === "cancel") return [IDLE, "cancel"];
	if (event.type === "text") {
		return [{ ...recording, settled: event.settled, live: event.live }, null];
	}
	if (recording.at === "finishing") return [recording, null];
	const finishing: Recording = { ...recording, at: "finishing", heldSince: null };
	switch (event.type) {
		case "press":
			// A key you hold repeats.
			return recording.heldSince === null ? [finishing, "finish"] : [recording, null];
		case "release":
			if (recording.heldSince === null) return [recording, null];
			return event.now - recording.heldSince >= HOLD
				? [finishing, "finish"]
				: [{ ...recording, heldSince: null }, null];
		case "quiet":
			return [finishing, null];
	}
};

/** The words so far, settled and live, as they'll read. */
export const wordsSoFar = (recording: Recording): string =>
	recording.at === "idle" ? "" : [recording.settled, recording.live].filter(Boolean).join(" ");
