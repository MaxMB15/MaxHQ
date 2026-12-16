// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's checkout holds in the sample build: a branch with a
// changed file, a new one, one that moved, one that's gone and a picture.
// Every agent shows the same checkout. The branch comparison adds a file
// the branch committed before.

import type { ChangedFile, ChangedPatch, ChangesAsk, ChangesRead } from "../bindings";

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
			"@@ -12,11 +12,16 @@ impl Cache {",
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

const patchOf = (seed: Seed): ChangedPatch => {
	const { path, from } = seed.file;
	if (seed.body === null) return { path, patch: null, missing: "binary" };
	const header = `diff --git a/${from ?? path} b/${path}`;
	return { path, patch: `${header}\n${seed.body}\n`, missing: null };
};

/** Reads the sample checkout the way a device reads a real one. */
export const readMockChanges = (ask: ChangesAsk): ChangesRead => {
	const branch = ask.of.kind === "branch";
	const seeds = SEEDS.filter((seed) => branch || !seed.committed);
	if (ask.part.kind === "patches") {
		return {
			kind: "patches",
			patches: ask.part.paths.map(({ path }) => {
				const seed = seeds.find((one) => one.file.path === path);
				return seed ? patchOf(seed) : { path, patch: null, missing: "same" };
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
			ahead: 1,
			behind: 0,
			unpushed: 1,
			files,
			files_total: files.length,
			additions: files.reduce((sum, one) => sum + one.additions, 0),
			deletions: files.reduce((sum, one) => sum + one.deletions, 0),
		},
	};
};
