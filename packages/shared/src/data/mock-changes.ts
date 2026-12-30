// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's checkout holds in the sample build: a branch with a
// changed file, a new one, one that moved, one that's gone and a picture.
// Every agent shows the same checkout, but one whose checkout also has a
// long file with wide lines, and one whose repository names git settings
// you have to agree to first. The branch comparison adds a file the branch
// committed before, which one of the branch's commits shows by itself. A
// commit and a push you make show in it as they would in a real one.

import type {
	AgentId,
	ChangedFile,
	ChangedPatch,
	ChangesAsk,
	ChangesRead,
	DraftAsk,
	Entity,
} from "../bindings";

/** What a sample account writes, for a commit or for a pull request. */
export const mockDraft = ({ system, text }: DraftAsk): string => {
	const again = text.includes("Your last draft");
	const title = again ? "Show the usage meter's answer sooner" : "Keep the usage meter's answer";
	const why =
		"The meter asked again each time you opened it. It now shows the last answer while it reads a new one.";
	return system.includes("pull request")
		? `${title}\n\n${why}\n\n- The last answer stays until the next one is there\n- The page on usage says how old it can be`
		: `${title}\n\n${why}`;
};

/** The sample agent whose checkout has a long file with wide lines. */
export const LONG_CHANGES_AGENT: AgentId = "agent-cursor-seek";
/** The sample agent whose repository's own git settings need your yes. */
export const UNTRUSTED_AGENT: AgentId = "agent-stop-times";

/** The settings it names, and what stands for your yes to them. */
export const UNTRUSTED = {
	settings: ["core.fsmonitor = ./scripts/watch.sh", "diff.lockfile.textconv = ./scripts/lock.sh"],
	token: "sample-trust",
};

type Seed = { readonly file: ChangedFile; readonly body: string | null; readonly committed?: true };

const file = (path: string, more: Partial<ChangedFile> = {}): ChangedFile => ({
	path,
	from: null,
	status: "modified",
	additions: 0,
	deletions: 0,
	binary: false,
	untracked: false,
	conflict: false,
	stamp: more.status === "removed" ? null : "18a3f2c0-1f4",
	...more,
});

const SEEDS: readonly Seed[] = [
	{
		file: file("assets/meter.png", { status: "added", binary: true, untracked: true }),
		body: null,
	},
	{
		file: file("docs/usage.md", { from: "docs/meter.md", status: "renamed", additions: 1 }),
		body: [
			"similarity index 92%",
			"rename from docs/meter.md",
			"rename to docs/usage.md",
			"--- a/docs/meter.md",
			"+++ b/docs/usage.md",
			"@@ -1,3 +1,4 @@",
			" # Usage",
			" ",
			" The meter asks each login how much of its limit is left.",
			"+It keeps the answer for 30 seconds.",
		].join("\n"),
	},
	{
		file: file("src/cache.rs", { additions: 8, deletions: 3 }),
		body: [
			"index 4cb29ea..9f1c2d7 100644",
			"--- a/src/cache.rs",
			"+++ b/src/cache.rs",
			"@@ -12,10 +12,15 @@ impl Cache {",
			"     /// The answer for `login`, from the last poll when it's fresh.",
			"     pub fn get(&mut self, login: &Login) -> Option<Usage> {",
			"-        let entry = self.entries.get(login)?;",
			"-        Some(entry.usage.clone())",
			"+        let entry = self.entries.get(login)?;",
			"+        if entry.at.elapsed() > FRESH_FOR {",
			"+            self.entries.remove(login);",
			"+            return None;",
			"+        }",
			"+        Some(entry.usage.clone())",
			"     }",
			" ",
			"     pub fn put(&mut self, login: Login, usage: Usage) {",
			"-        self.entries.insert(login, Entry { usage });",
			"+        let at = Instant::now();",
			"+        self.entries.insert(login, Entry { usage, at });",
			"     }",
			" }",
		].join("\n"),
	},
	{
		file: file("src/usage/legacy.rs", { status: "removed", deletions: 4 }),
		body: [
			"deleted file mode 100644",
			"index 7a1f0c2..0000000",
			"--- a/src/usage/legacy.rs",
			"+++ /dev/null",
			"@@ -1,4 +0,0 @@",
			"-//! The old poll, which asked on every redraw.",
			"-pub fn poll() -> Usage {",
			"-    ask()",
			"-}",
		].join("\n"),
	},
	{
		file: file("src/usage/meter.rs", { additions: 2, deletions: 1 }),
		committed: true,
		body: [
			"index 1d2c3b4..5e6f7a8 100644",
			"--- a/src/usage/meter.rs",
			"+++ b/src/usage/meter.rs",
			"@@ -3,5 +3,6 @@ use crate::cache::Cache;",
			" ",
			" pub fn draw(cache: &mut Cache, login: &Login) {",
			"-    let usage = poll::ask(login);",
			"+    // A redraw uses the kept answer, and only the poll asks.",
			"+    let usage = cache.get(login).unwrap_or_else(|| poll::ask(login));",
			"     paint(usage);",
			" }",
		].join("\n"),
	},
	{
		file: file("tests/cache.rs", { status: "added", additions: 6, untracked: true }),
		body: [
			"new file mode 100644",
			"index 0000000..c3d4e5f",
			"--- /dev/null",
			"+++ b/tests/cache.rs",
			"@@ -0,0 +1,6 @@",
			"+#[test]",
			"+fn an_old_answer_is_asked_again() {",
			"+    let mut cache = Cache::default();",
			"+    cache.put(login(), usage());",
			"+    assert!(cache.get(&login()).is_some());",
			"+}",
		].join("\n"),
	},
];

