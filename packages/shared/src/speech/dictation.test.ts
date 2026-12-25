// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { createDictation, type DictationTarget, type Heard, type SpeechHost } from "./dictation";
import { wordsSoFar } from "./session";

type Started = Awaited<ReturnType<SpeechHost["start"]>>;

/** A box that holds `text`, with its caret at the |. */
const box = (text: string) => {
	let value = text;
	const target: DictationTarget = {
		around: () => {
			const [before = "", after = ""] = value.split("|");
			return [before, after];
		},
		names: () => ["src/useProjects.tsx"],
		land: (words) => {
			value = value.replace("|", `${words}|`);
		},
		send: vi.fn(),
	};
	return { target, text: () => value };
};

/** Lets everything that's waiting go on. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

const setUp = ({ started = "listening" as Started, send = false } = {}) => {
	const calls: string[] = [];
	let tell: (heard: Heard) => void = () => undefined;
	let words: readonly string[] = [];
	let time = 0;
	// What the app answers next, for a test that makes it wait.
	let answers: Promise<Started> | null = null;
	const needsModel = vi.fn();
	const noAccess = vi.fn();
	const dictation = createDictation({
		host: {
			start: (wanted, listener) => {
				calls.push("start");
				words = wanted;
				tell = listener;
				return answers ?? Promise.resolve(started);
			},
			finish: () => {
				calls.push("finish");
				return Promise.resolve();
			},
			cancel: () => {
				calls.push("cancel");
				return Promise.resolve();
			},
		},
		settings: () => ({ words: ["Quietmark"], send }),
		needsModel,
		noAccess,
		now: () => time,
	});
	return {
		dictation,
		calls,
		needsModel,
		noAccess,
		words: () => words,
		tell: (heard: Heard) => tell(heard),
		at: () => dictation.view.getState().recording.at,
		click: async (target: DictationTarget) => {
			dictation.press(target);
			time += 100;
			dictation.release();
			time += 1000;
			await settle();
		},
		/** Makes the next start wait, and gives what answers it. */
		hold: () => {
			let answer: (started: Started) => void = () => undefined;
			answers = new Promise((resolve) => {
				answer = resolve;
			});
			return async (started: Started) => {
				answers = null;
				answer(started);
				await settle();
			};
		},
		wait: (ms: number) => {
			time += ms;
		},
	};
};

