// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Your yes to a repository's own git settings, kept on this device for each
// checkout. The token stands for the exact settings you saw, so one that
// changes asks again, and a new yes takes the place of the old.

import type { WorkspaceId } from "../bindings";
import type { DraftStorage } from "../composer/saved-drafts";
import type { KeptTrust } from "./reader";

const parse = (text: string | null): Readonly<Record<string, string>> => {
	if (!text) return {};
	try {
		const value: unknown = JSON.parse(text);
		if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
		return Object.fromEntries(
			Object.entries(value).filter((entry) => typeof entry[1] === "string")
		);
	} catch {
		return {};
	}
};

// Yeses said while the storage couldn't keep them, for as long as the app runs.
const unsaved = new WeakMap<DraftStorage, Map<string, string>>();

/**
 * The yes for the checkout `workspace` names, which is one folder on one
 * device. It's looked up at each read, since an agent may move.
 */
export const trustIn = (
	storage: DraftStorage,
	workspace: () => WorkspaceId | undefined
): KeptTrust => {
	const read = () => {
		try {
			return parse(storage.read());
		} catch {
			return {};
		}
	};
	return {
		read: () => {
			const id = workspace();
			return id === undefined ? null : (unsaved.get(storage)?.get(id) ?? read()[id] ?? null);
		},
		write: (token) => {
			const id = workspace();
			if (id === undefined) return;
			try {
				storage.write(JSON.stringify({ ...read(), [id]: token }));
				unsaved.get(storage)?.delete(id);
			} catch {
				const held = unsaved.get(storage) ?? new Map<string, string>();
				unsaved.set(storage, held.set(id, token));
			}
		},
	};
};
