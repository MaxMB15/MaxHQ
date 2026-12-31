// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One open editor on a checkout: its Explorer, its open files and the one
// watch that keeps both fresh. Every view of the checkout in a window shares
// it, and nothing is asked of the device before it starts or once it stops.

import type { FilesAt } from "../bindings";
import { createDocuments, type Documents, type MakeBuffer } from "./documents";
import { createExplorer, type Explorer } from "./explorer";
import { type CheckoutFiles, checkoutFiles, type FileCalls, type FileWatch } from "./files";
import { isUnder } from "./paths";

export type EditorSession = {
	readonly files: CheckoutFiles;
	readonly documents: Documents;
	readonly explorer: Explorer;
	/**
	 * Reads the Explorer and starts the watch. Once the files are in another
	 * folder, this goes there.
	 */
	readonly start: () => Promise<void>;
	/** Renames or moves a file or folder, and the open files with it. */
	readonly rename: (from: string, to: string) => Promise<void>;
	/** Deletes files and folders, closes the ones that were open, and gives what an undo takes. */
	readonly remove: (paths: readonly string[]) => Promise<string>;
	/** Stops the watch and forgets every open file. */
	readonly stop: () => void;
};

/** A session on the files at `at`, whose text lives in the buffers `make` gives. */
export const createEditorSession = (
	source: FileCalls,
	at: FilesAt,
	make: MakeBuffer
): EditorSession => {
	let moved = false;
	const files = checkoutFiles(source, at, (reason) => {
		moved = true;
		explorer.moved(reason);
	});
	const documents = createDocuments(files, make);
	let watch: FileWatch | null = null;
	const explorer = createExplorer(files, () => watch?.held());

	// Opening, closing and renaming files change what's watched. Their other
	// changes don't.
	const names = () =>
		documents
			.held()
			.map((one) => one.path)
			.join("\n");
	let watched = "";
	const unwatch = documents.store.subscribe(() => {
		const now = names();
		if (now === watched) return;
		watched = now;
		watch?.held();
	});

	return {
		files,
		documents,
		explorer,
		start: async () => {
			if (moved) documents.moved();
			moved = false;
			watch ??= files.watch(
				() => ({ ...explorer.held(), files: documents.held() }),
				async (change) => {
					await Promise.all([explorer.changed(change), documents.changed(change.files)]);
				}
			);
			await explorer.start();
		},
		rename: async (from, to) => {
			await files.rename(from, to);
			documents.renamed(from, to);
		},
		remove: async (paths) => {
			const undo = await files.remove(paths);
			for (const path of documents.store.getState().open.keys())
				if (paths.some((gone) => isUnder(path, gone))) documents.close(path);
			return undo;
		},
		stop: () => {
			unwatch();
			watch?.stop();
			watch = null;
			explorer.stop();
			documents.dispose();
		},
	};
};
