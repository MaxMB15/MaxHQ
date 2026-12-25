// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Running one request from a button or a form, the same on every client:
// whether it's on its way, the note that says how it went, and nothing said
// or changed for an answer that comes once the part that asked is gone.

import { useEffect, useRef, useState } from "react";

import { failureOf, type Note } from "../data/failure";
import type { ActionResult } from "../data/source";
import { t } from "../i18n";
import { useNote } from "./use-note";

/** What a request answers: what it gave, or why it gave nothing. */
type Answer =
	{ readonly status: "ok"; readonly data: unknown } | Extract<ActionResult, { status: "error" }>;

/** How the note of a request reads, where it isn't the usual. */
export type ActionWords = {
	/** What it's about, for a list whose rows each show their own note. */
	readonly at?: string;
	/** Once it went through. The note passes after a moment. */
	readonly done?: string | null;
	/** When no answer came at all. */
	readonly failed?: string;
	/** Changes the reason before it shows, such as to take a secret out of it. */
	readonly say?: (reason: string) => string;
};

const NOWHERE = "";

/**
 * Runs one request at a time. `run` shows `pending` while it waits, then
 * why it failed, or what `words` say once it went through, which is all of
 * them when they're a string. It gives the answer back when it went
 * through, or null.
 */
export const useAction = () => {
	const [busy, setBusy] = useState(false);
	const { said, say } = useNote<string>();
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);
	const run = async <R extends Answer>(
		pending: string | null,
		call: () => Promise<R>,
		words: ActionWords | string = {}
	): Promise<R | null> => {
		const {
			at = NOWHERE,
			done,
			failed,
			say: reworded = (reason: string) => reason,
		} = typeof words === "string" ? { done: words } : words;
		const tell = (note: Note | null) => {
			if (alive.current) say(at, note);
		};
		setBusy(true);
		tell(pending ? { text: pending, error: false } : null);
		try {
			const answer = await call();
			// A list or a code has no status, so only an action's refusal counts.
			const why = failureOf(answer as ActionResult);
			tell(
				why !== null
					? { text: reworded(why), error: true }
					: done
						? { text: done, error: false, passing: true }
						: null
			);
			return why === null ? answer : null;
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			console.warn("A request got no answer:", reworded(reason));
			tell({ text: failed ?? t("Couldn't reach it. Try again."), error: true });
			return null;
		} finally {
			if (alive.current) setBusy(false);
		}
	};
	return {
		busy,
		run,
		/** The last note, whatever it was about. */
		note: said?.note ?? null,
		/** The last note, if it was about `at`. */
		noteAt: (at: string) => (said?.at === at ? said.note : null),
		setNote: (note: Note | null) => say(NOWHERE, note),
	};
};

/** One button's or form's request, for a part that takes it from its parent. */
export type Action = ReturnType<typeof useAction>;
