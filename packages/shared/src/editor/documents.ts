// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files open in the editor, by path, for one checkout. Each has one
// document however many panes show it. The text you type lives in a buffer
// the editor brings, and here is the rest: the text on disk it started from,
// whether it differs, and what a save and a change on disk do.
//
// An agent edits the same files. A change of its goes into a buffer at once,
// as edits to the lines it touched. When you have unsaved changes, it still
// does while the two touch other lines. When they touch the same ones, the
// document says so and nothing is written until you pick: your text or the
// one on disk. So neither side is ever lost without a word.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { AgentId, ChangedOnDisk, FileFacts, FilesWhy, HeldFile, LineEdit } from "../bindings";
import { t } from "../i18n";
import { type CheckoutFiles, FilesRefused } from "./files";
import { editsBetween, editsOnTop } from "./lines";
import { isUnder } from "./paths";

/** The text of an open file in the editor. */
export type TextBuffer = {
	/** The text now, with every line ending as `\n`. */
	readonly text: () => string;
	/** Stands for the state of the text. An undo back to a state gives its number again. */
	readonly state: () => number;
	/** Makes edits that aren't yours, keeping the cursor and the scroll, and one undo step for them. */
	readonly apply: (edits: readonly LineEdit[]) => void;
	/** Calls `changed` after each change, yours or not. Returns a call that stops. */
	readonly watch: (changed: () => void) => () => void;
	readonly dispose: () => void;
};

/** Makes the buffer of a file that was read. */
export type MakeBuffer = (path: string, text: string) => TextBuffer;

/** What was changed on disk by someone else and is in the buffer now. */
export type TakenIn = {
	/** The lines, counted from 0, as edits to the text before them. */
	readonly edits: readonly LineEdit[];
	readonly by: AgentId | null;
	/** Counts up, so the same lines twice show twice. */
	readonly count: number;
};

/** An open file. */
export type OpenDocument = {
	readonly path: string;
	readonly state:
		| { readonly kind: "reading"; readonly read: number; readonly total: number }
		| { readonly kind: "ready" }
		/** It didn't open. A `secret` one opens once you say so. */
		| {
				readonly kind: "refused";
				readonly why: FilesWhy | "too_old" | null;
				readonly reason: string;
		  };
	/** The file on disk that the buffer started from. None for a new one, and until it's read. */
	readonly facts: FileFacts | null;
	readonly buffer: TextBuffer | null;
	/** Whether the buffer has changes that aren't saved. */
	readonly dirty: boolean;
	readonly saving: boolean;
	/**
	 * Set while the file on disk has changes on the lines you changed too.
	 * `disk` is its text now, or null when it's gone.
	 */
	readonly conflict: {
		readonly disk: string | null;
		readonly facts: FileFacts | null;
		readonly by: AgentId | null;
	} | null;
	/** Why the last save didn't work. */
	readonly failure: string | null;
	/** The last change on disk that went into the buffer. */
	readonly takenIn: TakenIn | null;
};

export type Documents = {
	readonly store: StoreApi<{ readonly open: ReadonlyMap<string, OpenDocument> }>;
	/** Opens a file, or does nothing when it's open. `secret` shows one that may hold a secret. */
	readonly open: (path: string, secret?: boolean) => Promise<void>;
	/** Forgets a file, with any unsaved changes. Ask first when it's dirty. */
	readonly close: (path: string) => void;
	/** Saves a file. Gives whether it's on disk as you see it. */
	readonly save: (path: string) => Promise<boolean>;
	/** Saves every file with changes. Gives the ones that didn't save. */
	readonly saveAll: () => Promise<string[]>;
	/** Drops your changes, and any conflict, for what's on disk. */
	readonly revert: (path: string) => Promise<void>;
	/** Ends a conflict with your text, which stays unsaved until you save it. */
	readonly keepMine: (path: string) => void;
	/** A file or folder has another name. Open files under it go along. */
	readonly renamed: (from: string, to: string) => void;
	/** What a watch says is open. */
	readonly held: () => HeldFile[];
	/** Takes in what a watch says changed. */
	readonly changed: (files: readonly ChangedOnDisk[]) => Promise<void>;
	/**
	 * The files are in another folder from now on. What's open is of the one
	 * before: a file you didn't change is read again, and one you did is
	 * another file there, so it waits for you.
	 */
	readonly moved: () => void;
	readonly dispose: () => void;
};

/** What's kept of an open file besides what's shown. */
type Kept = {
	/** The text on disk that the buffer started from. */
	base: string;
	/** The buffer's state when it was last the same as `base`, or null when it never was. */
	clean: number | null;
	secret: boolean;
	/** Which folder the buffer started from, by when it was opened. */
	folder: number;
	/** The same for what a conflict shows. */
	seen: number;
	unwatch: () => void;
	/** One save or read at a time. */
	turn: Promise<unknown>;
};

