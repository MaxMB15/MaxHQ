// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's checkout changed, as one Changes view or the header's
// count reads it: the list of files, then the patches of the files near the
// view. A read takes up to 20 seconds on a large repository, so one runs at
// a time, what's shown stays while it does, and an answer to a comparison
// you left is dropped. A patch holds while its file's stamp and the commit
// it's compared with stay the same. After that it shows until its new one
// arrives.

import { createStore, type StoreApi } from "zustand/vanilla";

import type {
	ChangedFile,
	ChangedPath,
	Changes,
	ChangesAsk,
	ChangesOf,
	ChangesRead,
	NoPatch,
} from "../bindings";
import { t } from "../i18n";

/** The most patches one ask names, as maxd takes them. */
export const PATCHES_AT_ONCE = 50;

/** How long after one read a working agent's next change waits for another. */
export const SETTLE_MS = 2_000;

/** How many patches stay in memory. Past this the ones far from the view go. */
export const KEPT_PATCHES = 300;

// Two things that happen together, such as a turn's end and the last file
// it changed, need one read.
const SAME_MOMENT_MS = 100;

/** A patch as it was read, with what it was read against. */
export type HeldPatch = {
	readonly from: string | null;
	readonly stamp: string | null;
	readonly against: string;
	readonly patch: string | null;
	/** Why there's no patch. */
	readonly missing: NoPatch | null;
};

/** The most characters of patches the reader keeps while find reads them all. */
export const MAX_HELD_CHARS = 64_000_000;

/** What the last read found. `too_old` is a device whose maxd can't read changes. */
export type ChangesShown =
	| { readonly kind: "files"; readonly changes: Changes }
	| { readonly kind: "no_checkout" }
	| {
			readonly kind: "needs_trust";
			readonly settings: readonly string[];
			readonly token: string;
	  }
	| { readonly kind: "too_old" };

export type ChangesState = {
	/** The comparison you picked. */
	readonly of: ChangesOf;
	/** The comparison `shown` answers, which is the one before while a new one reads. */
	readonly shownOf: ChangesOf | null;
	readonly shown: ChangesShown | null;
	/** How many files weren't committed when that was last read, or null before. */
	readonly uncommitted: number | null;
	/** Whether the list is being read. */
	readonly reading: boolean;
	/** Why the last read of the list failed. What it showed before stays. */
	readonly error: string | null;
	readonly patches: ReadonlyMap<string, HeldPatch>;
	/** Why the last read of patches failed. */
	readonly patchError: string | null;
	/** The files folded to their names. */
	readonly folded: ReadonlySet<string>;
	/** Whether the patches leave out lines that differ only in whitespace. */
	readonly ignoreSpace: boolean;
};

/** Asks the agent's device, and gives null when its maxd is too old. */
export type AskChanges = (ask: ChangesAsk) => Promise<ChangesRead | null>;

/** The yes to a repository's settings, kept for its checkout. */
export type KeptTrust = {
	readonly read: () => string | null;
	readonly write: (token: string) => void;
};

export type ChangesReader = {
	readonly store: StoreApi<ChangesState>;
	/** Reads the list again. A read on its way is followed by another. */
	readonly refresh: () => void;
	/** Says the files may have changed, which reads at most once every `SETTLE_MS`. */
	readonly changed: () => void;
	/** Compares with something else. */
	readonly compare: (of: ChangesOf) => void;
	/** Says yes to the settings shown, and reads on. */
	readonly agree: () => void;
	/** The files whose patches the view needs, the nearest first. */
	readonly want: (paths: readonly string[]) => void;
	/** Reads every file's patch while it's on, after the ones the view needs, for find. */
	readonly wantAll: (on: boolean) => void;
	/** Leaves whitespace out of the patches, or puts it back, and reads them again. */
	readonly ignoreSpace: (on: boolean) => void;
	/** Folds a file, or unfolds it. */
	readonly fold: (path: string, folded: boolean) => void;
	/** Stops, and drops any answer still to come. */
	readonly close: () => void;
};

/** Whether two comparisons are the same. */
export const sameOf = (a: ChangesOf | null, b: ChangesOf | null): boolean => {
	if (a === b) return true;
	if (a === null || b === null) return false;
	switch (a.kind) {
		case "uncommitted":
			return b.kind === "uncommitted";
		case "branch":
			return b.kind === "branch" && a.base === b.base;
		case "commit":
			return b.kind === "commit" && a.id === b.id;
	}
};

