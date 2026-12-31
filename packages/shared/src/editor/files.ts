// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files of a checkout for the editor. A data source has one call,
// `files`, which sends one ask to the checkout's device. Everything the
// editor does goes through `checkoutFiles`, which puts a long file together
// from its parts, keeps a watch going and gathers what a search finds. It's
// the same over the backend and over the sample data.

import {
	type ChangedOnDisk,
	EDITOR_SINCE,
	type DeviceId,
	type FileFacts,
	type FileMark,
	type FilesAnswer,
	type FilesAsk,
	type FilesAt,
	type FileSide,
	type FilesRoot,
	type FilesWhy,
	type FolderFiles,
	type FoundFile,
	type HeldFile,
	type HeldFolder,
	type LineEdit,
	MAX_FILE_PART,
	MAX_LISTED_FOLDERS,
	MAX_SEARCH_LINES,
	MAX_WATCHED,
	type PathMatch,
	type TextQuery,
} from "../bindings";
import { type Ask, orThrow, type Result } from "../data/request-source";
import { t } from "../i18n";
import { newUuid } from "../lib/uuid";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** The file calls of a data source. */
export type FileCalls = {
	/**
	 * Sends one ask about the files at `at` to their device. Each but `open`
	 * names the top folder it's about, and is refused once the files are in
	 * another. Null when the device's maxd is too old to open files.
	 */
	readonly files: (
		at: FilesAt,
		top: string | null,
		ask: FilesAsk
	) => Promise<Result<FilesAnswer | null>>;
};

/** The file calls, each one request over `ask`. */
export const fileCalls = (ask: Ask): FileCalls => ({
	files: (at, top, what) => ask({ kind: "files", at, top, ask: what }),
});

/** Whether a device's `maxd` opens files for the editor. */
export const opensFiles = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= EDITOR_SINCE;
};

/** An ask the device refused. `why` is for code, and the message for you. */
export class FilesRefused extends Error {
	constructor(
		readonly why: FilesWhy | "too_old",
		reason: string
	) {
		super(reason);
		this.name = "FilesRefused";
	}
}

/** A file's text, with every line ending as `\n`. */
export type FileText = { readonly facts: FileFacts; readonly text: string };

/** How to read a file. */
export type ReadOptions = {
	/** The text of the last commit in place of the one on disk. */
	readonly side?: FileSide;
	/** Shows one that looks like it holds a secret, once you said so. */
	readonly secret?: boolean;
	/** Hears how much of a long file is here. */
	readonly onProgress?: (read: number, total: number) => void;
};

/** Which files differ from the last commit, or the settings to agree to first. */
export type Marks =
	| {
			readonly kind: "marks";
			readonly marks: readonly FileMark[];
			readonly truncated: boolean;
			readonly stamp: string;
	  }
	| {
			readonly kind: "needs_trust";
			readonly settings: readonly string[];
			readonly token: string;
	  };

/** What an open editor shows, as it has it. */
export type Held = {
	readonly folders: readonly HeldFolder[];
	readonly files: readonly HeldFile[];
	/** The marks' stamp, or null to leave git out. */
	readonly marks: string | null;
};

/** What changed on disk. */
export type DiskChange = {
	readonly folders: readonly string[];
	readonly files: readonly ChangedOnDisk[];
	readonly marks: boolean;
};

/** A watch that goes on until it's stopped. */
export type FileWatch = {
	/** Says that what's held is another set, such as after a folder opened. */
	readonly held: () => void;
	readonly stop: () => void;
};

/** What a search has found so far. */
export type Found = {
	/** The files, by path. */
	readonly files: readonly FoundFile[];
	readonly lines: number;
	readonly done: boolean;
	/** Whether there are more lines than it gives. */
	readonly truncated: boolean;
	/** How many files it left out because they look like they hold a secret. */
	readonly secrets: number;
	/** Why it stopped short. */
	readonly failure: string | null;
};

