// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import { type Kept, keptPref, type PrefStorage, storedValue } from "./kept-pref";

type Size = { readonly width: number; readonly open: boolean };

/** One place in storage that another window can write to. */
const place = (text: string | null = null) => {
	const at = { text, listeners: new Set<(text: string | null) => void>() };
	const storage: PrefStorage = {
		read: () => at.text,
		write: (next) => {
			at.text = next;
		},
		clear: () => {
			at.text = null;
		},
		watch: (changed) => {
			at.listeners.add(changed);
			return () => at.listeners.delete(changed);
		},
	};
	const otherWindow = (next: string | null) => {
		at.text = next;
		for (const listener of at.listeners) listener(next);
	};
	return { at, storage, otherWindow };
};

const sizeIn = (storage: PrefStorage): Kept<Size> => ({
	storage,
	read: (text) => (text === null ? { width: 288, open: true } : (JSON.parse(text) as Size)),
	write: JSON.stringify,
	what: () => "the size",
});

const full: PrefStorage = {
	read: () => {
		throw new Error("blocked");
	},
	write: () => {
		throw new Error("full");
	},
	clear: () => {
		throw new Error("blocked");
	},
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("keptPref", () => {
	it("starts from what was saved, and saves all of it with each change", () => {
		const { at, storage } = place('{"width":300,"open":false}');
		const pref = keptPref(sizeIn(storage));
		expect(pref.store.getState()).toEqual({ width: 300, open: false });
		pref.set({ open: true });
		expect(at.text).toBe('{"width":300,"open":true}');
	});

	it("starts from the defaults when nothing readable was saved", () => {
		for (const text of [null, "", "{not json"]) {
			const pref = keptPref(sizeIn(place(text).storage));
			expect(pref.store.getState()).toEqual({ width: 288, open: true });
		}
	});

	it("keeps a change in the app when it can't be saved, and says so", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const pref = keptPref(sizeIn(full));
		pref.set({ width: 400 });
		expect(pref.store.getState()).toEqual({ width: 400, open: true });
		expect(warn).toHaveBeenCalledWith("Couldn't save the size", expect.any(Error));
		pref.reset();
		expect(pref.store.getState()).toEqual({ width: 288, open: true });
	});

	it("puts the defaults back and forgets what was saved", () => {
		const { at, storage } = place('{"width":300,"open":false}');
		const pref = keptPref(sizeIn(storage));
		pref.reset();
		expect(pref.store.getState()).toEqual({ width: 288, open: true });
		expect(at.text).toBeNull();
	});

	it("takes up what another window saves, but for a part that's the window's own", () => {
		const { storage, otherWindow } = place();
		const shared = keptPref(sizeIn(storage));
		const own = keptPref({
			...sizeIn(storage),
			adopt: (saved, { width }) => ({ ...saved, width }),
		});
		const stops = [shared.follow(), own.follow()];
		otherWindow('{"width":300,"open":false}');
		expect(shared.store.getState()).toEqual({ width: 300, open: false });
		expect(own.store.getState()).toEqual({ width: 288, open: false });
		otherWindow(null);
		expect(shared.store.getState()).toEqual({ width: 288, open: true });
		stops.forEach((stop) => stop());
		otherWindow('{"width":310,"open":false}');
		expect(shared.store.getState().width).toBe(288);
	});

	it("follows nothing in an app with one window", () => {
		const stop = keptPref(sizeIn(full)).follow();
		expect(stop).not.toThrow();
	});
});

describe("storedValue", () => {
	it("loads and saves for a store of your own", () => {
		const { at, storage, otherWindow } = place();
		const stored = storedValue(sizeIn(storage));
		stored.save({ width: 320, open: true });
		expect(at.text).toBe('{"width":320,"open":true}');
		expect(stored.load()).toEqual({ width: 320, open: true });
		const heard = vi.fn();
		stored.follow(heard);
		otherWindow("{not json");
		expect(heard).toHaveBeenCalledWith({ width: 288, open: true });
	});
});
