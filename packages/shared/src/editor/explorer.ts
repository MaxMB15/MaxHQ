// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Explorer's tree: the folders that are open with what they hold, and
// which files differ from the last commit. A folder is read the first time
// it opens and kept fresh while it's open, so a repository of any size
// costs only what you look at.

import { createStore, type StoreApi } from "zustand/vanilla";

import type {
	FileEntry,
	FileMark,
	FilesRoot,
	FolderFiles,
	HeldFolder,
	MarkKind,
} from "../bindings";
import type { CheckoutFiles, DiskChange } from "./files";
import { foldersAround, inFolder, isUnder } from "./paths";

/** What the Explorer has. */
export type ExplorerState = {
	/** Where the files are, or null until the device says. */
	readonly root: FilesRoot | null;
	/** What each folder that was opened holds. The top is "". */
	readonly folders: ReadonlyMap<string, FolderFiles>;
	/** The folders that are open, the top left out. */
	readonly expanded: ReadonlySet<string>;
	/** The folders being read for the first time. */
	readonly reading: ReadonlySet<string>;
	/** How a file differs from the last commit, and a folder by what's in it. */
	readonly marks: ReadonlyMap<string, MarkKind>;
	/** The files that differ from the last commit, as git lists them. */
	readonly marked: readonly FileMark[];
	/** Whether git found more of them than it lists. */
	readonly markedMore: boolean;
	/** The repository's settings that need your yes before git reads its marks. */
	readonly trust: { readonly settings: readonly string[]; readonly token: string } | null;
	/** Why the files couldn't be read. */
	readonly failure: string | null;
};

/** A line of the tree. */
export type ExplorerRow = {
	readonly path: string;
	readonly depth: number;
	readonly expanded: boolean;
	readonly mark: MarkKind | null;
	/** The file or folder, or null for a line that says something of its folder. */
	readonly entry: FileEntry | null;
	/** What such a line says. */
	readonly note: "reading" | "empty" | "more" | "refused" | null;
};

export type Explorer = {
	readonly store: StoreApi<ExplorerState>;
	/** Reads the top folder, and the way down to the agent's own. */
	readonly start: () => Promise<void>;
	/** Opens a folder or closes it. */
	readonly toggle: (folder: string, open?: boolean) => Promise<void>;
	/** Opens the folders around `path`, so its row shows. */
	readonly reveal: (path: string) => Promise<void>;
	/** Closes every folder. */
	readonly collapse: () => void;
	/** Reads the marks, agreeing to the settings `trusted` stands for. */
	readonly readMarks: (trusted?: string | null) => Promise<void>;
	/** What a watch says it shows. */
	readonly held: () => { readonly folders: HeldFolder[]; readonly marks: string | null };
	/** The files are in another folder, so it shows none until it starts again. */
	readonly moved: (reason: string) => void;
	/** Takes in what a watch says changed. */
	readonly changed: (change: DiskChange) => Promise<void>;
	/** Drops what it still meant to read. */
	readonly stop: () => void;
};

// Git looks at the whole checkout, so while an agent writes one file after
// another the marks are read this often at most.
const MARKS_EVERY_MS = 2_000;

// What a folder shows for what's in it: the one that asks most of you.
const WEIGHT: Record<MarkKind, number> = {
	conflict: 5,
	modified: 4,
	renamed: 3,
	deleted: 3,
	added: 2,
	untracked: 1,
};

/** The marks by path, with every folder around a marked file marked too. */
export const markPaths = (marks: readonly FileMark[]): Map<string, MarkKind> => {
	const out = new Map<string, MarkKind>();
	for (const { path, mark } of marks) {
		const file = path.replace(/\/$/, "");
		out.set(file, mark);
		// What's gone has no row, and its folder needn't point at it.
		if (mark === "deleted") continue;
		for (const folder of foldersAround(file)) {
			const held = out.get(folder);
			if (!held || WEIGHT[held] < WEIGHT[mark]) out.set(folder, mark);
		}
	}
	return out;
};

/** The tree's rows, from the top down. */
export const explorerRows = (state: ExplorerState): ExplorerRow[] => {
	const rows: ExplorerRow[] = [];
	const say = (path: string, depth: number, note: ExplorerRow["note"]) =>
		rows.push({ path, depth, expanded: false, mark: null, entry: null, note });
	const walk = (folder: string, depth: number, above: MarkKind | null) => {
		const held = state.folders.get(folder);
		if (!held) return void say(folder, depth, "reading");
		if (held.refused) return void say(folder, depth, "refused");
		if (held.entries.length === 0) return void say(folder, depth, "empty");
		for (const entry of held.entries) {
			const path = inFolder(folder, entry.name);
			const expanded = entry.kind === "folder" && state.expanded.has(path);
			// Git names a folder it tracks nothing in, and not what's in it.
			const mark =
				state.marks.get(path) ?? (above === "untracked" && !entry.ignored ? above : null);
			rows.push({ path, depth, expanded, mark, entry, note: null });
			if (expanded)
				walk(path, depth + 1, mark === "untracked" && state.marks.has(path) ? mark : above);
		}
		if (held.truncated) say(folder, depth, "more");
	};
	if (state.root) walk("", 0, null);
	return rows;
};

