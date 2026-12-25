// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How something you did to a PR went, as the note its tab shows.

import { useState } from "react";

import type { Note } from "@/settings/result";
import type { PullActed } from "@maxhq/shared/pulls/act";
import { type Acted, actedNote } from "@maxhq/shared/pulls/review";

/** The note of the last thing you did, and a call that follows the next one to its end. */
export const useActing = () => {
	const [note, setNote] = useState<Note | null>(null);
	/**
	 * Follows `acting` and resolves with whether it went through. A refusal
	 * shows as a note. So does that it went through, for a `did`; without
	 * one the tab shows that itself, as a reply that appears.
	 */
	const follow = async (acting: Promise<PullActed>, did?: Acted): Promise<boolean> => {
		setNote(null);
		try {
			const acted = await acting;
			const refused = acted.state === "refused";
			if (refused) setNote({ text: acted.reason, error: true });
			else if (did) setNote(actedNote(did, acted));
			return !refused;
		} catch (error) {
			setNote({ text: error instanceof Error ? error.message : String(error), error: true });
			return false;
		}
	};
	return { note, follow };
};
