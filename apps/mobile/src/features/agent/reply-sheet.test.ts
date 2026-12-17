// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { messageSheet, replySheet } from "./reply-sheet";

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

describe("your message's sheet", () => {
	it("takes the agent back to it, and says what that does", () => {
		const back = vi.fn();
		const page = messageSheet(null, true, back);
		const [choice] = page.sections[0]!.choices;
		expect(choice).toMatchObject({ label: "Edit from here" });
		expect(choice!.detail).toMatch(/^Takes this agent back to before this message/);
		expect(choice!.disabled).toBeUndefined();
		expect(page.footer).toBeUndefined();
		choice!.pick?.();
		expect(back).toHaveBeenCalledTimes(1);
	});

	it("is grayed out with the reason while the agent can't go back", () => {
		const page = messageSheet("This agent is working.", true, () => {});
		expect(page.sections[0]!.choices[0]).toMatchObject({
			disabled: true,
			detail: "This agent is working.",
		});
		expect(page.sections[0]!.choices[0]!.note).toBeUndefined();
		expect(page.footer).toBeUndefined();
	});

	it("is grayed out while the phone's switch is off, with the reason it can't go back too", () => {
		expect(messageSheet(null, false, () => {})).toMatchObject({
			sections: [{ choices: [{ disabled: true, note: "Needs the switch" }] }],
			footer: expect.stringMatching(/turn on Let this phone do everything/),
		});
		expect(messageSheet("This agent is working.", false, () => {})).toMatchObject({
			sections: [{ choices: [{ disabled: true, detail: "This agent is working." }] }],
		});
	});
});
