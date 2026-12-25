// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { setLanguageChoice } from "../i18n";
import { MIN, NOW } from "../test/build";

import {
	askTitle,
	formatAgo,
	formatAgoShort,
	formatContext,
	formatDollars,
	formatDuration,
	formatLength,
	formatWhen,
	isClipped,
	listInWords,
	showHidden,
	sentence,
	withPeriod,
	spokenAgo,
	tryText,
} from "./format";

describe("formatLength", () => {
	it("writes a video's length as a player does", () => {
		expect(formatLength(400)).toBe("0:00");
		expect(formatLength(42_300)).toBe("0:42");
		expect(formatLength(725_000)).toBe("12:05");
		expect(formatLength(3_729_000)).toBe("1:02:09");
	});
});

describe("format", () => {
	afterEach(() => setLanguageChoice("en"));

	it("writes durations the way the hovers do", () => {
		expect(formatDuration(12_000)).toBe("12 s");
		expect(formatDuration(72_000)).toBe("1 min 12 s");
		expect(formatDuration(38 * MIN)).toBe("38 min");
		expect(formatDuration(142 * MIN)).toBe("2 h 22 min");
		expect(formatDuration(76 * 60 * MIN)).toBe("3 d 4 h");
	});

	it("writes how long ago, long and short", () => {
		expect(formatAgo(NOW - 2000, NOW)).toBe("2 s ago");
		expect(formatAgo(NOW - 131 * MIN - 20_000, NOW)).toBe("2 h 11 min ago");
		expect(formatAgoShort(NOW - 4 * MIN, NOW)).toBe("4m");
		expect(formatAgoShort(NOW - 3 * 60 * MIN, NOW)).toBe("3h");
		expect(formatAgoShort(NOW - 49 * 60 * MIN, NOW)).toBe("2d");
	});

	it("says how long ago in whole words for a screen reader", () => {
		expect(spokenAgo(NOW - 20_000, NOW)).toBe("just now");
		expect(spokenAgo(NOW - 4 * MIN, NOW)).toBe("4 minutes ago");
		expect(spokenAgo(NOW - 61 * MIN, NOW)).toBe("1 hour ago");
		expect(spokenAgo(NOW - 49 * 60 * MIN, NOW)).toBe("2 days ago");
	});

	it("writes a clock time today and a weekday later in the week", () => {
		expect(formatWhen(new Date(2026, 9, 25, 17, 10).getTime(), NOW)).toBe("17:10");
		expect(formatWhen(new Date(2026, 9, 29, 9, 0).getTime(), NOW)).toBe("Thu 09:00");
	});

	it("writes cents as dollars", () => {
		expect(formatDollars(1240)).toBe("$12.40");
		expect(formatDollars(5000)).toBe("$50");
		expect(formatDollars(5)).toBe("$0.05");
		// Credits keep the cents on whole dollars.
		expect(formatDollars(1000, true)).toBe("$10.00");
		expect(formatDollars(742, true)).toBe("$7.42");
	});

	it("writes context and lists in words", () => {
		expect(formatContext(118_000, 200_000)).toBe("118k of 200k");
		expect(formatContext(400_000, 1_000_000)).toBe("400k of 1M");
		expect(listInWords(["a", "b", "c"])).toBe("a, b and c");
	});

	it("starts a backend's reason as a sentence without touching names", () => {
		expect(sentence("connection refused.")).toBe("Connection refused");
		expect(sentence("devbox-1 is offline on the tailnet")).toBe(
			"devbox-1 is offline on the tailnet"
		);
		expect(sentence("maxd stopped answering")).toBe("maxd stopped answering");
		expect(sentence("ssh: connect to host devbox")).toBe("ssh: connect to host devbox");
		expect(sentence("couldn't restart Claude")).toBe("Couldn't restart Claude");
		expect(sentence("it's already running")).toBe("It's already running");
		expect(sentence("devbox's maxd is too old")).toBe("devbox's maxd is too old");
		expect(sentence("")).toBe("");
	});

	it("tells a summary maxd cut short", () => {
		expect(isClipped("Run `cargo test…`?")).toBe(true);
		expect(isClipped("Search the web for rust async…?")).toBe(true);
		expect(isClipped("Which branch should the release notes come from…")).toBe(true);
		expect(isClipped("Run `cargo test`?")).toBe(false);
		expect(isClipped("Edit src/main.rs?")).toBe(false);
	});

	it("words the title maxd gives a tool request in the reader's language", () => {
		expect(askTitle("Cursor asks to use a tool")).toBe("Cursor asks to use a tool");
		setLanguageChoice("nl");
		expect(askTitle("Cursor asks to use a tool")).toBe("Cursor vraagt een tool te gebruiken");
		// The agent's own title stays as the agent wrote it.
		expect(askTitle("Run `ls`")).toBe("Run `ls`");
	});

	it("spells out what text would hide", () => {
		expect(showHidden("rm -rf ~\u202e txt.md")).toBe("rm -rf ~[U+202E] txt.md");
		expect(showHidden("a\u200bb\u2066c\u00add")).toBe("a[U+200B]b[U+2066]c[U+00AD]d");
		expect(showHidden("run\rsafe\u0007")).toBe("run[U+000D]safe[U+0007]");
		expect(showHidden("x\u{e0041}")).toBe("x[U+E0041]");
	});

	it("leaves what shows as itself", () => {
		const shown = "one\ntwo\r\n\tthree caf\u00e9 \u05d0 \u4e2d \u2764\ufe0f \u{1f600}";
		expect(showHidden(shown)).toBe(shown);
	});

	it("says which try an attempt is, for any count", () => {
		expect([1, 2, 3, 7, 11, 21, 22].map(tryText)).toEqual([
			"First try",
			"2nd try",
			"3rd try",
			"7th try",
			"11th try",
			"21st try",
			"22nd try",
		]);
	});

	it("says which try an attempt is in other languages", () => {
		const tries = () => [1, 2, 3, 7].map(tryText);
		setLanguageChoice("nl");
		expect(tries()).toEqual(["Eerste poging", "2e poging", "3e poging", "7e poging"]);
		setLanguageChoice("de");
		expect(tries()).toEqual(["Erster Versuch", "2. Versuch", "3. Versuch", "7. Versuch"]);
		setLanguageChoice("fr");
		expect(tries()).toEqual([
			"Première tentative",
			"2e tentative",
			"3e tentative",
			"7e tentative",
		]);
		setLanguageChoice("es");
		expect(tries()).toEqual(["Primer intento", "2.º intento", "3.º intento", "7.º intento"]);
	});
});

describe("withPeriod", () => {
	it("ends a line with one period, also after an abbreviation that has its own", () => {
		expect(withPeriod("Every 15 min")).toBe("Every 15 min.");
		expect(withPeriod("Alle 15 Min.")).toBe("Alle 15 Min.");
	});
});
