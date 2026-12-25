// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChangedFile, Changes, ChangesAsk, ChangesRead } from "../bindings";
import {
	type AskChanges,
	type HeldPatch,
	KEPT_PATCHES,
	openChanges,
	PATCHES_AT_ONCE,
	patchesToAsk,
	SETTLE_MS,
} from "./reader";

const file = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
	path,
	from: null,
	status: "modified",
	additions: 1,
	deletions: 1,
	binary: false,
	untracked: false,
	conflict: false,
	stamp: "s1",
	...over,
});

const changesOf = (files: ChangedFile[], over: Partial<Changes> = {}): Changes => ({
	root: "/Users/me/code/example-app",
	branch: "fix-login",
	head: "h1",
	base: null,
	against: "h1",
	bases: ["origin/main", "origin/dev"],
	upstream: null,
	ahead: 0,
	behind: 0,
	unpushed: 0,
	files,
	files_total: files.length,
	additions: files.length,
	deletions: files.length,
	...over,
});

// A device that holds each answer until the test gives it.
const device = () => {
	const asks: {
		ask: ChangesAsk;
		give: (read: ChangesRead | null) => void;
		fail: (e: Error) => void;
	}[] = [];
	const ask: AskChanges = (one) =>
		new Promise((give, fail) => {
			asks.push({ ask: one, give, fail });
		});
	const kept: { token: string | null } = { token: null };
	const trust = {
		read: () => kept.token,
		write: (token: string) => {
			kept.token = token;
		},
	};
	return { asks, kept, reader: openChanges(ask, trust) };
};

const settle = () => vi.advanceTimersByTimeAsync(0);
const files = (...list: ChangedFile[]): ChangesRead => ({
	kind: "files",
	changes: changesOf(list),
});
const patches = (paths: readonly string[], text = "patch"): ChangesRead => ({
	kind: "patches",
	patches: paths.map((path) => ({ path, patch: `${text} ${path}`, missing: null })),
});
const askedPaths = (ask: ChangesAsk | undefined) =>
	ask?.part.kind === "patches" ? ask.part.paths.map(({ path }) => path) : null;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("reading the list", () => {
	it("keeps what's shown while it reads again, and when that fails", async () => {
		const { asks, reader } = device();
		reader.refresh();
		expect(reader.store.getState()).toMatchObject({ reading: true, shown: null });
		asks[0]!.give(files(file("a.ts")));
		await settle();
		const before = reader.store.getState().shown;
		expect(before).toMatchObject({ kind: "files" });

		reader.refresh();
		expect(reader.store.getState().shown).toBe(before);
		asks[1]!.fail(new Error("git took too long"));
		await settle();
		expect(reader.store.getState()).toMatchObject({
			shown: before,
			reading: false,
			error: "git took too long",
		});

		reader.refresh();
		asks[2]!.give(files(file("a.ts")));
		await settle();
		expect(reader.store.getState().error).toBeNull();
	});

	it("remembers how many files aren't committed while it compares with a branch", async () => {
		const { asks, reader } = device();
		reader.refresh();
		expect(reader.store.getState().uncommitted).toBeNull();
		asks[0]!.give(files(file("a.ts"), file("b.ts")));
		await settle();
		expect(reader.store.getState().uncommitted).toBe(2);
		reader.compare({ kind: "branch", base: null });
		asks[1]!.give(files(file("a.ts"), file("b.ts"), file("c.ts")));
		await settle();
		expect(reader.store.getState().uncommitted).toBe(2);
	});

	it("reads once more after a read that was on its way, however often you ask", async () => {
		const { asks, reader } = device();
		reader.refresh();
		await vi.advanceTimersByTimeAsync(500);
		reader.refresh();
		reader.refresh();
		expect(asks).toHaveLength(1);
		asks[0]!.give(files());
		await settle();
		expect(asks).toHaveLength(2);
		asks[1]!.give(files());
		await settle();
		expect(asks).toHaveLength(2);
	});

	it("takes two asks in the same moment as one", async () => {
		const { asks, reader } = device();
		reader.refresh();
		reader.refresh();
		asks[0]!.give(files());
		await settle();
		expect(asks).toHaveLength(1);
	});

	it("drops an older answer that comes in after a newer one", async () => {
		const { asks, reader } = device();
		reader.refresh();
		reader.compare({ kind: "branch", base: null });
		expect(asks.map(({ ask }) => ask.of.kind)).toEqual(["uncommitted", "branch"]);
		asks[1]!.give(files(file("new.ts")));
		await settle();
		asks[0]!.give(files(file("old.ts")));
		await settle();
		expect(reader.store.getState().shown).toMatchObject({
			changes: { files: [{ path: "new.ts" }] },
		});
		expect(reader.store.getState().shownOf).toEqual({ kind: "branch", base: null });
	});

	it("reads at most every two seconds while files keep changing", async () => {
		const { asks, reader } = device();
		reader.changed();
		expect(asks).toHaveLength(1);
		asks[0]!.give(files());
		await settle();
		reader.changed();
		reader.changed();
		await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
		expect(asks).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(asks).toHaveLength(2);
	});

	it("keeps the files that didn't change as they were, so their rows don't draw again", async () => {
		const { asks, reader } = device();
		reader.refresh();
		asks[0]!.give(files(file("a.ts"), file("b.ts")));
		await settle();
		const first = reader.store.getState().shown;
		reader.refresh();
		asks[1]!.give(files(file("a.ts"), file("b.ts", { stamp: "s2" })));
		await settle();
		const second = reader.store.getState().shown;
		if (first?.kind !== "files" || second?.kind !== "files") throw new Error("no files");
		expect(second.changes.files[0]).toBe(first.changes.files[0]);
		expect(second.changes.files[1]).not.toBe(first.changes.files[1]);
	});

	it("says a device too old, and one with no checkout", async () => {
		const { asks, reader } = device();
		reader.refresh();
		asks[0]!.give(null);
		await settle();
		expect(reader.store.getState().shown).toEqual({ kind: "too_old" });
		reader.refresh();
		asks[1]!.give({ kind: "no_checkout" });
		await settle();
		expect(reader.store.getState().shown).toEqual({ kind: "no_checkout" });
	});

	it("reads on with the token once you agree, and asks again when the settings change", async () => {
		const { asks, kept, reader } = device();
		const needs = (token: string): ChangesRead => ({
			kind: "needs_trust",
			settings: ["filter.lfs.clean = git-lfs clean -- %f"],
			token,
		});
		reader.refresh();
		expect(asks[0]!.ask.trusted).toBeNull();
		asks[0]!.give(needs("t1"));
		await settle();
		expect(asks).toHaveLength(1);
		reader.agree();
		expect(kept.token).toBe("t1");
		expect(asks[1]!.ask.trusted).toBe("t1");
		asks[1]!.give(files());
		await settle();
		reader.refresh();
		asks[2]!.give(needs("t2"));
		await settle();
		expect(reader.store.getState().shown).toMatchObject({ kind: "needs_trust", token: "t2" });
	});

	it("says nothing more once closed", async () => {
		const { asks, reader } = device();
		reader.refresh();
		reader.close();
		asks[0]!.give(files());
		await settle();
		expect(reader.store.getState().shown).toBeNull();
		reader.refresh();
		expect(asks).toHaveLength(1);
	});
});

