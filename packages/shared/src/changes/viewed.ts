// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files of an agent's changes you've marked as viewed. A mark holds for
// the file as it was then, so one the agent changes again loses it. They're
// kept on this device by agent, and every window shares the store, so each
// write reads it again first and changes only its own agent's.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { AgentId, ChangedFile, ChangesOf } from "../bindings";
import type { DraftStorage } from "../composer/saved-drafts";

/** What each viewed file was like when you marked it, by path. */
export type ViewedFiles = Readonly<Record<string, string>>;

type Stored = Readonly<Record<AgentId, ViewedFiles>>;

/** The most files one agent keeps marks for, the last ones marked. */
const MAX_MARKS = 2_000;

export type ChangesViewed = {
	readonly store: StoreApi<Stored>;
	/** Marks files as viewed the way they are now, or takes their marks off. */
	readonly mark: (
		agent: AgentId,
		files: readonly ChangedFile[],
		of: ChangesOf,
		viewed: boolean
	) => void;
	/** Drops the marks of agents that are gone. */
	readonly drop: (agents: readonly AgentId[]) => void;
	/** Reads the store again, after another window wrote it. */
	readonly reload: () => void;
};

// What stands for a file as a comparison shows it. A commit's files never
// change, and a deleted file has no stamp.
const versionOf = (file: ChangedFile, of: ChangesOf): string =>
	of.kind === "commit" ? of.id : (file.stamp ?? "gone");

/** Whether you've marked the file as it is now. */
export const isViewed = (marks: ViewedFiles, file: ChangedFile, of: ChangesOf): boolean =>
	marks[file.path] === versionOf(file, of);

const NONE: ViewedFiles = {};

/** An agent's marks, the same empty record when it has none. */
export const viewedOf = (state: Stored, agent: AgentId): ViewedFiles => state[agent] ?? NONE;

const without = (stored: Stored, agents: readonly AgentId[]): Stored =>
	Object.fromEntries(Object.entries(stored).filter(([agent]) => !agents.includes(agent)));

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

// The stored marks. A garbled store, or an entry that isn't one, reads as none.
const parse = (text: string | null): Stored => {
	try {
		const value: unknown = JSON.parse(text ?? "null");
		if (!isRecord(value)) return {};
		return Object.fromEntries(
			Object.entries(value).filter(
				(entry): entry is [AgentId, ViewedFiles] =>
					isRecord(entry[1]) &&
					Object.values(entry[1]).every((version) => typeof version === "string")
			)
		);
	} catch {
		return {};
	}
};

/** The marks kept in `storage`. */
export const createViewed = (storage: DraftStorage): ChangesViewed => {
	const read = (): Stored => {
		try {
			return parse(storage.read());
		} catch {
			// Unreadable storage holds no marks.
			return {};
		}
	};
	const store = createStore<Stored>(read);
	const write = (next: Stored) => {
		store.setState(next, true);
		try {
			storage.write(JSON.stringify(next));
		} catch {
			// Full or gone, so the marks last only while the app runs.
		}
	};
	return {
		store,
		mark: (agent, files, of, viewed) => {
			const all = read();
			const paths = new Set(files.map((file) => file.path));
			const rest = Object.entries(all[agent] ?? {}).filter(([path]) => !paths.has(path));
			const added = viewed ? files.map((file) => [file.path, versionOf(file, of)]) : [];
			const marks = Object.fromEntries([...rest, ...added].slice(-MAX_MARKS));
			const others = without(all, [agent]);
			write(Object.keys(marks).length > 0 ? { ...others, [agent]: marks } : others);
		},
		drop: (agents) => {
			const all = read();
			if (agents.some((agent) => agent in all)) write(without(all, agents));
		},
		reload: () => store.setState(read(), true),
	};
};
