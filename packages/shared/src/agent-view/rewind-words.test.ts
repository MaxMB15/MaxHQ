// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { RewindList, RewindStays } from "../bindings";
import { setLanguageChoice } from "../i18n";
import { timelineItem, wentBack } from "../timeline/build";
import {
	rewindGoes,
	rewindNote,
	rewindNotes,
	rewindRuns,
	rewindStays,
	rewindTitle,
} from "./rewind-words";

afterEach(() => setLanguageChoice("en"));

const none: RewindList = { count: 0, items: [] };
const list = (count: number, ...texts: string[]): RewindList => ({
	count,
	items: texts.map((text, i) => ({ item: `i${i}`, text })),
});

const stays = (over: Partial<RewindStays> = {}): RewindStays => ({
	commands: none,
	commits: none,
	pushes: none,
	pulls: none,
	messages: none,
	tools: none,
	subagents: none,
	files: none,
	outside: none,
	running_stops: false,
	...over,
});

describe("what goes", () => {
	it("counts the replies and the messages after it", () => {
		expect(rewindGoes({ replies: 3, messages: 2 })).toBe(
			"The message goes back to the composer. 3 replies and 2 later messages leave the conversation. You can undo this until you send a message."
		);
		expect(rewindGoes({ replies: 1, messages: 0 })).toContain(
			"1 reply leaves the conversation."
		);
		expect(rewindGoes({ replies: 0, messages: 1 })).toContain(
			"1 later message leaves the conversation."
		);
		expect(rewindGoes({ replies: 0, messages: 0 })).toBe(
			"The message goes back to the composer. You can undo this until you send a message."
		);
	});

	it("agrees in the other languages too", () => {
		setLanguageChoice("fr");
		expect(rewindGoes({ replies: 1, messages: 0 })).toContain("1 réponse quitte");
		expect(rewindGoes({ replies: 2, messages: 1 })).toContain(
			"2 réponses et 1 message suivant quittent"
		);
	});
});

describe("what stays", () => {
	it("is a part for each kind there is, what others can see first", () => {
		const parts = rewindStays(
			stays({
				commands: list(14, "cargo test"),
				commits: list(2, "a1b2c3 One", "d4e5f6 Two"),
				pushes: list(1, "git push origin dev"),
				outside: list(1, "/etc/hosts"),
			})
		);
		expect(parts.map((part) => part.label)).toEqual([
			"1 push",
			"2 commits",
			"1 file outside the project",
			"14 commands",
		]);
		expect(parts.at(1)).toMatchObject({ more: null, items: [{ text: "a1b2c3 One" }, {}] });
		expect(parts.at(-1)?.more).toBe("And 13 more");
		expect(rewindStays(stays())).toEqual([]);
	});

	it("says what still runs, and whether going back stops it", () => {
		const running = { count: 1, names: ["pnpm dev"] };
		expect(rewindRuns(stays({ running, running_stops: true }))).toBe(
			"pnpm dev still runs. Going back stops it."
		);
		expect(rewindRuns(stays({ running }))).toBe("pnpm dev still runs, and goes on.");
		const many = { count: 4, names: ["pnpm dev", "vite"] };
		expect(rewindRuns(stays({ running: many, running_stops: true }))).toBe(
			"pnpm dev, vite and 2 more still run. Going back stops them."
		);
		expect(rewindRuns(stays({ running: { count: 2, names: [] } }))).toBe(
			"2 commands still run, and go on."
		);
		expect(rewindRuns(stays())).toBeNull();
	});

	it("says what the agent has afterward, when that isn't all of it", () => {
		expect(rewindNotes({ session: "copy", asks_again: false }, "Claude")).toEqual([]);
		expect(rewindNotes({ session: "copy", asks_again: true }, "Claude")).toEqual([
			"The agent asks again for what you allowed for its session only.",
		]);
		expect(rewindNotes({ session: "summary", asks_again: false }, "Cursor")).toEqual([
			"Cursor can't go back to this point, so a new session gets the parts of the conversation that fit.",
		]);
	});
});

describe("the line where it went back", () => {
	const line = (over: object = {}, session: "copy" | "summary" = "copy") => {
		const item = timelineItem({ ...wentBack(session), ...over } as never, {
			id: "line",
			started_at: new Date(2026, 11, 17, 9, 5).getTime(),
			status: session === "summary" ? "pending" : "completed",
		});
		if (item.kind !== "rewind") throw new Error("not a rewind");
		return item;
	};

	it("says when it did and how much it left", () => {
		expect(rewindTitle(line())).toBe("Took the conversation back to here at 09:05");
		expect(rewindNote(line({ replies: 3, messages: 2 }))).toBe(
			"3 replies and 2 messages left the conversation. The files stayed as they were."
		);
		expect(rewindNote(line({ replies: 0, messages: 1 }))).toMatch(/^1 message left/);
	});

	it("says how many files went back, or that they're on their way", () => {
		const files = { state: "done", put: 6, waiting: 0, left: { count: 0, files: [] } };
		expect(rewindNote(line({ replies: 1, messages: 1, files }))).toBe(
			"1 reply and 1 message left the conversation. 6 files went back."
		);
		expect(
			rewindNote(line({ files: { ...files, state: "writing", put: 2, waiting: 4 } }))
		).toMatch(/Putting 6 files back\.$/);
	});

	it("says what a new session gets while it waits for your message", () => {
		expect(rewindNote(line({}, "summary"))).toMatch(/Your next message brings the new session/);
		expect(rewindNote({ ...line({}, "summary"), status: "completed" })).not.toMatch(
			/Your next message/
		);
	});
});