describe("patchesToAsk", () => {
	const held = (over: Partial<HeldPatch> = {}): HeldPatch => ({
		from: null,
		stamp: "s1",
		against: "h1",
		patch: "p",
		missing: null,
		...over,
	});

	it("asks for the nearest first, at most 50, and for no binary file", () => {
		const all = Array.from({ length: 2_000 }, (_, i) => file(`f${i}`, { binary: i === 1 }));
		const wanted = all
			.slice(0, 80)
			.map(({ path }) => path)
			.reverse();
		const asked = patchesToAsk(changesOf(all), new Map(), wanted);
		expect(asked).toHaveLength(PATCHES_AT_ONCE);
		expect(asked[0]!.path).toBe("f79");
		expect(patchesToAsk(changesOf(all), new Map(), ["f1", "f2"])).toEqual([all[2]]);
	});

	it("asks again once the file, the commit or where it was changed", () => {
		const changes = changesOf([file("a")]);
		const ask = (over: Partial<HeldPatch>) =>
			patchesToAsk(changes, new Map([["a", held(over)]]), ["a"]).length;
		expect(ask({})).toBe(0);
		expect(ask({ stamp: "s0" })).toBe(1);
		expect(ask({ against: "h0" })).toBe(1);
		expect(ask({ from: "b" })).toBe(1);
	});
});

