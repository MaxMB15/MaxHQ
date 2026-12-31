// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A file as the last commit has it, read again when git marks the file
// another way, such as after a commit.

import { useEffect, useState } from "react";

import type { MarkKind } from "@maxhq/shared/bindings";
import { FilesRefused } from "@maxhq/shared/editor/files";
import type { EditorSession } from "@maxhq/shared/editor/session";

/** The last commit's text, "" for a file it doesn't have. */
export type Committed = {
	readonly text: string;
	/** Whether git says the file differs from it. */
	readonly differs: boolean;
	/** Whether the last commit has the file. */
	readonly known: boolean;
	/** Why it couldn't be read. */
	readonly failure: string | null;
};

/**
 * Reads the committed side while `on`. Null until it's here, and where
 * there's no repository or its settings wait for your yes.
 */
export const useCommitted = (
	session: EditorSession | null,
	path: string,
	on: boolean,
	secret: boolean
): Committed | null => {
	const [found, setFound] = useState<Committed | null>(null);
	useEffect(() => {
		if (!session || !on) return;
		const { store } = session.explorer;
		let current = true;
		// The mark it was read under, which an agent's next write leaves alone.
		let read: MarkKind | null | undefined;
		const look = () => {
			const state = store.getState();
			const mark = state.marks.get(path) ?? null;
			if (!state.root?.git || state.trust || mark === read) return;
			read = mark;
			session.files.read(path, { side: "committed", secret }).then(
				({ text }) =>
					current &&
					setFound({ text, differs: mark !== null, known: true, failure: null }),
				(error: unknown) => {
					if (!current) return;
					const missing = error instanceof FilesRefused && error.why === "missing";
					setFound({
						text: "",
						differs: true,
						known: false,
						failure: missing
							? null
							: error instanceof Error
								? error.message
								: String(error),
					});
				}
			);
		};
		look();
		const stop = store.subscribe(look);
		return () => {
			current = false;
			stop();
		};
	}, [session, path, on, secret]);
	return found;
};