/** Whether `held` is still the patch of `file` compared with `against`. */
export const isCurrent = (
	held: Pick<HeldPatch, "from" | "stamp" | "against"> | undefined,
	file: ChangedFile,
	against: string
): boolean =>
	held !== undefined &&
	held.stamp === file.stamp &&
	held.against === against &&
	held.from === file.from;

/**
 * The patches to ask for next: the wanted files whose patch isn't here or
 * is old, the nearest first. A file git calls binary has none to ask for.
 */
export const patchesToAsk = (
	changes: Changes,
	held: ReadonlyMap<string, HeldPatch>,
	wanted: readonly string[]
): ChangedFile[] => {
	if (wanted.length === 0) return [];
	const near = new Set(wanted);
	const files = new Map(
		changes.files.flatMap((file) => (near.has(file.path) ? [[file.path, file] as const] : []))
	);
	return wanted
		.flatMap((path) => files.get(path) ?? [])
		.filter((file) => !file.binary && !isCurrent(held.get(file.path), file, changes.against))
		.slice(0, PATCHES_AT_ONCE);
};

const sameFile = (a: ChangedFile, b: ChangedFile): boolean =>
	a.path === b.path &&
	a.from === b.from &&
	a.status === b.status &&
	a.additions === b.additions &&
	a.deletions === b.deletions &&
	a.binary === b.binary &&
	a.untracked === b.untracked &&
	a.conflict === b.conflict &&
	a.stamp === b.stamp;

// `next` with every file that didn't change as the object it was before, so
// a view draws only the rows that did.
const reusing = (before: Changes | null, next: Changes): Changes => {
	if (!before) return next;
	const was = new Map(before.files.map((file) => [file.path, file]));
	const files = next.files.map((file) => {
		const old = was.get(file.path);
		return old && sameFile(old, file) ? old : file;
	});
	const same =
		files.length === before.files.length && files.every((file, i) => file === before.files[i]);
	return { ...next, files: same ? before.files : files };
};

// The patches still worth keeping: those of files that are listed, and past
// the limit only the ones read last or near the view.
const kept = (
	patches: ReadonlyMap<string, HeldPatch>,
	changes: Changes,
	wanted: readonly string[]
): ReadonlyMap<string, HeldPatch> => {
	const listed = new Set(changes.files.map((file) => file.path));
	const near = new Set(wanted);
	const entries = [...patches].filter(([path]) => listed.has(path));
	let spare = entries.length - KEPT_PATCHES;
	const left = entries.filter(([path]) => {
		if (spare <= 0 || near.has(path)) return true;
		spare--;
		return false;
	});
	return left.length === patches.size ? patches : new Map(left);
};

/** How many characters of patches are held. */
export const heldChars = (patches: ReadonlyMap<string, HeldPatch>): number => {
	let chars = 0;
	for (const { patch } of patches.values()) chars += patch?.length ?? 0;
	return chars;
};

const pathsOf = (changes: Changes): string[] => changes.files.map((file) => file.path);

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const UNCOMMITTED: ChangesOf = { kind: "uncommitted" };

