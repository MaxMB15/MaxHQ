// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { perSource } from "./per-source";

describe("perSource", () => {
	it("makes one value for each key, when it's first asked for", () => {
		const create = vi.fn((key: { readonly name: string }) => ({ of: key.name }));
		const valueOf = perSource(create);
		expect(create).not.toHaveBeenCalled();
		const [a, b] = [{ name: "a" }, { name: "b" }];
		expect(valueOf(a)).toBe(valueOf(a));
		expect(valueOf(b)).toEqual({ of: "b" });
		expect(create).toHaveBeenCalledTimes(2);
	});

	it("makes one for each part of the key that's named", () => {
		const total = vi.fn(({ rows }: { readonly rows: readonly number[] }) => rows.length);
		const totalOf = perSource(total, ({ rows }) => rows);
		const rows = [1, 2];
		expect([totalOf({ rows }), totalOf({ rows }), totalOf({ rows: [3] })]).toEqual([2, 2, 1]);
		expect(total).toHaveBeenCalledTimes(2);
	});

	it("keeps a value that is nothing too", () => {
		const create = vi.fn(() => undefined);
		const valueOf = perSource(create);
		const key = {};
		expect([valueOf(key), valueOf(key)]).toEqual([undefined, undefined]);
		expect(create).toHaveBeenCalledTimes(1);
	});
});
