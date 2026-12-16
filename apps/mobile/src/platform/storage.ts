// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One string kept in a file in the app's documents, which outlives a
// restart. Shared code that keeps something takes it as its storage.

import { File, Paths } from "expo-file-system";

import type { DraftStorage } from "@maxhq/shared/composer/saved-drafts";

/** The storage in the documents' file called `name`. */
export const documentStorage = (name: string): DraftStorage => {
	const kept = () => new File(Paths.document, name);
	return {
		read: () => {
			const file = kept();
			return file.exists ? file.textSync() : null;
		},
		write: (text) => kept().write(text),
	};
};
