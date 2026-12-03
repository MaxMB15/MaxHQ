// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "data-branch.sh");

test("starts the branch, keeps one commit, skips an unchanged write and refuses a raced one", () => {
	const root = mkdtempSync(join(tmpdir(), "data-branch-"));
	try {
		// Hooks and test runners can export GIT_DIR; keep every call on the
		// temporary repositories.
		const env = {
			...Object.fromEntries(
				Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))
			),
			GITHUB_SERVER_URL: `file://${root}`,
			GITHUB_REPOSITORY: "remote.git",
			GITHUB_TOKEN: "",
			GITHUB_ACTIONS: "",
		};
		const remote = join(root, "remote.git");
		execFileSync("git", ["init", "-q", "--bare", remote], { env });
		const script = (...args) => spawnSync("sh", [SCRIPT, ...args], { env, encoding: "utf8" });
		const commits = () =>
			execFileSync("git", ["-C", remote, "rev-list", "--count", "site-data"], {
				env,
				encoding: "utf8",
			}).trim();
		const head = () =>
			execFileSync("git", ["-C", remote, "rev-parse", "site-data"], {
				env,
				encoding: "utf8",
			}).trim();

		const first = join(root, "first");
		let result = script("fetch", first);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /no site-data branch yet/);
		writeFileSync(join(first, "a.json"), "1\n");
		result = script("publish", first, "Day one");
		assert.equal(result.status, 0, result.stderr);
		assert.equal(commits(), "1");

		const second = join(root, "second");
		assert.equal(script("fetch", second).status, 0);
		assert.equal(readFileSync(join(second, "a.json"), "utf8"), "1\n");
		const before = head();
		result = script("publish", second, "Same");
		assert.match(result.stdout, /Nothing changed/);
		assert.equal(head(), before);

		writeFileSync(join(second, "a.json"), "2\n");
		assert.equal(script("publish", second, "Day two").status, 0);
		assert.equal(commits(), "1");
		assert.equal(
			execFileSync("git", ["-C", remote, "show", "site-data:a.json"], {
				env,
				encoding: "utf8",
			}),
			"2\n"
		);

		// first still holds day one's commit, which isn't the branch's any more.
		writeFileSync(join(first, "a.json"), "3\n");
		result = script("publish", first, "Late");
		assert.notEqual(result.status, 0);
		assert.equal(
			execFileSync("git", ["-C", remote, "show", "site-data:a.json"], {
				env,
				encoding: "utf8",
			}),
			"2\n"
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("stops when the repository can't be read", () => {
	const root = mkdtempSync(join(tmpdir(), "data-branch-"));
	try {
		const env = {
			...Object.fromEntries(
				Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))
			),
			GITHUB_SERVER_URL: `file://${root}`,
			GITHUB_REPOSITORY: "missing.git",
		};
		const result = spawnSync("sh", [SCRIPT, "fetch", join(root, "out")], {
			env,
			encoding: "utf8",
		});
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /couldn't be read/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