/** The tree of the checkout `files` reaches. `heldChanged` hears that a watch should ask again. */
export const createExplorer = (files: CheckoutFiles, heldChanged: () => void): Explorer => {
	const store = createStore<ExplorerState>(() => ({
		root: null,
		folders: new Map(),
		expanded: new Set(),
		reading: new Set(),
		marks: new Map(),
		marked: [],
		markedMore: false,
		trust: null,
		failure: null,
	}));
	let stamp: string | null = null;
	let agreed: string | null = null;
	let marksAt = 0;
	let marksDue: ReturnType<typeof setTimeout> | undefined;

	const read = async (folders: readonly string[]) => {
		if (folders.length === 0) return;
		const first = folders.filter((one) => !store.getState().folders.has(one));
		if (first.length > 0)
			store.setState(({ reading }) => ({ reading: new Set([...reading, ...first]) }));
		try {
			const listed = await files.list(folders);
			store.setState((state) => {
				const next = new Map(state.folders);
				for (const one of listed) next.set(one.path, one);
				return { folders: next, failure: null };
			});
		} catch (error) {
			store.setState({ failure: error instanceof Error ? error.message : String(error) });
		} finally {
			store.setState(({ reading }) => ({
				reading: new Set([...reading].filter((one) => !first.includes(one))),
			}));
		}
	};

	// The folders whose rows show.
	const shown = (): string[] => {
		const { expanded, root } = store.getState();
		if (!root) return [];
		const open = [...expanded].filter((one) =>
			foldersAround(one).every((around) => expanded.has(around))
		);
		return ["", ...open];
	};

	const show = async (expanded: ReadonlySet<string>) => {
		store.setState({ expanded });
		const { folders } = store.getState();
		// One that closed was left out of the watch, so it's read again.
		await read(shown().filter((one) => !folders.has(one)));
		heldChanged();
	};

	const readMarks = async (trusted: string | null = agreed) => {
		const root = store.getState().root;
		if (!root?.git) return;
		const said = await files.marks(trusted);
		if (said.kind === "needs_trust") {
			stamp = null;
			store.setState({ marks: new Map(), marked: [], markedMore: false, trust: said });
			return;
		}
		agreed = trusted;
		marksAt = Date.now();
		stamp = said.stamp;
		store.setState({
			marks: markPaths(said.marks),
			marked: said.marks,
			markedMore: said.truncated,
			trust: null,
		});
	};

	const marksSoon = () => {
		// Until they're read the watch leaves git out, or it would say over
		// and over that they're old.
		stamp = null;
		marksDue ??= setTimeout(
			() => {
				marksDue = undefined;
				void readMarks()
					.catch(() => {})
					.then(heldChanged);
			},
			Math.max(0, marksAt + MARKS_EVERY_MS - Date.now())
		);
	};

	return {
		store,
		start: async () => {
			try {
				const root = await files.open();
				const { expanded } = store.getState();
				store.setState({ root, failure: null });
				const around = root.folder ? [...foldersAround(root.folder), root.folder] : [];
				await show(new Set([...expanded, ...around]));
				await readMarks();
				heldChanged();
			} catch (error) {
				store.setState({ failure: error instanceof Error ? error.message : String(error) });
			}
		},
		toggle: async (folder, open) => {
			const { expanded, folders } = store.getState();
			const next = new Set(expanded);
			if (open ?? !expanded.has(folder)) {
				next.add(folder);
			} else {
				next.delete(folder);
				// What's kept of it goes stale once nobody watches it.
				const left = new Map(folders);
				for (const one of folders.keys()) if (isUnder(one, folder)) left.delete(one);
				store.setState({ folders: left });
			}
			await show(next);
		},
		reveal: async (path) => {
			const { expanded } = store.getState();
			const around = foldersAround(path).filter((one) => !expanded.has(one));
			if (around.length > 0) await show(new Set([...expanded, ...around]));
		},
		collapse: () => void show(new Set()),
		readMarks: async (trusted) => {
			await readMarks(trusted);
			heldChanged();
		},
		held: () => {
			const { folders } = store.getState();
			return {
				folders: shown().flatMap((path) => {
					const held = folders.get(path);
					return held ? [{ path, stamp: held.refused ? null : held.stamp }] : [];
				}),
				marks: stamp,
			};
		},
		changed: async (change) => {
			// Any change can differ from the last commit.
			marksSoon();
			await read(change.folders);
		},
		moved: (reason) => {
			stamp = null;
			store.setState({
				root: null,
				folders: new Map(),
				marks: new Map(),
				marked: [],
				markedMore: false,
				trust: null,
				failure: reason,
			});
		},
		stop: () => {
			clearTimeout(marksDue);
			marksDue = undefined;
		},
	};
};
