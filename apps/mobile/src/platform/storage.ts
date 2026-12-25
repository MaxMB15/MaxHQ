// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One string kept in a file in the app's documents, which outlives a
// restart. Shared code that keeps something takes it as its storage.

import { File, Paths } from "expo-file-system";

import type { PrefStorage } from "@maxhq/shared/lib/kept-pref";

/** The storage in the documents' file called `name`. */
export const documentStorage = (name: string): PrefStorage => {
	const kept = () => new File(Paths.document, name);
	return {
		read: () => {
			const file = kept();
			return file.exists ? file.textSync() : null;
		},
		write: (text) => kept().write(text),
		clear: () => {
			const file = kept();
			if (file.exists) file.delete();
		},
	};
};
