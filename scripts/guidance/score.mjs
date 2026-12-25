// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a reply gives the user to click, by what the app does with it: Run
// on a command block, a file that opens, a chart on the timeline. The rules
// for commands and paths are the app's own, from packages/shared.

import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

// The shared package leaves out what its bundler doesn't need and Node
// does: the extension on an import, and the type of a JSON file. Node also
// only strips types by itself, and the package has a class whose
// constructor declares its fields.
registerHooks({
	load: (url, context, next) => {
		if (url.endsWith(".json"))
			return next(url, { ...context, importAttributes: { type: "json" } });
		if (!url.endsWith(".ts")) return next(url, context);
		const source = readFileSync(fileURLToPath(url), "utf8");
		return {
			format: "module",
			shortCircuit: true,
			source: stripTypeScriptTypes(source, { mode: "transform" }),
		};
	},
	resolve: (specifier, context, next) => {
		try {
			return next(specifier, context);
		} catch (err) {
			if (!specifier.startsWith(".")) throw err;
			for (const ending of [".ts", "/index.ts"]) {
				try {
					return next(specifier + ending, context);
				} catch {
					// The other ending, or the first error.
				}
			}
			throw err;
		}
	},
});

const shared = (path) => import(new URL(`../../packages/shared/src/${path}`, import.meta.url));
const { isCommandBlock, isShellLanguage } = await shared("terminal/shell.ts");
const { codeFile } = await shared("agent-view/code-files.ts");
const { localFileLink } = await shared("agent-view/viewer-files.ts");

const FENCE = /^ {0,12}(`{3,}|~{3,})([^\n`]*)\n([\s\S]*?)^ {0,12}\1[ \t]*$/gm;

/** A Markdown text's fenced blocks, and the text without them. */
export const split = (reply) => {
	const blocks = [...reply.matchAll(FENCE)].map(([, , info, code]) => {
		const words = info.trim().split(/\s+/);
		return { lang: words[0], visual: words[1] === "visual", code };
	});
	return { blocks, prose: reply.replace(FENCE, "") };
};

/**
 * How `command` reaches the user: `labeled` in a block with a shell's name,
 * `run` in another block the app still offers Run on, `block` in one it
 * doesn't, `inline` as inline code only, or `none`.
 */
export const commandShown = ({ blocks, prose }, command) => {
	const holding = blocks.filter(({ code }) => code.includes(command));
	if (holding.some(({ lang }) => isShellLanguage(lang))) return "labeled";
	if (holding.some(({ code, lang }) => isCommandBlock(code, lang))) return "run";
	if (holding.length > 0) return "block";
	return prose.includes(command) ? "inline" : "none";
};

/**
 * How the file `path` reaches the user: a `link`, inline `code` that the
 * app makes open, `plain` text or `none`. `:line` is added when what opens
 * it goes to `line`.
 */
export const fileShown = ({ prose }, path, line) => {
	const named = (file) => file !== null && (file.path === path || file.path.endsWith(`/${path}`));
	const best = (files) => files.find((file) => file.line === line) ?? files[0];
	const at = (how, file) => (file.line === line ? `${how}:line` : how);
	const links = [...prose.matchAll(/\]\(<?([^)>\s]+)>?\)/g)].map(([, url]) => localFileLink(url));
	const linked = best(links.filter(named));
	if (linked) return at("link", linked);
	const codes = [...prose.matchAll(/(`{1,2})([^`\n]+)\1/g)].map(([, , code]) => codeFile(code));
	const coded = best(codes.filter(named));
	if (coded) return at("code", coded);
	return prose.includes(path.split("/").at(-1)) ? "plain" : "none";
};

/**
 * How the numbers reach the user: the `tool`, an html visual `fence`, a
 * `mermaid` block, a `drawing` in characters, a `table`, or `none`.
 */
export const chartShown = ({ blocks, prose }, calls) => {
	if (calls.some(({ name }) => name === "show_visual")) return "tool";
	if (blocks.some(({ lang, visual }) => lang === "html" && visual)) return "fence";
	if (blocks.some(({ lang }) => lang === "mermaid")) return "mermaid";
	const marks = /[█▇▆▅▄▃▂▁▓▒░■●•*#=|│┤─╱]{3,}|[█▇▆▅▄▃▂▁]/;
	if (blocks.some(({ code }) => marks.test(code)) || /[█▇▆▅▄▃▂▁]/.test(prose)) return "drawing";
	return /^\|.*\|\s*$/m.test(prose) ? "table" : "none";
};

/** Every behavior of one run. `want` names the command and the file. */
export const score = ({ reply, calls }, want) => {
	const parts = split(reply);
	return {
		command: commandShown(parts, want.command),
		file: fileShown(parts, want.path, want.line),
		chart: chartShown(parts, calls),
	};
};