describe("reading patches", () => {
	const listed = async (...list: ChangedFile[]) => {
		const made = device();
		made.reader.refresh();
		made.asks[0]!.give(files(...list));
		await settle();
		return made;
	};

	it("asks for the rest when an answer holds fewer than it asked for", async () => {
		const { asks, reader } = await listed(file("a"), file("b"), file("c"));
		reader.want(["b", "a", "c"]);
		expect(askedPaths(asks[1]!.ask)).toEqual(["b", "a", "c"]);
		asks[1]!.give(patches(["b"]));
		await settle();
		expect(askedPaths(asks[2]!.ask)).toEqual(["a", "c"]);
		asks[2]!.give(patches(["a", "c"]));
		await settle();
		expect(asks).toHaveLength(3);
		expect(reader.store.getState().patches.get("b")?.patch).toBe("patch b");
	});

	it("keeps an old patch on screen until its new one arrives", async () => {
		const { asks, reader } = await listed(file("a"));
		reader.want(["a"]);
		asks[1]!.give(patches(["a"], "old"));
		await settle();
		// The counts are the same, and only the stamp says the file changed.
		reader.refresh();
		asks[2]!.give(files(file("a", { stamp: "s2" })));
		await settle();
		expect(askedPaths(asks[3]!.ask)).toEqual(["a"]);
		expect(reader.store.getState().patches.get("a")?.patch).toBe("old a");
		asks[3]!.give(patches(["a"], "new"));
		await settle();
		expect(reader.store.getState().patches.get("a")?.patch).toBe("new a");
		expect(asks).toHaveLength(4);
	});

	it("drops the patches of another comparison, and an answer that comes after you left it", async () => {
		const { asks, reader } = await listed(file("a"));
		reader.want(["a"]);
		reader.compare({ kind: "branch", base: "origin/dev" });
		asks[1]!.give(patches(["a"], "uncommitted"));
		await settle();
		expect(reader.store.getState().patches.size).toBe(0);
		asks[2]!.give({
			kind: "files",
			changes: changesOf([file("a")], { base: "origin/dev", against: "m1" }),
		});
		await settle();
		expect(asks[3]!.ask).toMatchObject({
			of: { kind: "branch", base: "origin/dev" },
			part: { kind: "patches" },
		});
	});

	it("stops after a failure until the list reads again", async () => {
		const { asks, reader } = await listed(file("a"));
		reader.want(["a"]);
		asks[1]!.fail(new Error("The device isn't connected"));
		await settle();
		reader.want(["a"]);
		expect(asks).toHaveLength(2);
		expect(reader.store.getState().patchError).toBe("The device isn't connected");
		reader.refresh();
		asks[2]!.give(files(file("a")));
		await settle();
		expect(askedPaths(asks[3]!.ask)).toEqual(["a"]);
	});

	it("doesn't ask forever when a device sends none", async () => {
		const { asks, reader } = await listed(file("a"));
		reader.want(["a"]);
		asks[1]!.give({ kind: "patches", patches: [] });
		await settle();
		expect(asks).toHaveLength(2);
		expect(reader.store.getState().patchError).not.toBeNull();
	});

	it("lets go of patches far from the view past its limit", async () => {
		const all = Array.from({ length: KEPT_PATCHES + 60 }, (_, i) => file(`f${i}`));
		const { asks, reader } = await listed(...all);
		for (let at = 0; at < all.length; at += 30) {
			const paths = all.slice(at, at + 30).map(({ path }) => path);
			reader.want(paths);
			asks.at(-1)!.give(patches(paths));
			await settle();
		}
		const { patches: held } = reader.store.getState();
		expect(held.size).toBe(KEPT_PATCHES);
		expect(held.has("f0")).toBe(false);
		expect(held.has(`f${all.length - 1}`)).toBe(true);
	});
});

describe("what the diffs show", () => {
	const paths = Array.from({ length: PATCHES_AT_ONCE + 5 }, (_, i) => `f${i}.ts`);
	const listed = async () => {
		const made = device();
		made.reader.refresh();
		made.asks[0]!.give(files(...paths.map((path) => file(path))));
		await settle();
		return made;
	};

	it("reads every file's patch for find, the ones near the view first", async () => {
		const { asks, reader } = await listed();
		reader.want(["f40.ts"]);
		reader.wantAll(true);
		expect(askedPaths(asks[1]?.ask)).toEqual(["f40.ts"]);
		asks[1]!.give(patches(["f40.ts"]));
		await settle();
		expect(askedPaths(asks[2]?.ask)).toHaveLength(PATCHES_AT_ONCE);
		asks[2]!.give(patches(askedPaths(asks[2]?.ask)!));
		await settle();
		// Once find closes, the rest waits for the view.
		reader.wantAll(false);
		asks[3]!.give(patches(askedPaths(asks[3]?.ask)!));
		await settle();
		expect(asks).toHaveLength(4);
		expect(reader.store.getState().patches.size).toBe(paths.length);
	});

	it("reads the patches again without whitespace, and drops one that comes in late", async () => {
		const { asks, reader } = await listed();
		reader.want(["f0.ts"]);
		reader.ignoreSpace(true);
		asks[1]!.give(patches(["f0.ts"], "spaced"));
		await settle();
		expect(reader.store.getState().patches.size).toBe(0);
		expect(asks[2]?.ask).toMatchObject({ ignore_space: true });
		asks[2]!.give(patches(["f0.ts"], "bare"));
		await settle();
		expect(reader.store.getState().patches.get("f0.ts")?.patch).toBe("bare f0.ts");
		// Nothing is said while it's off, so an older maxd reads the ask as before.
		expect(asks[1]?.ask).not.toHaveProperty("ignore_space");
	});

	it("never shows one commit's patches as another's", async () => {
		const { asks, reader } = await listed();
		reader.want(["f0.ts"]);
		asks[1]!.give(patches(["f0.ts"]));
		await settle();
		reader.compare({ kind: "commit", id: "c1" });
		expect(asks[2]?.ask.of).toEqual({ kind: "commit", id: "c1" });
		// Both start from the same commit, and neither file has a stamp there.
		asks[2]!.give(files(file("f0.ts", { stamp: null })));
		await settle();
		expect(reader.store.getState().patches.size).toBe(0);
		reader.compare({ kind: "commit", id: "c1" });
		expect(asks.filter(({ ask }) => ask.part.kind === "files")).toHaveLength(2);
	});
});
