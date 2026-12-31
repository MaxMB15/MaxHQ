// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a file that differs from the last commit shows: a color, a letter, and
// the word for it.

import type { MarkKind } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";

export const MARK_TONES: Readonly<Record<MarkKind, string>> = {
	added: "text-status-ready-text",
	untracked: "text-status-ready-text",
	modified: "text-status-busy-text",
	renamed: "text-(--pill-file-text)",
	deleted: "text-status-error-text",
	conflict: "text-status-error-text",
};

export const MARK_LETTERS: Readonly<Record<MarkKind, string>> = {
	added: "A",
	untracked: "U",
	modified: "M",
	renamed: "R",
	deleted: "D",
	conflict: "!",
};

/** What a mark means, in a word. */
export const markWord = (mark: MarkKind): string => {
	switch (mark) {
		case "added":
			return t("Added");
		case "untracked":
			return t("Not in git yet");
		case "modified":
			return t("Changed");
		case "renamed":
			return t("Renamed");
		case "deleted":
			return t("Deleted");
		case "conflict":
			return t("Has merge conflicts");
	}
};
