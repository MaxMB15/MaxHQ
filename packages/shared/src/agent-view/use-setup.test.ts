// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import type { DraftStorage } from "../composer/saved-drafts";

import { createDismissedSetups, KEPT_SETUPS } from "./use-setup";

const storage = (text: string | null = null): DraftStorage & { text: () => string | null } => {
	let kept = text;
	return {
		read: () => kept,
		write: (next) => {
			kept = next;
		},
		text: () => kept,
	};
};

describe("the setup lines you dismissed", () => {
	afterEach(() => vi.restoreAllMocks());

	it("stay away after a restart, the newest first", () => {
		const kept = storage();
		const setups = createDismissedSetups(kept);
		setups.dismiss("one");
		setups.dismiss("two");
		setups.dismiss("one");
		expect(setups.store.getState().dismissed).toEqual(["one", "two"]);
		expect(createDismissedSetups(kept).store.getState().dismissed).toEqual(["one", "two"]);
	});

	it("take up what another window dismissed meanwhile", () => {
		const kept = storage();
		const setups = createDismissedSetups(kept);
		createDismissedSetups(kept).dismiss("theirs");
		setups.dismiss("ours");
		expect(setups.store.getState().dismissed).toEqual(["ours", "theirs"]);
	});

	it("keep only the newest", () => {
		const kept = storage();
		const setups = createDismissedSetups(kept);
		for (let i = 0; i <= KEPT_SETUPS; i++) setups.dismiss(`card-${i}`);
		const { dismissed } = setups.store.getState();
		expect(dismissed).toHaveLength(KEPT_SETUPS);
		expect(dismissed).not.toContain("card-0");
	});

	it("start from none when what's kept isn't a list, and hold for this run when it can't be", () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const setups = createDismissedSetups({
			read: () => "{",
			write: () => {
				throw new Error("full");
			},
		});
		expect(setups.store.getState().dismissed).toEqual([]);
		setups.dismiss("one");
		expect(setups.store.getState().dismissed).toEqual(["one"]);
	});
});