describe("dictating into a box", () => {
	it("shows the words as they come and lands the final text", async () => {
		const { dictation, calls, words, tell, at, click } = setUp();
		const { target, text } = box("Look at | before you start.");
		await click(target);
		expect(words().slice(0, 2)).toEqual(["Quietmark", "useProjects.tsx"]);
		tell({ kind: "level", level: 0.6 });
		tell({ kind: "text", settled: "", live: "the cube control" });
		const view = dictation.view.getState();
		expect(view.level).toBe(0.6);
		expect(view.target).toBe(target);
		expect(wordsSoFar(view.recording)).toBe("the cube control");
		expect(text()).toBe("Look at | before you start.");
		await click(target);
		expect(calls).toEqual(["start", "finish"]);
		tell({ kind: "done", text: "The kubectl logs." });
		expect(text()).toBe("Look at the kubectl logs| before you start.");
		expect(at()).toBe("idle");
		expect(target.send).not.toHaveBeenCalled();
	});

	it("leaves the box as it was when you cancel", async () => {
		const { dictation, calls, tell, at, click } = setUp();
		const { target, text } = box("Typed |");
		await click(target);
		tell({ kind: "text", settled: "Spoken.", live: "" });
		expect(dictation.cancel()).toBe(true);
		expect(at()).toBe("idle");
		tell({ kind: "done", text: "Spoken." });
		expect(text()).toBe("Typed |");
		expect(calls).toEqual(["start", "cancel"]);
		expect(dictation.cancel()).toBe(false);
	});

	it("ends when you let go of a press you held, also while the microphone opens", async () => {
		const { dictation, calls, at, wait } = setUp();
		const { target } = box("|");
		dictation.press(target);
		wait(800);
		dictation.release();
		expect(at()).toBe("finishing");
		await settle();
		// Once for the release, and once more for a microphone that opened after it.
		expect(calls.filter((call) => call !== "start")).toEqual(["finish", "finish"]);
	});

	it("closes a microphone that opened after you canceled", async () => {
		const { dictation, calls, at, click, hold } = setUp();
		const { target } = box("|");
		const answer = hold();
		await click(target);
		dictation.cancel();
		expect(calls).toEqual(["start", "cancel"]);
		// The app heard of the cancel before it knew of the recording.
		await answer("listening");
		expect(calls).toEqual(["start", "cancel", "cancel"]);
		expect(at()).toBe("idle");
	});

	it("starts the next recording only once a canceled one is closed", async () => {
		const { dictation, calls, at, click, hold } = setUp();
		const { target } = box("|");
		const answer = hold();
		await click(target);
		dictation.cancel();
		await click(target);
		expect(calls).toEqual(["start", "cancel"]);
		await answer("listening");
		expect(calls).toEqual(["start", "cancel", "cancel", "start"]);
		expect(at()).toBe("listening");
	});

	it("goes back to rest when the app canceled it", async () => {
		const { dictation, at, needsModel, noAccess, click } = setUp({ started: "canceled" });
		const { target } = box("Typed |");
		await click(target);
		expect(at()).toBe("idle");
		expect(dictation.view.getState().trouble).toBeNull();
		expect(needsModel).not.toHaveBeenCalled();
		expect(noAccess).not.toHaveBeenCalled();
	});

	it("keeps the words but never sends when it ended by itself", async () => {
		for (const why of ["quiet", "out_of_sight", "too_long"] as const) {
			const { dictation, tell, at, click } = setUp({ send: true });
			const { target, text } = box("|");
			await click(target);
			tell({ kind: "stopped", why });
			expect(at()).toBe("finishing");
			tell({ kind: "done", text: "Push it." });
			expect(text()).toBe("Push it.|");
			expect(target.send).not.toHaveBeenCalled();
			expect(dictation.view.getState().stopped).toBe(why);
			await click(target);
			expect(dictation.view.getState().stopped).toBeNull();
		}
	});

	it("sends only when you ask it to", async () => {
		const asked = setUp();
		const first = box("|");
		await asked.click(first.target);
		expect(asked.dictation.finishAndSend(first.target)).toBe(true);
		expect(asked.calls).toEqual(["start", "finish"]);
		expect(first.target.send).not.toHaveBeenCalled();
		asked.tell({ kind: "done", text: "Go on." });
		expect(first.target.send).toHaveBeenCalledOnce();
		expect(asked.dictation.finishAndSend(first.target)).toBe(false);

		const setting = setUp({ send: true });
		const second = box("|");
		await setting.click(second.target);
		setting.tell({ kind: "done", text: "" });
		expect(second.target.send).not.toHaveBeenCalled();
		await setting.click(second.target);
		setting.tell({ kind: "done", text: "Go on." });
		expect(second.target.send).toHaveBeenCalledOnce();
	});

	it("ends when its button goes out of sight, and leaves the focus where it is", async () => {
		const { dictation, calls, tell, at, click } = setUp({ send: true });
		const { target, text } = box("|");
		const land = vi.spyOn(target, "land");
		await click(target);
		dictation.outOfSight(box("|").target);
		expect(at()).toBe("listening");
		dictation.outOfSight(target);
		expect(at()).toBe("finishing");
		expect(calls).toEqual(["start", "finish"]);
		tell({ kind: "done", text: "Push it." });
		expect(text()).toBe("Push it.|");
		expect(land).toHaveBeenCalledWith("Push it.", false);
		expect(target.send).not.toHaveBeenCalled();
	});

	it("asks for a model or for access, and records nothing", async () => {
		const model = setUp({ started: "needs_model" });
		const { target } = box("|");
		await model.click(target);
		expect(model.needsModel).toHaveBeenCalledWith(target);
		expect(model.at()).toBe("idle");
		const access = setUp({ started: "no_access" });
		await access.click(target);
		expect(access.noAccess).toHaveBeenCalledOnce();
		expect(access.at()).toBe("idle");
	});

	it("says what went wrong until the next press", async () => {
		const { dictation, tell, at, click } = setUp();
		const { target, text } = box("Typed |");
		await click(target);
		tell({ kind: "failed", reason: "The microphone didn't start" });
		expect(at()).toBe("idle");
		expect(dictation.view.getState().trouble).toBe("The microphone didn't start");
		expect(text()).toBe("Typed |");
		await click(target);
		expect(dictation.view.getState().trouble).toBeNull();
	});
});