/** The files of one checkout. Each call throws [FilesRefused] when the device says no. */
export type CheckoutFiles = {
	/** Says where the files are, and has every later call be about that folder. */
	readonly open: () => Promise<FilesRoot>;
	/** What the folders hold, one for each, in the order asked. */
	readonly list: (folders: readonly string[]) => Promise<FolderFiles[]>;
	/** The files whose names match, best first. */
	readonly find: (query: string) => Promise<PathMatch[]>;
	readonly read: (path: string, options?: ReadOptions) => Promise<FileText>;
	/** Changes lines of the version `base`, or makes a file when it's null. */
	readonly write: (
		path: string,
		base: string | null,
		edits: readonly LineEdit[]
	) => Promise<FileFacts>;
	readonly makeFolder: (path: string) => Promise<void>;
	readonly rename: (from: string, to: string) => Promise<void>;
	/** Deletes files and folders, and gives what `undelete` takes. */
	readonly remove: (paths: readonly string[]) => Promise<string>;
	readonly undelete: (undo: string) => Promise<void>;
	readonly marks: (trusted: string | null) => Promise<Marks>;
	/**
	 * Calls `changed` when something isn't as `held` says. It asks again once
	 * that's done, so `changed` reads what changed before it ends.
	 */
	readonly watch: (held: () => Held, changed: (change: DiskChange) => Promise<void>) => FileWatch;
	/** Looks for text, calling `found` with all it has each time there's more. Returns a call that stops it. */
	readonly search: (query: TextQuery, found: (found: Found) => void) => () => void;
};

type Kind = FilesAnswer["kind"];
type AnswerOf<K extends Kind> = Extract<FilesAnswer, { kind: K }>;

