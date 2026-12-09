// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { failureParts, notices, notify, notifyError, spoken, unnotify } from "./notice";

const showing = () => notices.getState().notice;

afterEach(() => notices.setState({ notice: null }));

describe("notices", () => {
	it("shows a toast for what went well, with its second line when given", () => {
		notify("Copied", { detail: "abc-123" });
		expect(showing()).toMatchObject({ text: "Copied", detail: "abc-123", tone: "done" });
		notify("Saved");
		expect(showing()).not.toHaveProperty("detail");
	});

	it("puts a new notice in place of the one showing, and takes away only its own", () => {
		notify("Copied");
		const first = showing()!.id;
		notifyError("Couldn't copy");
		const second = showing()!.id;
		expect(second).not.toBe(first);
		// The toast's timer runs out after the banner took its place: the banner stays.
		unnotify(first);
		expect(showing()?.text).toBe("Couldn't copy");
		unnotify(second);
		expect(showing()).toBeNull();
	});

	it("heads a failure's banner with its first sentence and puts the rest under it", () => {
		notifyError("Couldn't change the model. devbox didn't answer. It may be asleep.");
		expect(showing()).toMatchObject({
			text: "Couldn't change the model",
			detail: "devbox didn't answer. It may be asleep.",
			tone: "error",
		});
		notifyError("Couldn't open TestFlight.");
		expect(showing()).toMatchObject({ text: "Couldn't open TestFlight", tone: "error" });
		expect(showing()).not.toHaveProperty("detail");
	});

	it("takes the full stop off a banner's title given why apart", () => {
		notifyError("Couldn't download the update.", "The network went away.");
		expect(showing()).toMatchObject({
			text: "Couldn't download the update",
			detail: "The network went away.",
		});
	});

	it("splits after a question mark or an exclamation mark, which stay", () => {
		expect(failureParts("Still there? Try again.")).toEqual({
			text: "Still there?",
			detail: "Try again.",
		});
		expect(failureParts("Gone!")).toEqual({ text: "Gone!" });
		// A dot inside a word, as in a file name, isn't the end of a sentence.
		expect(failureParts("Couldn't save notes.md")).toEqual({ text: "Couldn't save notes.md" });
	});

	it("reads a notice out as its line, then its detail as a sentence of its own", () => {
		expect(spoken({ text: "Copied" })).toBe("Copied");
		expect(spoken({ text: "Copied", detail: "abc-123" })).toBe("Copied. abc-123");
		expect(spoken({ text: "Still there?", detail: "Try again." })).toBe(
			"Still there? Try again."
		);
	});
});
