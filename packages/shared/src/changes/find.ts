// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Find across an agent's changes: each file is an item, with its names first
// and then the lines of its diff, whether the view has drawn them or not.
// The reader reads the rest of the diffs while find is open, and the counts
// go up as they come in. Matching is the conversation's: case is ignored,
// a run of whitespace counts as one space and a match never crosses a line.

import type { ChangedFile, TimelineFind } from "../bindings";
import { collapseSpace, foldedOccurrences, foldFindCase, selectFind } from "../find/search";
import type { FindAsk } from "../find/store";
import { t } from "../i18n";
import { patchLines } from "../timeline/diff";
import { type DiffSpot, type PatchRow, patchRows } from "./comments";
import {
	type ChangesReader,
	type ChangesState,
	heldChars,
	type HeldPatch,
	isCurrent,
	MAX_HELD_CHARS,
} from "./reader";

const NO_MATCHES: TimelineFind = { total: 0, active: 0, found: null, near: [] };

const readable = (text: string): string => foldFindCase(collapseSpace(text).trim());

// The lines of a patch as find reads them, one string so a count is one
// scan. A patch never changes, so it's worked out once.
const texts = new WeakMap<HeldPatch, string>();
const textOf = (held: HeldPatch): string => {
	const known = texts.get(held);
	if (known !== undefined) return known;
	const text = patchLines(held.patch ?? "")
		.flatMap((line) => (line.type === "hunk" ? [] : [readable(line.text)]))
		.join("\n");
	texts.set(held, text);
	return text;
};

/** The names a file shows, as find counts them before its lines. */
const namesOf = (file: Pick<ChangedFile, "path" | "from">): string[] =>
	file.from === null ? [file.path] : [file.path, file.from];

/** How many matches of `query` a file's own names have, which come before its lines'. */
export const nameMatches = (file: Pick<ChangedFile, "path" | "from">, query: string): number => {
	const needle = foldFindCase(query);
	return namesOf(file).reduce(
		(sum, name) => sum + foldedOccurrences(readable(name), needle).length,
		0
	);
};

/** Finds a query in the names and the diffs the reader has. */
export const changesAsk =
	(reader: Pick<ChangesReader, "store">): FindAsk =>
	async (query, at) => {
		const { shown, patches } = reader.store.getState();
		if (shown?.kind !== "files") return NO_MATCHES;
		const needle = foldFindCase(query);
		const counts = shown.changes.files.map((file) => {
			const held = patches.get(file.path);
			const lines = held?.patch ? foldedOccurrences(textOf(held), needle).length : 0;
			return { item: file.path, count: nameMatches(file, query) + lines };
		});
		return selectFind(counts, at);
	};

/** A match on a line of a diff: the line, and which of its matches it is. */
export type LineMatch = { readonly spot: DiffSpot; readonly nth: number };

/** Where the diff shows a line of the patch, or null for a hunk's header. */
export const spotOf = (row: PatchRow): DiffSpot | null =>
	row.new !== null
		? { side: "new", line: row.new }
		: row.old !== null
			? { side: "old", line: row.old }
			: null;

/** The matches of `query` in a patch, in the order {@link changesAsk} counts them. */
export const lineMatches = (patch: string, query: string): LineMatch[] => {
	const needle = foldFindCase(query);
	return patchRows(patch).flatMap((row) => {
		const spot = spotOf(row);
		if (!spot) return [];
		return foldedOccurrences(readable(row.text.slice(1)), needle).map((_, nth) => ({
			spot,
			nth,
		}));
	});
};

/**
 * What find hasn't looked through, for a line under the bar: how many diffs
 * are still being read, or how many it can't search since they're too long
 * or can't be read. Null once it has them all.
 */
export const changesFindNote = ({
	shown,
	patches,
	patchError,
}: Pick<ChangesState, "shown" | "patches" | "patchError">): string | null => {
	if (shown?.kind !== "files") return null;
	const { files, against } = shown.changes;
	const text = files.filter((file) => !file.binary);
	const unread = text.filter((file) => !isCurrent(patches.get(file.path), file, against)).length;
	if (unread > 0 && patchError === null && heldChars(patches) < MAX_HELD_CHARS)
		return t("Reading {{count}} more diffs…", { count: unread });
	const long = text.filter((file) => patches.get(file.path)?.missing === "too_long").length;
	return unread + long === 0
		? null
		: t("{{count}} diffs can't be searched. They're too long or didn't come through.", {
				count: unread + long,
			});
};
