// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { replySheet } from "./reply-sheet";

describe("a reply's sheet", () => {
	it("forks from there, and says what it costs", () => {
		const fork = vi.fn();
		const page = replySheet(true, fork);
		const [choice] = page.sections[0]!.choices;
		expect(choice).toMatchObject({ label: "Fork from here" });
		expect(choice!.detail).toMatch(/costs nothing until you write/);
		expect(choice!.disabled).toBeUndefined();
		expect(page.footer).toBeUndefined();
		choice!.pick?.();
		expect(fork).toHaveBeenCalledTimes(1);
	});

	it("is grayed out while the phone's switch is off, and says where that is", () => {
		const page = replySheet(false, () => {});
		expect(page.sections[0]!.choices[0]).toMatchObject({
			disabled: true,
			note: "Needs the switch",
		});
		expect(page.footer).toMatch(/turn on Let this phone do everything/);
	});
});
