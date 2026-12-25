// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The git commands the Changes view runs in the agent's checkout, as the
// text of one command for the device's shell. You see each one as it runs,
// so they stay as plain as they can be.
//
// What git does with them, as the tests check against a real one:
//
// - `git commit -- <paths>` commits those files as they are on disk and
//   leaves whatever else is staged staged. It only takes files git knows,
//   so a new one is added by name first, with no content.
// - A merge takes no list of files. With everything ticked the command
//   stages all of it and commits the lot, which finishes a merge too.
// - `git add -A` would also take in another repository that sits in an
//   untracked folder, such as a worktree, which the list never shows. So
//   `git add -u` takes the tracked files, and the new ones go by name.
//
// The agent may switch branches while you look, so each command first
// checks that the branch you saw is still the one checked out.

import { shellQuote } from "../agent-tools/scope";
import type { ChangedFile, Changes, WindowsShell } from "../bindings";

/**
 * The shell a command is written for. `sh` is every shell on a Mac or
 * Linux, fish included, and `git_bash` the one that comes with Git for
 * Windows.
 */
export type CommandShell = "sh" | "git_bash" | "powershell";

/**
 * The shell a device runs a command in. On Windows, Automatic takes Git
 * Bash when Git for Windows is there, and a checkout maxd could read
 * means git is. Should another shell take the command after all, it stops
 * at its first words and runs none of it.
 */
export const shellOf = (windows: boolean, choice: WindowsShell): CommandShell =>
	!windows ? "sh" : choice === "pwsh" || choice === "power_shell" ? "powershell" : "git_bash";

/**
 * The most bytes a command may have. Linux takes 128 KiB for one argument,
 * and Windows 32,767 characters for a whole command line, where a quote
 * mark takes two.
 */
const MOST: Record<CommandShell, number> = { sh: 100_000, git_bash: 24_000, powershell: 24_000 };

// fish reads a backslash in single quotes where other shells don't, so
// each one goes outside them, where every shell reads two as one.
const shWord = (word: string): string =>
	word.includes("\\")
		? word
				.split("\\")
				.map((part) => (part === "" ? "" : shellQuote(part)))
				.join("\\\\")
		: shellQuote(word);

// Words PowerShell hands a program as they are, with none of its own marks.
// It splits one that starts with a dash at its first dot.
const PLAIN = /^(?!-.*\.)[\w./-]+$/;

// PowerShell ends a single-quoted string at a curly quote too, and reads
// any of them doubled as one.
const psText = (text: string): string => `'${text.replace(/['\u2018-\u201B]/g, "$&$&")}'`;

const psWord = (word: string): string => (PLAIN.test(word) ? word : psText(word));

/** One word of a command for a shell, which gets it exactly as it is. */
export const quoteFor = (shell: CommandShell, word: string): string =>
	shell === "powershell" ? psWord(word) : shWord(word);

const bytes = (text: string): number => {
	let count = 0;
	for (const char of text) {
		const code = char.codePointAt(0)!;
		count += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
	}
	return count;
};

/** Whether a shell takes a command this long. */
const fits = (shell: CommandShell, command: string): boolean => bytes(command) <= MOST[shell];

type Git = (...words: string[]) => string;

// git in the checkout's top folder, since a fresh shell starts where the
// agent works, or where its session last went. Paths are names, never
// patterns.
const gitIn =
	(shell: CommandShell, root: string): Git =>
	(...words) => {
		const folder = shell === "git_bash" ? root.replaceAll("\\", "/") : root;
		return ["git", "-C", folder, ...words].map((word) => quoteFor(shell, word)).join(" ");
	};

// Runs each only when the one before worked.
const inTurn = (shell: CommandShell, commands: readonly string[]): string =>
	shell === "powershell"
		? commands.join("; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; ")
		: commands.join(" && ");

// What keeps the wrong Windows shell from running any of it: PowerShell
// can't read a lone `[`, and Git Bash can't read a leading `&`.
const guarded = (shell: CommandShell, command: string): string =>
	shell === "git_bash"
		? `[ -n "$BASH_VERSION" ] && { ${command}; }`
		: shell === "powershell"
			? `& { ${command} }`
			: command;

/**
 * The code a command ends with when another branch is checked out than the
 * one you saw, and it did nothing. git gives it no meaning of its own.
 */
export const BRANCH_MOVED = 86;