/** Reads an agent's changes through `ask`, starting on the first `refresh`. */
export const openChanges = (
	ask: AskChanges,
	trust: KeptTrust,
	now: () => number = Date.now
): ChangesReader => {
	const store = createStore<ChangesState>(() => ({
		of: UNCOMMITTED,
		shownOf: null,
		shown: null,
		uncommitted: null,
		reading: false,
		error: null,
		patches: new Map(),
		patchError: null,
		folded: new Set(),
		ignoreSpace: false,
	}));
	let closed = false;
	// Goes up with each read of the list that replaces the one before, so an
	// older answer that comes in late is known and dropped.
	let turn = 0;
	let startedAt = Number.NEGATIVE_INFINITY;
	let again = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let wanted: readonly string[] = [];
	let everything = false;
	let readingPatches = false;

	// The patches to keep for these changes: find needs them all while it's open.
	const keep = (patches: ReadonlyMap<string, HeldPatch>, changes: Changes) =>
		kept(patches, changes, everything ? pathsOf(changes) : wanted);

	const stopTimer = () => {
		if (timer !== null) clearTimeout(timer);
		timer = null;
	};

	const start = () => {
		stopTimer();
		again = false;
		startedAt = now();
		const mine = ++turn;
		const { of } = store.getState();
		store.setState({ reading: true });
		const done = (state: Partial<ChangesState>) => {
			if (closed || mine !== turn) return;
			store.setState({ ...state, reading: false });
			if (again) start();
			pump();
		};
		ask({ of, part: { kind: "files" }, trusted: trust.read() }).then(
			(read) => {
				if (closed || mine !== turn) return;
				done(landed(read, of));
			},
			(error: unknown) => done({ error: messageOf(error) })
		);
	};

	const landed = (read: ChangesRead | null, of: ChangesOf): Partial<ChangesState> => {
		const ok = { error: null, patchError: null, shownOf: of };
		if (read === null) return { ...ok, shown: { kind: "too_old" } };
		if (read.kind !== "files") {
			// Patches never answer an ask for the list.
			if (read.kind === "patches") return { ...ok, shown: null };
			return { ...ok, shown: read };
		}
		const { shown, shownOf, patches } = store.getState();
		const before = shown?.kind === "files" ? shown.changes : null;
		const changes = reusing(before, read.changes);
		// Another comparison's patches aren't an older version of these. A
		// commit's never are, even when both sides start from the same one.
		const other =
			!sameOf(shownOf, of) &&
			(of.kind === "commit" ||
				shownOf?.kind === "commit" ||
				before?.against !== changes.against);
		return {
			...ok,
			shown: { kind: "files", changes },
			...(of.kind === "uncommitted" ? { uncommitted: changes.files_total } : {}),
			patches: other ? new Map() : keep(patches, changes),
		};
	};

	const pump = () => {
		const { of, shownOf, shown, patches, patchError, ignoreSpace } = store.getState();
		if (closed || readingPatches || patchError !== null) return;
		if (shown?.kind !== "files" || !sameOf(of, shownOf)) return;
		const { changes } = shown;
		let files = patchesToAsk(changes, patches, wanted);
		if (files.length === 0 && everything && heldChars(patches) < MAX_HELD_CHARS)
			files = patchesToAsk(changes, patches, pathsOf(changes));
		if (files.length === 0) return;
		readingPatches = true;
		const paths = files.map(({ path, from }): ChangedPath => ({ path, from }));
		const done = (state: Partial<ChangesState>) => {
			readingPatches = false;
			if (closed) return;
			// Patches of a comparison you left would only be dropped again.
			const now = store.getState();
			if (sameOf(now.of, of) && now.ignoreSpace === ignoreSpace) store.setState(state);
			pump();
		};
		ask({
			of,
			part: { kind: "patches", paths },
			trusted: trust.read(),
			...(ignoreSpace ? { ignore_space: true } : {}),
		}).then(
			(read) => {
				if (read === null) return done({ shown: { kind: "too_old" } });
				if (read.kind === "needs_trust" || read.kind === "no_checkout")
					return done({ shown: read });
				if (read.kind !== "patches" || read.patches.length === 0)
					return done({ patchError: t("The device sent no diffs.") });
				const asked = new Map(files.map((file) => [file.path, file]));
				const next = new Map(store.getState().patches);
				for (const { path, patch, missing } of read.patches) {
					const file = asked.get(path);
					if (!file) continue;
					// Set again so the ones read last are the last to go.
					next.delete(path);
					next.set(path, {
						from: file.from,
						stamp: file.stamp,
						against: changes.against,
						patch,
						missing,
					});
				}
				const { shown } = store.getState();
				const listed = shown?.kind === "files" ? shown.changes : changes;
				done({ patches: keep(next, listed) });
			},
			(error: unknown) => done({ patchError: messageOf(error) })
		);
	};

	const refresh = () => {
		if (closed) return;
		if (!store.getState().reading) return start();
		if (now() - startedAt > SAME_MOMENT_MS) again = true;
	};

	return {
		store,
		refresh,
		changed: () => {
			if (closed || timer !== null) return;
			const wait = startedAt + SETTLE_MS - now();
			if (wait <= 0) return refresh();
			timer = setTimeout(() => {
				timer = null;
				refresh();
			}, wait);
		},
		compare: (of) => {
			if (closed || sameOf(of, store.getState().of)) return;
			store.setState({ of });
			start();
		},
		agree: () => {
			const { shown } = store.getState();
			if (closed || shown?.kind !== "needs_trust") return;
			trust.write(shown.token);
			start();
		},
		want: (paths) => {
			wanted = paths;
			pump();
		},
		wantAll: (on) => {
			everything = on;
			pump();
		},
		ignoreSpace: (on) => {
			if (closed || store.getState().ignoreSpace === on) return;
			store.setState({ ignoreSpace: on, patches: new Map(), patchError: null });
			pump();
		},
		fold: (path, fold) => {
			const { folded } = store.getState();
			if (folded.has(path) === fold) return;
			const next = new Set(folded);
			if (fold) next.add(path);
			else next.delete(path);
			store.setState({ folded: next });
		},
		close: () => {
			closed = true;
			stopTimer();
		},
	};
};
