// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The files a reply names in inline code, such as `src/main.rs:12`. Agents
// write a path that way far more often than as a link, so the apps make
// one open its file when the file is there. Reading as a path isn't enough:
// a branch, "owner/repo" and a file an agent only proposes read as one too.
// So this only says what to ask the agent's device about, see
// file-checks.ts, and nothing here looks at a disk.

import { type FileLink, localFileLink } from "./viewer-files";

/** The most files one message asks about. */
export const FILES_PER_MESSAGE = 40;

/** The longest path looked at, in characters. */
const LONGEST = 512;

// A glob, a variable, quotes, a setting or a flag, which a command has and a
// file's name hardly ever does. Parentheses and brackets stay, since web
// frameworks name folders with them.
const NOT_A_PATH = /[*?{}<>|"'`$=;]|^-|\s-|\.\.\./;

/**
 * The file a piece of inline code names, with its line, or null when it
 * doesn't read as a path to a file the viewer opens. A name with a space
 * in it counts only below a folder, since a command ends in a path too.
 */
export const codeFile = (code: string): FileLink | null => {
	const text = code.trim();
	if (text.length > LONGEST || NOT_A_PATH.test(text)) return null;
	const space = text.indexOf(" ");
	if (space >= 0 && !text.slice(0, space).includes("/")) return null;
	return localFileLink(text);
};

/** The files a message names in inline code, by the code as it's written. */
export type CodeFiles = ReadonlyMap<string, FileLink>;

/** No files, always the same map, so what reads it doesn't draw again. */
export const NO_FILES: CodeFiles = new Map();

// A line that opens or closes a code block, in a quote or a list too.
const FENCE = /^\s*(?:(?:[>*+-]|\d+[.)])\s+)*(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
const SPAN = /(`{1,2})([^`\n]+)\1/g;

/**
 * The files `text` names in inline code outside its code blocks, up to
 * FILES_PER_MESSAGE. It reads lines rather than parsing the Markdown: a
 * stray match only asks about a file nothing then shows as a link.
 */
export const codeFilesIn = (text: string): CodeFiles => {
	if (!text.includes("`")) return NO_FILES;
	const files = new Map<string, FileLink>();
	let fence: string | null = null;
	for (const line of text.split("\n")) {
		const [, ticks, info, tildes = "", more] = FENCE.exec(line) ?? [];
		const marks = ticks ?? tildes;
		if (marks && (fence === null || (marks.startsWith(fence) && !(info ?? more)?.trim()))) {
			fence = fence === null ? marks : null;
			continue;
		}
		if (fence !== null || !line.includes("`")) continue;
		for (const [, , code = ""] of line.matchAll(SPAN)) {
			const name = code.trim();
			if (files.has(name)) continue;
			const file = codeFile(name);
			if (file) files.set(name, file);
			if (files.size === FILES_PER_MESSAGE) return files;
		}
	}
	return files.size > 0 ? files : NO_FILES;
};