const LONG_PATH = "src/player/thumbnails.ts";

// Several hunks in a long file: each swaps a few short lines for many, and
// every ninth new line is far wider than a phone.
const longSeed = (): Seed => {
	const added = [130, 40, 60, 25, 45];
	const removed = 6;
	const context = ["", "// The next group of thumbnails.", ""];
	let before = 20;
	let after = 20;
	const hunks = added.flatMap((count, group) => {
		const old = context.length * 2 + removed;
		const now = context.length * 2 + count;
		const head = `@@ -${before},${old} +${after},${now} @@ export const group${group} = () => {`;
		before += old + 80;
		after += now + 80;
		return [
			head,
			...context.map((line) => ` ${line}`),
			...Array.from({ length: removed }, (_, i) => `-\tdraw(old[${i}]);`),
			...Array.from({ length: count }, (_, i) =>
				i % 9 === 8
					? `+\tconst frame${i} = await decode(video, { at: ${i} * STEP, width: 320, height: 180, fit: "cover", quality: 0.8, signal: controller.signal, label: "line ${i + 1} of ${count}" });`
					: `+\tdraw(frames[${i}], ${i} * WIDTH); // line ${i + 1} of ${count}`
			),
			...context.map((line) => ` ${line}`),
		];
	});
	return {
		file: file(LONG_PATH, {
			additions: added.reduce((sum, count) => sum + count, 0),
			deletions: removed * added.length,
		}),
		body: [
			"index 2b3c4d5..6e7f8a9 100644",
			`--- a/${LONG_PATH}`,
			`+++ b/${LONG_PATH}`,
			...hunks,
		].join("\n"),
	};
};

const LONG_SEEDS: readonly Seed[] = [...SEEDS, longSeed()];

const MINUTE = 60_000;

/** The sample branch's commits, the last one first. */
const COMMITS = [
	{ id: "9f1c2d7a0b3e4f5061728394a5b6c7d8e9f00112", title: "Draw from the kept answer" },
	{ id: "1d2c3b4a5f6e7d8c9b0a1f2e3d4c5b6a79880011", title: "Give the meter a view of its own" },
	{ id: "5a4b3c2d1e0f9a8b7c6d5e4f30211203f4e5d6c7", title: "Poll each login on a timer" },
];

// The lines of a hunk without the pairs that differ only in whitespace, as
// git leaves them out: the new line stays, and counts as unchanged.
const withoutSpace = (body: string): string => {
	const lines = body.split("\n");
	const bare = (line: string) => line.slice(1).replace(/\s+/g, "");
	const gone = new Set<number>();
	return lines
		.map((line, i) => {
			if (!line.startsWith("+") || line.startsWith("+++")) return line;
			const pair = lines.findIndex(
				(one, j) =>
					!gone.has(j) &&
					one.startsWith("-") &&
					!one.startsWith("---") &&
					Math.abs(i - j) < 8 &&
					bare(one) === bare(line)
			);
			if (pair < 0) return line;
			gone.add(pair);
			return ` ${line.slice(1)}`;
		})
		.filter((_, i) => !gone.has(i))
		.join("\n");
};

