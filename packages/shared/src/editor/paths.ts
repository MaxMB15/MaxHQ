// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Paths in a checkout as the editor's device takes them: from the top
// folder, which is "", with `/` between names on every system.

/** `name` in `folder`. */
export const inFolder = (folder: string, name: string): string =>
	folder === "" ? name : `${folder}/${name}`;

/** The folder a path is in. */
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Whether `path` is `folder` or in it. */
export const isUnder = (path: string, folder: string): boolean =>
	folder === "" || path === folder || path.startsWith(`${folder}/`);

/** The folders around `path`, from the top down, the top left out. */
export const foldersAround = (path: string): string[] => {
	const out: string[] = [];
	for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1))
		out.push(path.slice(0, at));
	return out;
};
