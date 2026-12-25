// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a repository writes its subjects, told by its last ones, and a small
// model's sentence written that way: with the kind and part of the program
// up front as in `fix(api): ...`, or as a plain sentence. The kind goes by
// the files and the branch's name before it goes by the model, which often
// calls a fix something new.

import type { ChangedFile } from "../../bindings";
import { nameOf } from "../../folders/path";

const PREFIX = /^(\p{L}[\w-]*)(?:\(([^)]+)\))?!?:\s+/u;
/** The words that stand for a kind of change, and the kind each one is. */
const KINDS: Readonly<Record<string, string>> = {
	feat: "feat",
	feature: "feat",
	fix: "fix",
	bugfix: "fix",
	hotfix: "fix",
	refactor: "refactor",
	perf: "perf",
	test: "test",
	tests: "test",
	docs: "docs",
	doc: "docs",
	ci: "ci",
	chore: "chore",
	build: "build",
	style: "style",
};

const DOCS = /\.(?:md|mdx|rst|adoc)$|(?:^|\/)docs?\//i;
const TESTS = /(?:^|[/._-])(?:tests?|specs?|__tests__)(?:[/._-]|$)/i;
const CI =
	/^\.(?:github|gitlab|circleci|ci)(?:[/-]|$)|(?:^|\/)(?:jenkinsfile|azure-pipelines\.yml)$/i;
const PACKAGES =
	/^(?:package\.json|.*lock(?:\.\w+)?|.*-lock\.\w+|go\.(?:mod|sum)|requirements.*\.txt|pnpm-workspace\.yaml)$/i;

type Path = Pick<ChangedFile, "path">;

/** The kind that every file of a change agrees on, or null when they don't. */
const kindOfFiles = (files: readonly Path[]): string | null => {
	const all = (test: (path: string) => boolean) =>
		files.length > 0 && files.every(({ path }) => test(path));
	if (all((path) => CI.test(path))) return "ci";
	if (all((path) => DOCS.test(path))) return "docs";
	if (all((path) => TESTS.test(path))) return "test";
	return all((path) => PACKAGES.test(nameOf(path))) ? "chore" : null;
};

const kindOfBranch = (branch: string | null): string | null =>
	KINDS[/^([a-z]+)[/-]/i.exec(branch ?? "")?.[1]?.toLowerCase() ?? ""] ?? null;

/** The part of the program most of the files are in, if the last subjects name it. */
const scopeOf = (files: readonly Path[], scopes: ReadonlySet<string>): string | null => {
	for (const scope of scopes) {
		const inside = files.filter(({ path }) => path.toLowerCase().split("/").includes(scope));
		if (inside.length * 2 > files.length) return scope;
	}
	return null;
};

/** Most of `subjects`, at least two of them, pass `test`. */
const most = (subjects: readonly string[], test: (subject: string) => boolean): boolean => {
	const passed = subjects.filter(test).length;
	return passed >= 2 && passed * 2 > subjects.length;
};

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A small model's `kind: sentence` as this repository would write it, or "" for none. */
export const inStyle = (
	line: string,
	{
		files,
		branch,
		recent,
	}: {
		readonly files: readonly Path[];
		readonly branch: string | null;
		readonly recent: readonly string[];
	}
): string => {
	const [prefix = "", word = ""] = PREFIX.exec(line) ?? [];
	const known = KINDS[word.toLowerCase()];
	const said = (known === undefined ? line : line.slice(prefix.length)).trim().replace(/\.$/, "");
	if (said === "") return "";
	const subjects = recent.filter((subject) => !/^merge\b/i.test(subject));
	const prefixed = (subject: string) => KINDS[PREFIX.exec(subject)?.[1]?.toLowerCase() ?? ""];
	if (!most(subjects, (subject) => prefixed(subject) !== undefined)) {
		// The first word stays as it is when it's a name, such as macOS.
		const plain = /^\p{Ll}+(?:\s|$)/u.test(said);
		return plain && !most(subjects, (subject) => /^\p{Ll}/u.test(subject))
			? capital(said)
			: said;
	}
	const kind =
		kindOfFiles(files) ??
		kindOfBranch(branch) ??
		(/^fix(?:es|ed)?\b/i.test(said) ? "fix" : (known ?? "chore"));
	const scopes = new Set(
		subjects.flatMap((subject) => PREFIX.exec(subject)?.[2]?.toLowerCase() ?? [])
	);
	const scope = scopeOf(files, scopes);
	// "fix: fix the menu" says it twice.
	const once = kind === "fix" ? said.replace(/^fix(?:es|ed)?\s+(?=\S)/i, "") : said;
	return `${kind}${scope === null ? "" : `(${scope})`}: ${once}`;
};
