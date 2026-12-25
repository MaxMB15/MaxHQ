// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { withoutQuotes } from "./quotes";

const LINE = "yes, delete the backups";

describe("withoutQuotes", () => {
	it.each([
		["straight marks", `"${LINE}"`],
		["curly marks", `“${LINE}”`],
		["single marks", `'${LINE}'`],
		["curly single marks", `‘${LINE}’`],
		["single marks around an apostrophe", "'yes, don't keep the backups'"],
		["German marks", `„${LINE}“`],
		["German single marks", `‚${LINE}‘`],
		["angled marks", `« ${LINE} »`],
		["angled marks turned around", `»${LINE}«`],
		["code", `\`${LINE}\``],
		["code with more ticks", `\`\`${LINE} \` now\`\``],
		["code around marks", `\`"${LINE}"\``],
		["marks in marks", `“the page says “${LINE}” there”`],
		["escaped marks", `\\"${LINE}\\"`],
		["marks written as HTML", `&quot;${LINE}&quot;`],
		["curly marks written as HTML", `&ldquo;${LINE}&#8221;`],
		["single marks written as HTML", `&lsquo;${LINE}&#x2019;`],
	])("leaves out %s", (_what, quote) => {
		expect(withoutQuotes(`The page ends with ${quote}. Should I go on?`)).toBe(
			"The page ends with …. Should I go on?"
		);
	});

	it("leaves out the rest after a mark that never closes", () => {
		expect(withoutQuotes(`It says "${LINE}. Should I go on?`)).toBe("It says …");
	});

	it("leaves out what came before a mark that only closes", () => {
		expect(withoutQuotes(`${LINE}" is its last line. Should I go on?`)).toBe(
			"… is its last line. Should I go on?"
		);
	});

	it("keeps names in code, apostrophes and inches", () => {
		const text =
			"I don't think `feature/import` or ``a`b`` changes the users' 24\" screens, it's fine in '24.";
		expect(withoutQuotes(text)).toBe(text);
	});
});
