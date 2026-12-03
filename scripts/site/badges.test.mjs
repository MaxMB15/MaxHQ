// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	buildBadges,
	compact,
	coverageColor,
	renderBadge,
	textWidth,
	writeBadges,
} from "./badges.mjs";

const quality = {
	version: 1,
	coverage: {
		typescript: { lines: 66.04, statements: 65, functions: 60, branches: 55 },
		rust: null,
		packages: [],
	},
	tests: { rust: 5058, typescript: 5319, scripts: 27, failed: 0, skipped: 22 },
	lint: { clippyWarnings: 0, eslintErrors: 0, eslintWarnings: 3 },
	advisories: { rust: 1, npm: null },
	size: { linesOfCode: { rust: 428256, typescript: 262907, other: 30728 } },
};

const downloads = {
	version: 1,
	totals: { installer: 31, update: 37 },
	releases: [
		{ tag: "v0.2.0-beta.1", prerelease: true },
		{ tag: "v0.1.8", prerelease: false },
	],
};

const NAMES = [
	"advisories",
	"clippy",
	"coverage-rust",
	"coverage-typescript",
	"installs",
	"lines-of-code",
	"release",
	"tests",
];

test("formats counts the way a badge has room for", () => {
	assert.equal(compact(0), "0");
	assert.equal(compact(999), "999");
	assert.equal(compact(1000), "1k");
	assert.equal(compact(1250), "1.3k");
	assert.equal(compact(10404), "10k");
	assert.equal(compact(721891), "722k");
	assert.equal(compact(1_000_000), "1M");
});

test("colours coverage by threshold", () => {
	assert.equal(coverageColor(85), "brightgreen");
	assert.equal(coverageColor(66), "yellowgreen");
	assert.equal(coverageColor(12), "red");
});

test("builds every badge from real data", () => {
	const b = buildBadges({ quality, downloads });
	assert.deepEqual(Object.keys(b).sort(), NAMES);
	assert.equal(b.release.message, "v0.1.8");
	assert.equal(b.installs.message, "31");
	assert.equal(b.tests.message, "10k passing");
	assert.equal(b["coverage-typescript"].message, "66.0%");
	assert.equal(b["coverage-rust"].message, "pending");
	assert.equal(b.clippy.message, "0 warnings");
	assert.equal(b.advisories.message, "1");
	assert.equal(b["lines-of-code"].message, "722k");
});

test("falls back to the newest pre-release when there's no full release", () => {
	const b = buildBadges({ downloads: { releases: [{ tag: "v0.1.0-rc.1", prerelease: true }] } });
	assert.equal(b.release.message, "v0.1.0-rc.1");
});

test("shows failing tests in red", () => {
	const b = buildBadges({ quality: { ...quality, tests: { ...quality.tests, failed: 2 } } });
	assert.equal(b.tests.message, "2 failing");
	assert.equal(b.tests.color, "red");
});

test("gives pending badges when there's no data", () => {
	for (const value of Object.values(buildBadges())) {
		assert.equal(value.message, "pending");
		assert.equal(value.color, "lightgrey");
	}
});

test("sizes each half of the badge to its text", () => {
	// "passing" in Verdana 11px is about 41.8px wide.
	assert.ok(Math.abs(textWidth("passing") - 41.75) < 0.1);
	const svg = renderBadge({ label: "tests", message: "10k passing", color: "brightgreen" });
	const width = Math.round(textWidth("tests") + 10) + Math.round(textWidth("10k passing") + 10);
	assert.match(svg, new RegExp(`^<svg [^>]*width="${width}" height="20"`));
	assert.match(svg, /fill="#4c1"/);
	assert.match(svg, /<title>tests: 10k passing<\/title>/);
});

test("escapes text that SVG would read as markup", () => {
	const svg = renderBadge({ label: "a<b", message: 'x & "y"', color: "blue" });
	assert.ok(svg.includes("a&lt;b"));
	assert.ok(svg.includes("x &amp; &quot;y&quot;"));
	assert.ok(!svg.includes("a<b"));
});

test("replaces the badges folder, and copes with missing or broken data", () => {
	const dir = mkdtempSync(join(tmpdir(), "badges-"));
	try {
		mkdirSync(join(dir, "quality"), { recursive: true });
		mkdirSync(join(dir, "downloads"), { recursive: true });
		mkdirSync(join(dir, "badges"), { recursive: true });
		writeFileSync(join(dir, "badges", "old.svg"), "<svg/>");
		writeFileSync(join(dir, "quality", "latest.json"), JSON.stringify(quality));
		writeFileSync(join(dir, "downloads", "latest.json"), "{ not json");
		writeBadges(dir);
		const files = readdirSync(join(dir, "badges")).sort();
		assert.deepEqual(
			files,
			NAMES.map((n) => `${n}.svg`)
		);
		assert.match(
			readFileSync(join(dir, "badges", "installs.svg"), "utf8"),
			/installs: pending/
		);
		assert.match(readFileSync(join(dir, "badges", "tests.svg"), "utf8"), /tests: 10k passing/);

		const empty = join(dir, "empty");
		writeBadges(empty);
		assert.equal(readdirSync(join(empty, "badges")).length, NAMES.length);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
