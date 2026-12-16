// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ChangesAsk, ChangesRead } from "@maxhq/shared/bindings";
import { openChanges } from "@maxhq/shared/changes/reader";
import { readMockChanges } from "@maxhq/shared/data/mock-changes";
import { describe, expect, it, vi } from "vitest";

import { readAgain, trustWhile } from "./read";

const memory = (token: string | null = null) => {
	const held = { token };
	return {
		held,
		read: () => held.token,
		write: (next: string) => {
			held.token = next;
		},
	};
};

describe("readAgain", () => {
	it("ends with the read, whether or not it worked", async () => {
		const answers: (() => Promise<ChangesRead>)[] = [
			async () => {
				throw new Error("No answer.");
			},
			async () => ({ kind: "no_checkout" }),
		];
		const reader = openChanges(() => answers.shift()!(), memory());
		await readAgain(reader);
		expect(reader.store.getState()).toMatchObject({ reading: false, error: "No answer." });
		await readAgain(reader);
		expect(reader.store.getState()).toMatchObject({
			error: null,
			shown: { kind: "no_checkout" },
		});
	});

	it("ends at once on a reader that's closed", async () => {
		const ask = vi.fn();
		const reader = openChanges(ask, memory());
		reader.close();
		await readAgain(reader);
		expect(ask).not.toHaveBeenCalled();
	});
});

describe("trustWhile", () => {
	it("sends and keeps a yes only while the device takes one from this phone", async () => {
		const kept = memory("from before");
		let lets = false;
		const asks: ChangesAsk[] = [];
		const reader = openChanges(
			async (ask) => {
				asks.push(ask);
				return ask.trusted === "t"
					? readMockChanges(ask)
					: { kind: "needs_trust", settings: ["filter.x.clean = x"], token: "t" };
			},
			trustWhile(kept, () => lets)
		);
		await readAgain(reader);
		expect(asks.at(-1)?.trusted).toBeNull();
		reader.agree();
		await readAgain(reader);
		expect(kept.held.token).toBe("from before");
		expect(asks.every((ask) => ask.trusted === null)).toBe(true);

		lets = true;
		reader.agree();
		await vi.waitFor(() => expect(reader.store.getState().shown?.kind).toBe("files"));
		expect(asks.at(-1)?.trusted).toBe("t");

		// With the switch off again the kept yes stays home.
		lets = false;
		await readAgain(reader);
		expect(asks.at(-1)?.trusted).toBeNull();
		expect(reader.store.getState().shown?.kind).toBe("needs_trust");
	});
});