const say = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The open files of the checkout `files` reaches. */
export const createDocuments = (files: CheckoutFiles, make: MakeBuffer): Documents => {
	const store = createStore<{ readonly open: ReadonlyMap<string, OpenDocument> }>(() => ({
		open: new Map(),
	}));
	const kept = new Map<string, Kept>();
	// Counts the folders the files have been in.
	let folder = 0;
	const get = (path: string) => store.getState().open.get(path);
	const put = (path: string, change: Partial<OpenDocument>) => {
		const doc = get(path);
		if (doc)
			store.setState(({ open }) => ({
				open: new Map(open).set(path, { ...doc, ...change }),
			}));
	};

	const look = (path: string) => {
		const doc = get(path);
		const own = kept.get(path);
		if (!doc?.buffer || !own) return;
		const dirty = doc.buffer.state() !== own.clean;
		if (dirty !== doc.dirty) put(path, { dirty });
	};

	// Runs after whatever the file is in the middle of, unless it closed.
	const inTurn = <T>(path: string, run: (own: Kept) => Promise<T>): Promise<T | undefined> => {
		const own = kept.get(path);
		if (!own) return Promise.resolve(undefined);
		const next = own.turn.then(() => (pathOf(own) === null ? undefined : run(own)));
		own.turn = next.catch(() => undefined);
		return next;
	};
	// A rename can come between two steps, so a step asks where the file is.
	const pathOf = (own: Kept): string | null => {
		for (const [path, one] of kept) if (one === own) return path;
		return null;
	};

	const putOn = (own: Kept, change: Partial<OpenDocument>) => {
		const path = pathOf(own);
		if (path !== null) put(path, change);
	};

	const fill = (path: string, own: Kept, text: string, facts: FileFacts | null) => {
		const buffer = make(path, text);
		own.base = text;
		own.clean = buffer.state();
		own.unwatch = buffer.watch(() => {
			const at = pathOf(own);
			if (at !== null) look(at);
		});
		put(path, { state: { kind: "ready" }, buffer, facts, dirty: false });
	};

	// What's on disk now is what the buffer starts from.
	const startFrom = (path: string, own: Kept, text: string, facts: FileFacts, same: boolean) => {
		own.folder = folder;
		own.base = text;
		if (same) own.clean = get(path)?.buffer?.state() ?? null;
		// A state that was clean isn't anymore, since the disk moved on.
		else own.clean = null;
		put(path, { facts, conflict: null });
		look(path);
	};

	const takeIn = async (own: Kept, by: AgentId | null) => {
		const from = folder;
		let disk: { readonly text: string; readonly facts: FileFacts } | null = null;
		try {
			disk = await files.read(pathOf(own)!, { secret: own.secret });
		} catch (error) {
			if (!(error instanceof FilesRefused && error.why === "missing")) throw error;
		}
		const path = pathOf(own);
		const doc = path === null ? undefined : get(path);
		// What was read of the folder before says nothing about this one.
		if (path === null || !doc?.buffer || from !== folder) return;
		own.seen = folder;
		if (!disk) {
			put(path, { conflict: { disk: null, facts: null, by } });
			return;
		}
		const { text, facts } = disk;
		const now = doc.buffer.text();
		if (text === now) return startFrom(path, own, text, facts, true);
		const theirs = editsBetween(own.base, text);
		const mine = doc.dirty ? editsBetween(own.base, now) : [];
		// Yours were made to another file, so they never go on top by themselves.
		const edits = own.folder !== folder && doc.dirty ? null : editsOnTop(theirs, mine);
		if (!edits) {
			put(path, { conflict: { disk: text, facts, by } });
			return;
		}
		if (edits.length > 0) doc.buffer.apply(edits);
		startFrom(path, own, text, facts, mine.length === 0);
		if (edits.length > 0)
			put(path, { takenIn: { edits, by, count: (doc.takenIn?.count ?? 0) + 1 } });
	};

	const saveNow = async (own: Kept): Promise<boolean> => {
		const path = pathOf(own)!;
		const doc = get(path);
		if (!doc?.buffer || doc.conflict) return false;
		const text = doc.buffer.text();
		const state = doc.buffer.state();
		if (!doc.dirty && doc.facts) return true;
		putOn(own, { saving: true, failure: null });
		try {
			if (own.folder !== folder) {
				await takeIn(own, null);
				return get(pathOf(own) ?? path)?.dirty === false;
			}
			const base = doc.facts?.version ?? null;
			const facts = await files.write(path, base, editsBetween(own.base, text));
			own.base = text;
			own.clean = state;
			putOn(own, { facts });
			look(pathOf(own) ?? path);
			return true;
		} catch (error) {
			const why = error instanceof FilesRefused ? error.why : null;
			if (why !== "changed" && why !== "exists") {
				putOn(own, { failure: say(error) });
				return false;
			}
			// Someone was first. It goes in, or shows as a conflict.
			await takeIn(own, null);
			if (!get(pathOf(own) ?? path)?.conflict)
				putOn(own, {
					failure: t(
						"The file changed as you saved it. Both changes are here. Save again."
					),
				});
			return false;
		} finally {
			putOn(own, { saving: false });
		}
	};

	const documents: Documents = {
		store,
		open: async (path, secret = false) => {
			const there = get(path);
			if (there && !(there.state.kind === "refused")) return;
			const own: Kept = {
				base: "",
				clean: null,
				secret,
				folder,
				seen: folder,
				unwatch: () => {},
				turn: Promise.resolve(),
			};
			kept.set(path, own);
			store.setState(({ open }) => ({
				open: new Map(open).set(path, {
					path,
					state: { kind: "reading", read: 0, total: 0 },
					facts: null,
					buffer: null,
					dirty: false,
					saving: false,
					conflict: null,
					failure: null,
					takenIn: null,
				}),
			}));
			await inTurn(path, async () => {
				try {
					const { text, facts } = await files.read(path, {
						secret,
						onProgress: (read, total) =>
							kept.get(path) === own &&
							put(path, { state: { kind: "reading", read, total } }),
					});
					if (kept.get(path) === own) fill(path, own, text, facts);
				} catch (error) {
					const why = error instanceof FilesRefused ? error.why : null;
					if (kept.get(path) === own)
						put(path, { state: { kind: "refused", why, reason: say(error) } });
				}
			});
		},
		close: (path) => {
			kept.get(path)?.unwatch();
			kept.delete(path);
			get(path)?.buffer?.dispose();
			store.setState(({ open }) => {
				const next = new Map(open);
				next.delete(path);
				return { open: next };
			});
		},
		save: async (path) => (await inTurn(path, saveNow)) ?? false,
		saveAll: async () => {
			const dirty = [...store.getState().open.values()].filter((doc) => doc.dirty);
			const saved = await Promise.all(dirty.map((doc) => documents.save(doc.path)));
			return dirty.filter((_, i) => !saved[i]).map((doc) => doc.path);
		},
		revert: async (path) =>
			void (await inTurn(path, async (own) => {
				const from = folder;
				const { text, facts } = await files.read(path, { secret: own.secret });
				const buffer = get(path)?.buffer;
				if (!buffer || from !== folder) return;
				buffer.apply(editsBetween(buffer.text(), text));
				startFrom(path, own, text, facts, true);
				put(path, { failure: null });
			})),
		keepMine: (path) => {
			const doc = get(path);
			const own = kept.get(path);
			if (!doc?.conflict || !own) return;
			own.folder = own.seen;
			own.base = doc.conflict.disk ?? "";
			own.clean = null;
			put(path, { facts: doc.conflict.facts, conflict: null });
			look(path);
		},
		renamed: (from, to) => {
			const moved = [...store.getState().open.values()].filter((doc) =>
				isUnder(doc.path, from)
			);
			if (moved.length === 0) return;
			const next = new Map(store.getState().open);
			for (const doc of moved) {
				const path = to + doc.path.slice(from.length);
				const own = kept.get(doc.path)!;
				kept.delete(doc.path);
				kept.set(path, own);
				next.delete(doc.path);
				next.set(path, { ...doc, path, facts: doc.facts && { ...doc.facts, path } });
			}
			store.setState({ open: next });
		},
		held: () =>
			[...store.getState().open.values()].flatMap((doc) =>
				doc.state.kind !== "ready"
					? []
					: [
							{
								path: doc.path,
								version: doc.conflict
									? (doc.conflict.facts?.version ?? null)
									: (doc.facts?.version ?? null),
							},
						]
			),
		changed: async (changes) => {
			await Promise.all(
				changes.map((change) =>
					inTurn(change.path, async (own) => {
						const doc = get(change.path);
						// A save of yours that the watch saw too.
						if (doc?.facts?.version === change.version && !doc.conflict) return;
						await takeIn(own, change.by);
					}).catch(() => {
						// It's read again with the watch's next answer.
					})
				)
			);
		},
		moved: () => {
			folder += 1;
			for (const path of kept.keys())
				inTurn(path, async (own) => {
					const doc = get(pathOf(own)!);
					if (doc?.buffer && !doc.dirty) await takeIn(own, null);
				}).catch(() => {
					// A save or the watch comes back to it.
				});
		},
		dispose: () => {
			for (const path of [...kept.keys()]) documents.close(path);
		},
	};
	return documents;
};
