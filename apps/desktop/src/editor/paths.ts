// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The paths agents name, as the editor's device takes them.

import type { FilesRoot } from "@maxhq/shared/bindings";
import { inFolder } from "@maxhq/shared/editor/paths";

const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

/**
 * A path as an agent names it, from the top of its checkout, or null when
 * it's outside. A relative one starts at the agent's own folder.
 */
export const pathIn = (root: FilesRoot, named: string): string | null => {
	const windows = /^[A-Za-z]:|^\\\\/.test(root.path);
	const slashed = (path: string) => (windows ? path.replaceAll("\\", "/") : path);
	let path = slashed(named);
	if (ABSOLUTE.test(path)) {
		const top = slashed(root.path).replace(/\/$/, "");
		const fold = (text: string) => (root.ignores_case ? text.toLowerCase() : text);
		if (!fold(path).startsWith(`${fold(top)}/`)) return null;
		path = path.slice(top.length + 1);
	} else path = inFolder(root.folder, path);
	const parts: string[] = [];
	for (const part of path.split("/")) {
		if (part === "" || part === ".") continue;
		if (part !== "..") parts.push(part);
		else if (parts.pop() === undefined) return null;
	}
	return parts.length > 0 ? parts.join("/") : null;
};
