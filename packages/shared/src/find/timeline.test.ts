// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, expect, it, vi } from "vitest";
import { setLanguageChoice } from "../i18n";
import { fakeTimeline, reply } from "../test/timeline";
import type { Find } from "./store";
import { followTimeline, timelineAsk } from "./timeline";

afterEach(() => setLanguageChoice("en"));

it("recognizes an unreadable timeline's wire error in every interface language", async () => {
	for (const language of ["en", "nl", "de", "fr", "es"] as const) {
		setLanguageChoice(language);
		const ask = timelineAsk(
			{
				findInTimeline: async () => {
					throw new Error("can't read that agent's timeline");
				},
			},
			"a1"
		);
		await expect(ask("query", { type: "index", index: 0 })).resolves.toEqual({
			total: 0,
			active: 0,
			found: null,
			near: [],
		});
	}
});

it("says which items are still there, counting one in a page that hasn't loaded", () => {
	const { timeline, push } = fakeTimeline([]);
	push({ type: "reset", seq: 1, items: [reply("a", 5), reply("b", 6)], has_older: true });
	const changed = vi.fn<Find["changed"]>();
	followTimeline({ changed } as unknown as Find, timeline);
	push({ type: "events", seq: 2, events: [{ type: "remove", id: "b" }] });
	const has = changed.mock.calls[0]![0]!;
	expect(["a", "b", "older"].map(has)).toEqual([true, false, true]);
});