const patchOf = (seed: Seed, ignoreSpace: boolean): ChangedPatch => {
	const { path, from } = seed.file;
	if (seed.body === null) return { path, patch: null, missing: "binary" };
	const header = `diff --git a/${from ?? path} b/${path}`;
	const body = ignoreSpace ? withoutSpace(seed.body) : seed.body;
	return { path, patch: `${header}\n${body}\n`, missing: null };
};

/** What the git commands you ran left of a sample checkout's work. */
type Left = {
	/** Whether a file isn't committed yet. */
	readonly loose: (path: string) => boolean;
	readonly unpushed: number;
};

const UNTOUCHED: Left = { loose: () => true, unpushed: 1 };

/** Reads what's left from the commands that ended well in the agent's terminals. */
export const leftAfterRuns = (entities: Iterable<Entity>, agent: AgentId): Left => {
	let left = UNTOUCHED;
	for (const e of entities) {
		if (e.entity !== "terminal" || e.agent !== agent || e.kind.type !== "run") continue;
		if (e.status.state !== "exited" || e.status.code !== 0) continue;
		const { command } = e.kind;
		const { loose, unpushed } = left;
		if (/; git -C \S+ push /.test(command)) left = { loose, unpushed: 0 };
		else if (/^git -C \S+ .*\bcommit -m /s.test(command)) {
			// Only a commit of some of the files names them.
			const some = command.includes(" --literal-pathspecs commit ");
			left = {
				loose: (path) => some && loose(path) && !command.includes(path),
				unpushed: unpushed + 1,
			};
		}
	}
	return left;
};

/** Reads the sample checkout of `agent` the way a device reads a real one. */
export const readMockChanges = (
	ask: ChangesAsk,
	agent?: AgentId,
	{ loose, unpushed }: Left = UNTOUCHED
): ChangesRead => {
	if (agent === UNTRUSTED_AGENT && ask.trusted !== UNTRUSTED.token)
		return { kind: "needs_trust", ...UNTRUSTED };
	const branch = ask.of.kind === "branch";
	const commit = ask.of.kind === "commit" ? ask.of.id : null;
	// The last commit has the file the branch committed, and the others the
	// removed one, so picking another shows other files.
	const inCommit = (seed: Seed) =>
		commit === COMMITS[0]!.id ? seed.committed === true : seed.file.status === "removed";
	const seeds = (agent === LONG_CHANGES_AGENT ? LONG_SEEDS : SEEDS).filter((seed) =>
		commit !== null ? inCommit(seed) : branch || (!seed.committed && loose(seed.file.path))
	);
	if (ask.part.kind === "patches") {
		return {
			kind: "patches",
			patches: ask.part.paths.map(({ path }) => {
				const seed = seeds.find((one) => one.file.path === path);
				return seed
					? patchOf(seed, ask.ignore_space === true)
					: { path, patch: null, missing: "same" };
			}),
		};
	}
	const files = seeds.map((seed) => seed.file);
	const bases = ["origin/main", "origin/dev"];
	return {
		kind: "files",
		changes: {
			root: "/Users/me/code/example-app",
			against: branch
				? "1d2c3b4a5f6e7d8c9b0a1f2e3d4c5b6a79880011"
				: "9f1c2d7a0b3e4f5061728394a5b6c7d8e9f00112",
			branch: "usage-cache",
			head: "9f1c2d7a0b3e4f5061728394a5b6c7d8e9f00112",
			base: ask.of.kind === "branch" ? (ask.of.base ?? bases[0]!) : null,
			bases,
			upstream: "origin/usage-cache",
			ahead: unpushed,
			behind: 0,
			unpushed,
			files,
			files_total: files.length,
			additions: files.reduce((sum, one) => sum + one.additions, 0),
			deletions: files.reduce((sum, one) => sum + one.deletions, 0),
			commits: COMMITS.map((one, n) => ({ ...one, at: Date.now() - (n * 50 + 20) * MINUTE })),
		},
	};
};
