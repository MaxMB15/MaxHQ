// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { PrefStorage } from "@maxhq/shared/lib/kept-pref";

import { createUnsent } from "./unsent";

const file = (): PrefStorage => {
	let kept: string | null = null;
	return {
		read: () => kept,
		write: (text) => {
			kept = text;
		},
		clear: () => {
			kept = null;
		},
	};
};
const none = () => false;

describe("messages the app left the screen with", () => {
	it("says once which message ran out of time", () => {
		const unsent = createUnsent(file());
		unsent.leave("a", "Fix the meter");
		unsent.cut("a");
		const say = vi.fn();
		unsent.tell(none, say);
		expect(say).toHaveBeenCalledWith(
			"Not sent: Fix the meter",
			"The phone closed MaxHQ's connection before the message went. It's still in the box."
		);
		unsent.tell(none, say);
		expect(say).toHaveBeenCalledTimes(1);
	});

	it("says nothing of one that went, or that's still going", () => {
		const unsent = createUnsent(file());
		const say = vi.fn();
		unsent.leave("a", "Fix the meter");
		unsent.tell((agent) => agent === "a", say);
		expect(say).not.toHaveBeenCalled();
		unsent.settle("a");
		unsent.tell(none, say);
		expect(say).not.toHaveBeenCalled();
	});

	it("remembers it when the phone closes the app, and says to look, as it may have gone", () => {
		const storage = file();
		createUnsent(storage).leave("a", "Fix the meter");
		const say = vi.fn();
		createUnsent(storage).tell(none, say);
		expect(say).toHaveBeenCalledWith(
			"Check what you sent: Fix the meter",
			expect.stringContaining("send it again from the box")
		);
		createUnsent(storage).tell(none, say);
		expect(say).toHaveBeenCalledTimes(1);
	});

	it("starts empty on a file it can't read", () => {
		const storage = file();
		storage.write("{");
		const say = vi.fn();
		createUnsent(storage).tell(none, say);
		expect(say).not.toHaveBeenCalled();
	});
});