// How many parts of a file are asked for at once.
const PARTS_AT_ONCE = 4;
// How often a read starts over when the file changes under it.
const READ_TRIES = 4;
// How often a delete that takes long is asked about.
const DELETE_TRIES = 6;
// The waits after a watch that failed, or that says the same again.
const WAIT_LEAST_MS = 500;
const WAIT_MOST_MS = 30_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const byPath = (a: FoundFile, b: FoundFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * The files at `at`, over a data source. `moved` hears once that they're in
 * another folder than the one that was opened. Nothing goes to the device from
 * then on until `open` says which.
 */
export const checkoutFiles = (
	source: FileCalls,
	at: FilesAt,
	moved: (reason: string) => void = () => {}
): CheckoutFiles => {
	let root: Promise<FilesRoot> | null = null;
	let gone: FilesRefused | null = null;
	const open = (): Promise<FilesRoot> => {
		const now = send(null, { kind: "open" }, "opened").then((said) => {
			gone = null;
			return said.root;
		});
		root = now;
		// The next call asks again.
		now.catch(() => {
			if (root === now) root = null;
		});
		return now;
	};
	const ask = async <K extends Kind>(what: FilesAsk, ...kinds: K[]): Promise<AnswerOf<K>> => {
		if (gone) throw gone;
		const about = (root ??= open());
		const { path } = await about;
		if (gone) throw gone;
		try {
			return await send(path, what, ...kinds);
		} catch (error) {
			if (error instanceof FilesRefused && error.why === "moved" && root === about && !gone) {
				gone = new FilesRefused(
					"moved",
					t(
						"These files are in another folder now. Nothing is saved there until you choose Try again in the Explorer."
					)
				);
				moved(gone.message);
			}
			throw gone ?? error;
		}
	};
	const send = async <K extends Kind>(
		top: string | null,
		what: FilesAsk,
		...kinds: K[]
	): Promise<AnswerOf<K>> => {
		const answer = orThrow(await source.files(at, top, what));
		if (!answer)
			throw new FilesRefused(
				"too_old",
				t("Update maxd on this device to open files in MaxHQ.")
			);
		if (answer.kind === "refused") throw new FilesRefused(answer.why, answer.reason);
		if (!(kinds as Kind[]).includes(answer.kind))
			throw new Error(`A ${what.kind} ask came back as ${answer.kind}`);
		return answer as AnswerOf<K>;
	};
	const done = async (what: FilesAsk): Promise<void> => void (await ask(what, "done"));

	const readOnce = async (path: string, options: ReadOptions): Promise<FileText> => {
		const { side = "disk", secret = false, onProgress } = options;
		const partAt = async (from: number, version: string | null) =>
			(await ask({ kind: "read", path, side, from, version, secret }, "read")).part;
		const first = await partAt(0, null);
		if (first.next === null) return { facts: first.facts, text: first.text };
		const { version } = first.facts;
		const texts = [first.text];
		const starts: number[] = [];
		for (let from = first.next; from < first.total; from += MAX_FILE_PART) starts.push(from);
		let read = first.next;
		onProgress?.(read, first.total);
		let next = 0;
		const work = async () => {
			for (let i = next++; i < starts.length; i = next++) {
				texts[i + 1] = (await partAt(starts[i]!, version)).text;
				read = Math.min(first.total, read + MAX_FILE_PART);
				onProgress?.(read, first.total);
			}
		};
		await Promise.all(Array.from({ length: PARTS_AT_ONCE }, work));
		return { facts: first.facts, text: texts.join("") };
	};

	return {
		open,
		list: async (folders) => {
			const out: FolderFiles[] = [];
			while (out.length < folders.length) {
				const some = folders.slice(out.length, out.length + MAX_LISTED_FOLDERS);
				const listed = (await ask({ kind: "list", folders: some }, "listed")).folders;
				if (listed.length === 0) throw new Error("A list ask came back empty");
				out.push(...listed);
			}
			return out;
		},
		find: async (query) => (await ask({ kind: "find", query }, "matches")).matches,
		read: async (path, options = {}) => {
			for (let tries = 1; ; tries += 1) {
				try {
					return await readOnce(path, options);
				} catch (error) {
					const changed = error instanceof FilesRefused && error.why === "changed";
					if (!changed || tries === READ_TRIES) throw error;
				}
			}
		},
		write: async (path, base, edits) =>
			(await ask({ kind: "write", path, base, edits: [...edits] }, "written")).facts,
		makeFolder: (path) => done({ kind: "make_folder", path }),
		rename: (from, to) => done({ kind: "rename", from, to }),
		remove: async (paths) => {
			const undo = newUuid();
			for (let tries = 1; ; tries += 1) {
				try {
					await done({ kind: "delete", paths: [...paths], undo });
					return undo;
				} catch (error) {
					// A large one goes on after the wait for it, and asking for the
					// same one again hears how it went.
					const slow = error instanceof FilesRefused && error.why === "unreachable";
					if (!slow || tries === DELETE_TRIES) throw error;
					await wait(WAIT_LEAST_MS);
				}
			}
		},
		undelete: (undo) => done({ kind: "undelete", undo }),
		marks: (trusted) => ask({ kind: "marks", trusted }, "marks", "needs_trust"),

		watch: (held, changed) => {
			const watch = newUuid();
			// Each new set of what's held starts a round, which ends the one before.
			let round = 0;
			const send = (now: Held) =>
				ask(
					{
						kind: "watch",
						watch,
						folders: now.folders.slice(0, MAX_WATCHED),
						files: now.files.slice(0, MAX_WATCHED),
						marks: now.marks,
					},
					"changed"
				);
			const run = async (mine: number) => {
				let pause = 0;
				while (mine === round) {
					let stuck = false;
					try {
						const before = held();
						if (before.folders.length === 0 && before.files.length === 0) return;
						const { folders, files, marks } = await send(before);
						if (mine !== round) return;
						if (folders.length > 0 || files.length > 0 || marks) {
							await changed({ folders, files, marks });
							// Nothing was taken in, so the next ask says the same.
							stuck = JSON.stringify(held()) === JSON.stringify(before);
						}
					} catch (error) {
						// Opening the files again starts it over.
						const over = ["too_old", "moved"];
						if (error instanceof FilesRefused && over.includes(error.why)) return;
						stuck = true;
					}
					pause = stuck ? Math.min(WAIT_MOST_MS, Math.max(WAIT_LEAST_MS, pause * 2)) : 0;
					if (stuck) await wait(pause);
				}
			};
			const again = () => void run((round += 1));
			again();
			return {
				held: again,
				stop: () => {
					round += 1;
					void send({ folders: [], files: [], marks: null }).catch(() => {});
				},
			};
		},

		search: (query, found) => {
			const search = newUuid();
			let on = true;
			let all: Found = {
				files: [],
				lines: 0,
				done: false,
				truncated: false,
				secrets: 0,
				failure: null,
			};
			const tell = (more: Partial<Found>) => found((all = { ...all, ...more }));
			const end = () => void ask({ kind: "stop_search", search }, "done").catch(() => {});
			const run = async () => {
				while (on && !all.done) {
					const more = await ask({ kind: "search", search, query }, "found");
					if (!on) return;
					// A container could go on for ever, so this counts too.
					let { lines } = all;
					const fits = more.files.filter((one) => {
						const room = one.lines.length > 0 && lines < MAX_SEARCH_LINES;
						if (room) lines += one.lines.length;
						return room;
					});
					const over = !more.done && lines >= MAX_SEARCH_LINES;
					tell({
						files: fits.length > 0 ? [...all.files, ...fits].sort(byPath) : all.files,
						lines,
						done: more.done || over,
						truncated: more.truncated || over,
						secrets: more.secrets,
					});
					if (over) return end();
					// An answer with nothing comes after a wait, or from one that spins.
					if (more.files.length === 0 && !more.done) await wait(WAIT_LEAST_MS);
				}
			};
			run().catch((error: unknown) => {
				if (on)
					tell({
						done: true,
						failure: error instanceof Error ? error.message : String(error),
					});
			});
			return () => {
				if (!on) return;
				on = false;
				if (!all.done) end();
			};
		},
	};
};
