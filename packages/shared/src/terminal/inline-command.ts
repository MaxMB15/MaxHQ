// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The command a piece of inline code in a reply is, such as `pnpm test` in
// "run `pnpm test` in the project folder". Inline code sits in a sentence,
// where an agent names a command as often as it asks you to run one, and
// names a tool, a flag or a setting more often than either. So it takes
// more than a line of a code block does, see commands.ts: one command with
// all it needs to run, and nothing left to fill in.

import { codeFile } from "../agent-view/code-files";
import {
	PROMPT,
	readsAsCommands,
	shellCommands,
	withoutVariables,
	words,
	WRAPPERS,
} from "./commands";

/** Programs a flag alone gives something to do, such as `ls -la`. */
const FLAGS_ALONE = words(`
	agent-device claude codex crontab cursor-agent df du eslint expo htop ifconfig jest journalctl
	ls lsblk lsof make netstat node pgrep ps pytest ss ssh-add swift tree tsc uname vite vitest
	xcode-select xcodebuild yarn
`);

const anyOf = (list: string): string => `(?:${[...words(list)].join("|")})`;

// Where a command stops that still needs a name, a path or one more word,
// its flags left out. Two words of `gh` only say what the third is about.
const UNFINISHED = new RegExp(
	`^(?:${[
		`${anyOf("apt apt-get brew cargo dnf gem helm pip pip3 pipx snap winget yum")} ${anyOf("info install search show")}`,
		`${anyOf("bun docker npm pnpm yarn")} ${anyOf("create run")}`,
		`cargo ${anyOf("deny nextest tauri xtask")}`,
		`claude ${anyOf("mcp plugin")}`,
		`docker ${anyOf(`build buildx compose container image inspect logs network pull start stop
			system volume`)}`,
		`git ${anyOf(`apply bisect bundle cat-file check-ignore config grep merge-base rev-parse switch
			update-ref worktree`)}`,
		`go ${anyOf("get install mod run tool work")}`,
		`nix ${anyOf("flake profile run shell store")}`,
		`npm ${anyOf("cache config view")}`,
		`rustup ${anyOf("component override target toolchain")}`,
		"(?:defaults|glab|xcrun) \\S+",
		"gh (?!browse$|status$)\\S+",
		"kubectl (?!cluster-info$|proxy$|version$)\\S+",
		"launchctl (?!list$)\\S+",
		`.* ${anyOf(`add checkout cherry-pick clone cp delete dlx edit exec mv remove rename restore rm
			set set-url uninstall unset`)}`,
	].join("|")})$`
);

// A flag that says it all, such as `git add -A` or `gh pr --help`.
const SAYS_ALL = /^git (?:add|checkout) -(?:[Apu]|-all|-patch|-update)?$| --(?:help|version)$/;

// A part to fill in, such as `<branch>`, `{name}`, `patch|minor` or
// `X.Y.Z`, or the version a program has to be, such as `node >= 22`.
const TO_FILL_IN =
	/<[A-Za-z@]|(?<![$@/])\{\w+\}|\w\|\w|\b(?:X\.Y|NAME\b|YOUR_)|=\.\.\.|[<>~^]=? ?\d|[<>=]=/;

/** Whether one command has all it needs to run. */
const isWhole = (command: string): boolean => {
	const parts = withoutVariables(command);
	const start = parts.findIndex((part) => !WRAPPERS.has(part) && !part.startsWith("-"));
	const [program = "", ...rest] = parts.slice(Math.max(start, 0));
	// `set` is a line of a script, and in your shell it changes the shell.
	if (program === "set" || TO_FILL_IN.test(command)) return false;
	if (program.includes("/")) return true;
	if (SAYS_ALL.test([program, ...rest].join(" "))) return true;
	const named = rest.filter((part) => !part.startsWith("-"));
	if (named.length === 0) return rest.length === 0 || FLAGS_ALONE.has(program);
	// `node 22` says which one, where a number is all these take.
	if (named.length === 1 && /^\d+$/.test(named[0]!))
		return program === "kill" || program === "sleep";
	return !UNFINISHED.test([program, ...named].join(" "));
};

/**
 * The command a piece of inline code is, without its prompt, or null when
 * it doesn't clearly read as one: a program with what it works on, or a
 * path to a script. A script the viewer opens is left to its file's link.
 */
export const inlineCommand = (code: string): string | null => {
	const text = code.trim();
	const command = text.replace(PROMPT, "");
	// Most inline code is one word, which is quick to pass over.
	if (!command.includes(" ") && (!command.includes("/") || codeFile(command))) return null;
	if (!readsAsCommands(text, command)) return null;
	const [only = "", ...more] = shellCommands(command) ?? [];
	return more.length === 0 && isWhole(only) ? command : null;
};
