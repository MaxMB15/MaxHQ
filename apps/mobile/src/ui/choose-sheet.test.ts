// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import { ask, asking, dismiss, pickAt } from "./choose-sheet";

const sheet = () => asking.getState().sheet;

afterEach(dismiss);

describe("the choice sheet", () => {
	it("shows every choice, past the two an alert holds", () => {
		const choices = ["One", "Two", "Three", "Four"].map((label) => ({ label, pick: vi.fn() }));
		ask("Title", choices, "Message");
		expect(sheet()).toEqual({ title: "Title", message: "Message", choices });
	});

	it("keeps grayed-out choices, as the iPhone's sheet does", () => {
		const choices = [
			{ label: "Picked", pick: vi.fn(), disabled: true },
			{ label: "Other", pick: vi.fn() },
		];
		ask("Title", choices);
		expect(sheet()?.choices).toHaveLength(2);
	});

	it("closes before a pick runs", () => {
		const pick = vi.fn(() => expect(sheet()).toBeNull());
		ask("Title", [{ label: "One", pick }]);
		pickAt(0);
		expect(pick).toHaveBeenCalledOnce();
		expect(sheet()).toBeNull();
	});

	it("opens the next sheet when a pick asks again", () => {
		const next = [{ label: "Deeper", pick: vi.fn() }];
		ask("Title", [{ label: "More", pick: () => ask("Next", next) }]);
		pickAt(0);
		expect(sheet()?.title).toBe("Next");
	});

	it("ignores a grayed-out choice", () => {
		const pick = vi.fn();
		ask("Title", [{ label: "Picked", pick, disabled: true }]);
		pickAt(0);
		expect(pick).not.toHaveBeenCalled();
		expect(sheet()).not.toBeNull();
	});

	it("picks nothing when dismissed", () => {
		const pick = vi.fn();
		ask("Title", [{ label: "One", pick }]);
		dismiss();
		pickAt(0);
		expect(pick).not.toHaveBeenCalled();
	});
});