// Ends the command unless `branch` is checked out, or no branch when it's
// null. git names it the way maxd read it, so the two compare as they are.
const stillOn = (shell: CommandShell, git: Git, branch: string | null): string => {
	const now = git("symbolic-ref", "-q", "--short", "HEAD");
	const stop = `exit ${BRANCH_MOVED}`;
	if (shell !== "powershell")
		return branch === null
			? `${now} && ${stop}`
			: `${now} | grep -qxF ${quoteFor(shell, branch)} || ${stop}`;
	if (branch === null) return `if (${now}) { ${stop} }`;
	// Windows PowerShell reads what git prints in an old encoding.
	const utf8 = /^[ -~]*$/.test(branch)
		? ""
		: "[Console]::OutputEncoding = [Text.Encoding]::UTF8; ";
	return `${utf8}if ((${now}) -cne ${psText(branch)}) { ${stop} }`;
};

/** What to commit. */
export type CommitAsk = {
	readonly changes: Pick<Changes, "root" | "branch" | "files" | "files_total">;
	/** The ticked files' paths. */
	readonly picked: ReadonlySet<string>;
	readonly message: string;
};

/** The command, or that the picked files make it longer than a shell takes. */
export type CommitCommand = { readonly command: string } | { readonly tooLong: true };

/** The message as git gets it: line breaks git knows, and nothing a command can't hold. */
export const cleanMessage = (message: string): string =>
	message.replace(/\r\n?/g, "\n").replaceAll("\0", "").trim();

// A move is its old name going and its new one coming. A copy leaves the
// file it came from alone.
const pathsOf = (file: ChangedFile): string[] =>
	file.from !== null && file.status === "renamed" ? [file.path, file.from] : [file.path];

// Windows PowerShell drops quote marks from what it hands a program, and
// pipes text in an old encoding. So there the message goes through a file.
// It's always in quotes, since a bare one is an expression there: Fix is an
// error and 2026-12-25 is 1989.
const commitWith = (shell: CommandShell, git: Git, message: string, paths: readonly string[]) => {
	const only = paths.length > 0 ? ["--", ...paths] : [];
	// The message stays as you wrote it, lines that start with # too.
	const clean = "--cleanup=whitespace";
	if (shell !== "powershell") return git("commit", "-m", message, clean, ...only);
	const words = git("commit", clean, "-F").concat(
		" $m",
		only.length > 0 ? ` -- ${paths.map(psWord).join(" ")}` : ""
	);
	return `$m = [IO.Path]::GetTempFileName(); [IO.File]::WriteAllText($m, ${psText(message)}); ${words}; $c = $LASTEXITCODE; Remove-Item $m; exit $c`;
};

/** The command that commits the picked files as they are on disk, and nothing else. */
export const commitCommand = (
	shell: CommandShell,
	{ changes, picked, message }: CommitAsk
): CommitCommand => {
	const git = gitIn(shell, changes.root);
	const text = cleanMessage(message);
	const files = changes.files.filter((file) => picked.has(file.path) && !file.conflict);
	const fresh = files.filter((file) => file.untracked).map((file) => file.path);
	// With no names after it, the command would commit whatever is staged.
	if (files.length === 0) throw new Error("No file is picked");
	const everything = files.length === changes.files.length;
	const check = stillOn(shell, git, changes.branch);
	const made = (...commands: string[]) => guarded(shell, `${check}; ${inTurn(shell, commands)}`);
	if (everything) {
		const all = git("add", "-A");
		const commit = commitWith(shell, git, text, []);
		// Files past the end of the list have no name to give.
		if (changes.files_total <= changes.files.length) {
			const named = made(
				git("add", "-u"),
				...(fresh.length > 0 ? [git("--literal-pathspecs", "add", "--", ...fresh)] : []),
				commit
			);
			if (fits(shell, named)) return { command: named };
		}
		const short = made(all, commit);
		return fits(shell, short) ? { command: short } : { tooLong: true };
	}
	const literal: Git = (...words) => git("--literal-pathspecs", ...words);
	const command = made(
		...(fresh.length > 0 ? [literal("add", "-N", "--", ...fresh)] : []),
		commitWith(shell, literal, text, files.flatMap(pathsOf))
	);
	return fits(shell, command) ? { command } : { tooLong: true };
};

/** Where a push goes. */
export type PushTarget = {
	readonly remote: string;
	readonly branch: string;
	/** The branch's name on the remote. */
	readonly to: string;
	/** Whether the branch follows that one from now on. */
	readonly follow: boolean;
};

/** The command that pushes a branch. It never forces, so the remote refuses one that fell behind. */
export const pushCommand = (
	shell: CommandShell,
	root: string,
	{ remote, branch, to, follow }: PushTarget
): string => {
	// A leading + would force, and a name git could read two ways goes in full.
	const plain = to === branch && !branch.startsWith("+");
	const refs = plain ? branch : `refs/heads/${branch}:refs/heads/${to}`;
	const git = gitIn(shell, root);
	const push = git("push", ...(follow ? ["-u"] : []), remote, refs);
	return guarded(shell, `${stillOn(shell, git, branch)}; ${push}`);
};
