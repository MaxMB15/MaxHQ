// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	IDLE,
	nextRecording,
	type Recording,
	type RecordingAsk,
	type RecordingEvent,
	wordsSoFar,
} from "./session";

const play = (...events: RecordingEvent[]): { recording: Recording; asks: RecordingAsk[] } => {
	let recording: Recording = IDLE;
	const asks: RecordingAsk[] = [];
	for (const event of events) {
		const [next, ask] = nextRecording(recording, event);
		recording = next;
		if (ask !== null) asks.push(ask);
	}
	return { recording, asks };
};

const press = (now: number): RecordingEvent => ({ type: "press", now });
const release = (now: number): RecordingEvent => ({ type: "release", now });

describe("a recording", () => {
	it("starts with a click and ends with the next one", () => {
		const open = play(press(0), release(120));
		expect(open.recording.at).toBe("listening");
		expect(open.asks).toEqual(["start"]);
		const done = play(press(0), release(120), press(5000), release(5100));
		expect(done.recording.at).toBe("finishing");
		expect(done.asks).toEqual(["start", "finish"]);
	});

	it("ends when you let go of a press you held", () => {
		// The key repeats while it's down.
		const { recording, asks } = play(press(0), press(300), press(400), release(2000));
		expect(recording.at).toBe("finishing");
		expect(asks).toEqual(["start", "finish"]);
	});

	it("ends when the app stops it, and is forgotten when you cancel", () => {
		const stopped = play(press(0), release(100), { type: "stopped" });
		expect(stopped.recording.at).toBe("finishing");
		expect(stopped.asks).toEqual(["start"]);
		const canceled = play(press(0), release(100), { type: "cancel" });
		expect(canceled).toEqual({ recording: IDLE, asks: ["start", "cancel"] });
	});

	it("shows its words until they land", () => {
		const text: RecordingEvent = { type: "text", settled: "Fix it.", live: "then push" };
		const { recording } = play(press(0), release(100), text, press(900));
		expect(wordsSoFar(recording)).toBe("Fix it. then push");
		expect(nextRecording(recording, press(950))).toEqual([recording, null]);
		expect(nextRecording(recording, { type: "over" })).toEqual([IDLE, null]);
		expect(wordsSoFar(IDLE)).toBe("");
	});

	it("does nothing with what comes after its end", () => {
		const late: RecordingEvent[] = [
			release(1),
			{ type: "text", settled: "", live: "late" },
			{ type: "stopped" },
			{ type: "over" },
			{ type: "cancel" },
		];
		for (const event of late) expect(nextRecording(IDLE, event)).toEqual([IDLE, null]);
	});
});
