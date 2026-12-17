// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { takenBack } from "@maxhq/shared/composer/rewound";
import type { Segment } from "@maxhq/shared/pills/draft";
import { describe, expect, it } from "vitest";

import { EMPTY_DRAFT, type PhoneDraft } from "./draft";
import { heldFiles, withRewound } from "./rewound";

const draft = (words: string, ...loose: string[]): PhoneDraft => ({
	segments: [{ type: "text", text: words } satisfies Segment],
	loose,
});

describe("the message you took the agent back to", () => {
	it("goes before what you typed, with both one's files in the strip", () => {
		const typed = draft("And the header", "mine");
		const { draft: next, rewound } = withRewound(draft("Fix it", "shot"), typed, null);
		expect(next).toEqual(draft("Fix it\n\nAnd the header", "shot", "mine"));
		expect(takenBack(rewound, next)).toBe(typed);
		expect(withRewound(draft("Fix it"), EMPTY_DRAFT, null).draft).toEqual(draft("Fix it"));
	});

	it("stays once you changed the words or the files in the strip", () => {
		const { rewound } = withRewound(draft("Fix it", "shot"), EMPTY_DRAFT, null);
		expect(takenBack(rewound, draft("Fix it", "shot"))).toBe(EMPTY_DRAFT);
		expect(takenBack(rewound, draft("Fix it now", "shot"))).toBeNull();
		expect(takenBack(rewound, draft("Fix it"))).toBeNull();
		expect(takenBack(rewound, draft("Fix it", "shot", "another"))).toBeNull();
	});

	it("makes way for one further back, whose undo brings it back with its files", () => {
		const typed = draft("And the header", "mine");
		const first = withRewound(draft("Fix it", "shot"), typed, null);
		const second = withRewound(draft("Look at it", "log"), first.draft, first.rewound);
		expect(second.draft).toEqual(draft("Look at it\n\nAnd the header", "log", "mine"));
		expect([...heldFiles(second.draft, second.rewound)].sort()).toEqual([
			"log",
			"mine",
			"shot",
		]);
		expect(takenBack(second.rewound, second.draft)).toBe(first.draft);

		// Once you changed it, no undo needs them.
		expect([...heldFiles(draft("Look", "log"), second.rewound)]).toEqual(["log"]);
		expect([...heldFiles(typed, null)]).toEqual(["mine"]);
	});
});
