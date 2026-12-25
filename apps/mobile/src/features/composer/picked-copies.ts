// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The copies the photo and file pickers make of what you pick, in folders of
// their own inside the app's caches folder. The box deletes a copy once it
// isn't needed, as staging.ts says when. Only a file under one of those
// folders counts as the app's own copy, told by its path, so a file the app
// didn't copy is never deleted.

/** The folders in the caches folder where the photo and file pickers put their copies. */
export const PICKER_FOLDERS = ["ImagePicker", "DocumentPicker"] as const;

/** Whether `path` is a copy a picker made inside the caches folder at `cache`. */
export const ownCopy = (path: string, cache: string): boolean => {
	const root = cache.replace(/\/+$/, "");
	if (!root.startsWith("/")) return false;
	for (const folder of PICKER_FOLDERS) {
		const inside = `${root}/${folder}/`;
		if (!path.startsWith(inside)) continue;
		// No step out of the folder, and a name at the end.
		return path
			.slice(inside.length)
			.split("/")
			.every((part) => part !== "" && part !== "." && part !== "..");
	}
	return false;
};

/**
 * A way to delete the file at `path` once, through `remove`, when it's a
 * picker's copy in the caches folder at `cache`, and nothing otherwise.
 */
export const discarder = (
	path: string | null,
	cache: string,
	remove: (path: string) => void
): (() => void) | undefined => {
	if (path === null || !ownCopy(path, cache)) return undefined;
	let gone = false;
	return () => {
		if (gone) return;
		gone = true;
		remove(path);
	};
};

// The longest name a copy gets, well under what a file system takes, so a
// few letters more on the device still fit.
const LONGEST = 120;

/**
 * The name a picker's copy gets so its upload arrives as `name`: the same
 * but for what no file name or URL holds as is, and cut before its
 * extension when it's long.
 */
export const copyName = (name: string): string => {
	const safe = name.replace(/[\p{Cc}/\\:#%?]/gu, "_").replace(/^\.+/, "");
	if (safe === "") return "file";
	if (safe.length <= LONGEST) return safe;
	const dot = safe.lastIndexOf(".");
	const extension = dot > 0 && safe.length - dot <= 12 ? safe.slice(dot) : "";
	return `${safe.slice(0, LONGEST - extension.length)}${extension}`;
};
