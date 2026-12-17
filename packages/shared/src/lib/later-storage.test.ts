// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { laterStorage } from "./later-storage";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const held = (text: string | null = null) => {
	const write = vi.fn((next: string) => {
		text = next;
	});
	return { read: () => text, write };
};

it("writes the last text once, a moment after the first", () => {
	const storage = held("before");
	const later = laterStorage(storage, 300);
	expect(later.read()).toBe("before");
	later.write("a");
	vi.advanceTimersByTime(200);
	later.write("ab");
	expect(later.read()).toBe("ab");
	expect(storage.write).not.toHaveBeenCalled();
	vi.advanceTimersByTime(100);
	expect(storage.write).toHaveBeenCalledExactlyOnceWith("ab");
	expect(later.read()).toBe("ab");
});

it("writes what waits at once when asked, and nothing when nothing does", () => {
	const storage = held();
	const later = laterStorage(storage, 300);
	later.flush();
	expect(storage.write).not.toHaveBeenCalled();
	later.write("a");
	later.flush();
	vi.advanceTimersByTime(1_000);
	expect(storage.write).toHaveBeenCalledExactlyOnceWith("a");
});

it("goes on when the storage is full", () => {
	const storage = held("before");
	storage.write.mockImplementation(() => {
		throw new Error("full");
	});
	const later = laterStorage(storage, 300);
	later.write("a");
	expect(() => vi.advanceTimersByTime(300)).not.toThrow();
	expect(later.read()).toBe("before");
});
