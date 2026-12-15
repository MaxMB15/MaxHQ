// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
	HISTORY_RECORDS,
	REPORTS,
	appVersion,
	buildFiles,
	buildRecord,
	bundleSize,
	cargoDenyAdvisories,
	cargoDependencies,
	cargoTestCounts,
	clippyWarnings,
	eslintCounts,
	filesJson,
	mergeHistory,
	nodeTestCounts,
	percent,
	pnpmAuditAdvisories,
	pnpmDependencies,
	readReports,
	run,
	rustCoverage,
	rustFiles,
	typecheckErrors,
	typescriptCoverage,
	typescriptFiles,
	vitestCounts,
} from "./quality.mjs";

const counts = ([covered, total]) => ({ total, covered, skipped: 0, pct: 0 });

const entry = (lines, statements, functions, branches) => ({
	lines: counts(lines),
	statements: counts(statements),
	functions: counts(functions),
	branches: counts(branches),
});

/** A coverage-summary.json text: the total, then each file by its path. */
const summary = (lines, statements, functions, branches, files = {}) =>
	JSON.stringify({ total: entry(lines, statements, functions, branches), ...files });

test("rounds percentages to one decimal", () => {
	assert.equal(percent(15017, 17591), 85.4);
	assert.equal(percent(1, 3), 33.3);
	assert.equal(percent(0, 0), 100);
});

test("weighs TypeScript coverage by size, and gives no total while a package is missing", () => {
	const all = typescriptCoverage({
		"apps/desktop": summary([80, 100], [90, 120], [10, 20], [5, 10]),
		"apps/mobile": summary([0, 100], [0, 80], [0, 20], [0, 10]),
		"packages/shared": summary([200, 200], [200, 200], [60, 60], [20, 20]),
	});
	assert.deepEqual(all.total, { lines: 70, statements: 72.5, functions: 70, branches: 62.5 });
	assert.deepEqual(all.packages, [
		{
			name: "apps/desktop",
			language: "typescript",
			lines: 80,
			coveredLines: 80,
			totalLines: 100,
			functions: { covered: 10, total: 20 },
			branches: { covered: 5, total: 10 },
		},
		{
			name: "apps/mobile",
			language: "typescript",
			lines: 0,
			coveredLines: 0,
			totalLines: 100,
			functions: { covered: 0, total: 20 },
			branches: { covered: 0, total: 10 },
		},
		{
			name: "packages/shared",
			language: "typescript",
			lines: 100,
			coveredLines: 200,
			totalLines: 200,
			functions: { covered: 60, total: 60 },
			branches: { covered: 20, total: 20 },
		},
	]);

	const some = typescriptCoverage({
		"apps/desktop": "not json",
		"packages/shared": summary([15017, 17591], [17390, 20654], [4600, 5988], [11599, 14402]),
	});
	assert.equal(some.total, null);
	assert.deepEqual(
		some.packages.map((entry) => [entry.name, entry.lines]),
		[["packages/shared", 85.4]]
	);

	// A package missing a metric keeps its lines, and that metric is null.
	const partial = JSON.parse(summary([1, 2], [1, 2], [1, 2], [1, 2]));
	delete partial.total.branches;
	partial.total.functions.covered = 9;
	const [only] = typescriptCoverage({ "apps/mobile": JSON.stringify(partial) }).packages;
	assert.equal(only.lines, 50);
	assert.equal(only.functions, null);
	assert.equal(only.branches, null);
});

test("lists each TypeScript file relative to its package, in path order", () => {
	const root = "/home/runner/work/MaxHQ/MaxHQ";
	const packages = typescriptFiles({
		"apps/desktop": summary([3, 4], [3, 4], [1, 2], [0, 2], {
			[`${root}/apps/desktop/src/b.ts`]: entry([2, 2], [2, 2], [1, 1], [0, 0]),
			[`${root}/apps/desktop/src/a/x.tsx`]: entry([1, 2], [1, 2], [0, 1], [0, 2]),
			// Outside the package, or missing a metric: left out.
			"/elsewhere/c.ts": entry([1, 1], [1, 1], [1, 1], [1, 1]),
			[`${root}/apps/desktop/src/d.ts`]: { lines: counts([1, 1]) },
			[`${root}/apps/desktop/src/e.ts`]: entry([3, 2], [1, 1], [1, 1], [1, 1]),
		}),
		"apps/mobile": "not json",
		"packages/shared": summary([1, 1], [1, 1], [1, 1], [1, 1], {
			"packages\\shared\\src\\win.ts": entry([1, 1], [1, 1], [1, 1], [1, 1]),
		}),
	});
	assert.deepEqual(packages, [
		{
			name: "apps/desktop",
			language: "typescript",
			report: "typescript/desktop",
			files: [
				["src/a/x.tsx", 1, 2, 0, 1, 0, 2, 1, 2],
				["src/b.ts", 2, 2, 1, 1, 0, 0, 2, 2],
			],
		},
		{
			name: "packages/shared",
			language: "typescript",
			report: "typescript/shared",
			files: [["src/win.ts", 1, 1, 1, 1, 1, 1, 1, 1]],
		},
	]);
	// A summary with only its total has no files to list.
	assert.deepEqual(
		typescriptFiles({ "apps/mobile": summary([1, 1], [1, 1], [1, 1], [1, 1]) }),
		[]
	);
});

const rustFile = (filename, lines, functions = [1, 1], regions = [1, 1]) => ({
	filename,
	summary: {
		lines: { count: lines[0], covered: lines[1], percent: 0 },
		functions: { count: functions[0], covered: functions[1], percent: 0 },
		regions: { count: regions[0], covered: regions[1], notcovered: 0, percent: 0 },
	},
});

const rustReport = (files) =>
	JSON.stringify({
		type: "llvm.coverage.json.export",
		version: "3.1.0",
		data: [
			{
				files,
				totals: {
					lines: { count: 220, covered: 145, percent: 65.9 },
					functions: { count: 30, covered: 20, percent: 66.7 },
					regions: { count: 400, covered: 300, notcovered: 100, percent: 75 },
				},
			},
		],
	});

test("reads Rust coverage and groups it by crate", () => {
	const report = rustReport([
		rustFile(
			"/home/runner/work/MaxHQ/MaxHQ/crates/core/src/lib.rs",
			[100, 90],
			[10, 9],
			[50, 40]
		),
		rustFile("/home/runner/work/MaxHQ/MaxHQ/crates/core/src/a.rs", [100, 50], [4, 1], [30, 10]),
		rustFile("/home/runner/work/MaxHQ/MaxHQ/apps/desktop/src-tauri/src/main.rs", [10, 1]),
		rustFile("C:\\work\\crates\\wire\\src\\lib.rs", [4, 4]),
		rustFile("/elsewhere/build.rs", [6, 0]),
	]);
	assert.deepEqual(rustCoverage(report), {
		total: { lines: 65.9, functions: 66.7, regions: 75 },
		packages: [
			{
				name: "apps/desktop/src-tauri",
				language: "rust",
				lines: 10,
				coveredLines: 1,
				totalLines: 10,
				functions: { covered: 1, total: 1 },
				regions: { covered: 1, total: 1 },
			},
			{
				name: "crates/core",
				language: "rust",
				lines: 70,
				coveredLines: 140,
				totalLines: 200,
				functions: { covered: 10, total: 14 },
				regions: { covered: 50, total: 80 },
			},
			{
				name: "crates/wire",
				language: "rust",
				lines: 100,
				coveredLines: 4,
				totalLines: 4,
				functions: { covered: 1, total: 1 },
				regions: { covered: 1, total: 1 },
			},
		],
	});
	assert.deepEqual(rustCoverage(null), { total: null, packages: [] });
	assert.deepEqual(rustCoverage('{"data":[]}'), { total: null, packages: [] });

	// A file without functions keeps its crate's lines, and the crate's functions are null.
	const partial = JSON.parse(rustReport([rustFile("/w/crates/os/src/lib.rs", [10, 5])]));
	delete partial.data[0].files[0].summary.functions;
	const [os] = rustCoverage(JSON.stringify(partial)).packages;
	assert.deepEqual(
		[os.coveredLines, os.functions, os.regions],
		[5, null, { covered: 1, total: 1 }]
	);
});

test("lists each Rust file under its crate, with the folder of its HTML page", () => {
	const root = "/home/runner/work/MaxHQ/MaxHQ";
	const report = rustReport([
		rustFile(`${root}/crates/core/src/lib.rs`, [100, 90], [10, 9], [50, 40]),
		rustFile(`${root}/crates/core/build.rs`, [8, 0], [1, 0], [2, 0]),
		rustFile(`${root}/apps/desktop/src-tauri/src/main.rs`, [10, 1], [2, 1], [5, 1]),
		rustFile("C:\\work\\crates\\wire\\src\\lib.rs", [4, 4]),
		rustFile("/elsewhere/build.rs", [6, 0]),
	]);
	assert.deepEqual(rustFiles(report), [
		{
			name: "apps/desktop/src-tauri",
			language: "rust",
			report: `rust/coverage${root}/apps/desktop/src-tauri`,
			files: [["src/main.rs", 1, 10, 1, 2, 1, 5]],
		},
		{
			name: "crates/core",
			language: "rust",
			report: `rust/coverage${root}/crates/core`,
			files: [
				["build.rs", 0, 8, 0, 1, 0, 2],
				["src/lib.rs", 90, 100, 9, 10, 40, 50],
			],
		},
		// A Windows path has no known page, so it links nowhere.
		{
			name: "crates/wire",
			language: "rust",
			report: null,
			files: [["src/lib.rs", 4, 4, 1, 1, 1, 1]],
		},
	]);
	assert.deepEqual(rustFiles(null), []);
});
test("counts tests from vitest, cargo and node --test", () => {
	assert.deepEqual(
		vitestCounts(
			JSON.stringify({
				numPassedTests: 2765,
				numFailedTests: 1,
				numPendingTests: 2,
				numTodoTests: 1,
			})
		),
		{ passed: 2765, failed: 1, skipped: 3 }
	);
	assert.equal(vitestCounts("{}"), null);
	assert.equal(vitestCounts(null), null);

	const cargo = [
		"     Running unittests src/lib.rs (target/llvm-cov-target/debug/deps/alpha-1)",
		"test result: ok. 2 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s",
		"\x1b[1m\x1b[32mtest result: FAILED. 10 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out\x1b[0m",
	].join("\n");
	assert.deepEqual(cargoTestCounts(cargo), { passed: 12, failed: 2, skipped: 1 });
	assert.equal(cargoTestCounts("error[E0425]: cannot find value `x`"), null);
	assert.equal(cargoTestCounts(null), null);

	const tap =
		"1..7\n# tests 7\n# suites 0\n# pass 5\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0\n";
	assert.deepEqual(nodeTestCounts(tap), { passed: 5, failed: 1, skipped: 1 });
	const spec = "ℹ tests 3\nℹ pass 3\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\n";
	assert.deepEqual(nodeTestCounts(spec), { passed: 3, failed: 0, skipped: 0 });
	assert.equal(nodeTestCounts("Error: Cannot find module"), null);
});

const clippyMessage = (file, line, text = "unneeded `return` statement") =>
	JSON.stringify({
		reason: "compiler-message",
		target: { kind: ["lib"] },
		message: {
			level: "warning",
			code: { code: "clippy::needless_return" },
			message: text,
			spans: [{ file_name: file, line_start: line, column_start: 1, is_primary: true }],
		},
	});

test("counts each clippy warning once", () => {
	const stream = [
		clippyMessage("crates/alpha/src/lib.rs", 1),
		JSON.stringify({ reason: "compiler-artifact" }),
		// The test build of the same crate reports it again.
		clippyMessage("crates/alpha/src/lib.rs", 1),
		clippyMessage("crates/alpha/src/lib.rs", 9),
		JSON.stringify({
			reason: "compiler-message",
			message: { level: "warning", message: "2 warnings emitted", spans: [] },
		}),
		JSON.stringify({
			reason: "compiler-message",
			message: { level: "error", message: "mismatched types", spans: [] },
		}),
		"not json",
		JSON.stringify({ reason: "build-finished", success: true }),
	].join("\n");
	assert.equal(clippyWarnings(stream), 2);
	assert.equal(clippyWarnings(clippyMessage("a.rs", 1)), null);
	assert.equal(clippyWarnings(null), null);
});

test("sums ESLint results and counts typecheck errors", () => {
	assert.deepEqual(
		eslintCounts(
			JSON.stringify([
				{ filePath: "a.ts", errorCount: 2, warningCount: 1 },
				{ filePath: "b.ts", errorCount: 0, warningCount: 3 },
			])
		),
		{ errors: 2, warnings: 4 }
	);
	assert.deepEqual(eslintCounts(null), { errors: null, warnings: null });
	assert.deepEqual(eslintCounts("Oops! Something went wrong!"), { errors: null, warnings: null });

	const log = [
		"apps/desktop typecheck$ tsc --noEmit",
		"apps/desktop typecheck: src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
		"packages/shared typecheck: src/b.ts:4:1 - error TS2304: Cannot find name 'x'.",
		"apps/mobile typecheck: Done",
	].join("\n");
	assert.equal(typecheckErrors(log), 2);
	assert.equal(typecheckErrors(""), 0);
	assert.equal(typecheckErrors(null), null);
});

test("counts advisories from cargo deny and pnpm audit", () => {
	const deny = [
		JSON.stringify({
			type: "diagnostic",
			fields: {
				code: "yanked",
				severity: "error",
				message: "detected yanked crate",
				labels: [
					{
						span: "pin-project-lite 0.2.17 registry+https://github.com/rust-lang/crates.io-index",
					},
				],
			},
		}),
		JSON.stringify({
			type: "diagnostic",
			fields: {
				code: "vulnerability",
				severity: "error",
				message: "a vulnerability",
				advisory: { id: "RUSTSEC-2026-0001" },
				labels: [{ span: "crate 1.0.0" }],
			},
		}),
		JSON.stringify({
			type: "diagnostic",
			fields: {
				code: "vulnerability",
				severity: "error",
				message: "a vulnerability",
				advisory: { id: "RUSTSEC-2026-0001" },
				labels: [{ span: "crate 1.0.0" }],
			},
		}),
		JSON.stringify({
			type: "diagnostic",
			fields: { code: "advisory-not-detected", severity: "warning", message: "ignored" },
		}),
		JSON.stringify({
			type: "diagnostic",
			fields: { code: "unmaintained", severity: "note", message: "allowed" },
		}),
		JSON.stringify({ type: "summary", fields: { advisories: { errors: 3, warnings: 1 } } }),
	].join("\n");
	assert.equal(cargoDenyAdvisories(deny), 2);
	assert.equal(cargoDenyAdvisories("error: failed to fetch advisory database"), null);
	assert.equal(cargoDenyAdvisories(null), null);

	assert.equal(
		pnpmAuditAdvisories(
			JSON.stringify({
				advisories: { 1: {}, 2: {} },
				metadata: {
					vulnerabilities: { info: 0, low: 1, moderate: 1, high: 2, critical: 1 },
				},
			})
		),
		5
	);
	assert.equal(pnpmAuditAdvisories(JSON.stringify({ advisories: { 1: {}, 2: {} } })), 2);
	assert.equal(pnpmAuditAdvisories("ERR_PNPM_AUDIT_BAD_RESPONSE"), null);
});

test("counts third-party dependencies in the lockfiles", () => {
	const cargoLock = [
		"version = 4",
		"",
		"[[package]]",
		'name = "maxhq-core"',
		'version = "0.1.8"',
		"",
		"[[package]]",
		'name = "serde"',
		'version = "1.0.0"',
		'source = "registry+https://github.com/rust-lang/crates.io-index"',
		"",
		"[[package]]",
		'name = "fork"',
		'source = "git+https://example.invalid/fork#abc"',
	].join("\n");
	assert.equal(cargoDependencies(cargoLock), 2);
	assert.equal(cargoDependencies(null), null);

	const pnpmLock = [
		"lockfileVersion: '9.0'",
		"",
		"importers:",
		"",
		"  .:",
		"    devDependencies:",
		"      prettier:",
		"        specifier: ^3",
		"",
		"packages:",
		"",
		"  '@babel/core@7.0.0':",
		"    resolution: {integrity: sha512-x}",
		"",
		"  prettier@3.0.0:",
		"    resolution: {integrity: sha512-y}",
		"    engines: {node: '>=14'}",
		"",
		"snapshots:",
		"",
		"  prettier@3.0.0: {}",
	].join("\n");
	assert.equal(pnpmDependencies(pnpmLock), 2);
	assert.equal(pnpmDependencies("lockfileVersion: '9.0'\n"), null);
	assert.equal(pnpmDependencies(null), null);
});

test("finds the app version in tauri.conf.json or Cargo", () => {
	const rootCargo = '[workspace]\nmembers = ["a"]\n\n[workspace.package]\nversion = "0.1.8"\n';
	assert.equal(
		appVersion({ tauriConf: '{"version":"1.2.3"}', desktopCargo: "", rootCargo }),
		"1.2.3"
	);
	assert.equal(
		appVersion({
			tauriConf: '{"version":"../package.json"}',
			desktopCargo: '[package]\nname = "x"\nversion = "0.9.0"\n',
			rootCargo,
		}),
		"0.9.0"
	);
	assert.equal(
		appVersion({
			tauriConf: "{}",
			desktopCargo:
				'[package]\nversion.workspace = true\n[dependencies.foo]\nversion = "9.9.9"\n',
			rootCargo,
		}),
		"0.1.8"
	);
	assert.equal(appVersion({ tauriConf: null, desktopCargo: null, rootCargo: null }), null);
});

test("measures the bundle's bytes and gzip bytes", async () => {
	const directory = await mkdtemp(join(tmpdir(), "bundle-"));
	try {
		assert.deepEqual(await bundleSize(join(directory, "missing")), {
			bytes: null,
			gzipBytes: null,
		});
		assert.deepEqual(await bundleSize(directory), { bytes: null, gzipBytes: null });
		await mkdir(join(directory, "assets"));
		await writeFile(join(directory, "index.html"), "a".repeat(1000));
		await writeFile(join(directory, "assets/app.js"), "b".repeat(3000));
		const size = await bundleSize(directory);
		assert.equal(size.bytes, 4000);
		assert.ok(size.gzipBytes > 0 && size.gzipBytes < 200);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

const repo = {
	appVersion: "0.1.8",
	linesOfCode: { rust: 10, typescript: 5 },
	files: 2,
	cargoDependencies: 700,
	npmDependencies: 1200,
	bundle: { bytes: null, gzipBytes: null },
};

const noReports = {
	typescriptCoverage: {},
	rustCoverage: null,
	vitest: {},
	cargoTest: null,
	nodeTest: null,
	clippy: null,
	eslint: null,
	typecheck: null,
	cargoDeny: null,
	pnpmAudit: null,
};

test("records null for every report that's missing", () => {
	assert.deepEqual(
		buildRecord({
			reports: noReports,
			repo,
			sha: "abc",
			date: "2026-12-02T00:00:00.000Z",
			runUrl: null,
		}),
		{
			version: 1,
			sha: "abc",
			date: "2026-12-02T00:00:00.000Z",
			runUrl: null,
			appVersion: "0.1.8",
			coverage: { typescript: null, rust: null, packages: [] },
			tests: {
				rust: null,
				typescript: null,
				scripts: null,
				failed: 0,
				skipped: 0,
				suites: [
					{
						name: "apps/desktop",
						runner: "vitest",
						passed: null,
						failed: null,
						skipped: null,
					},
					{
						name: "apps/mobile",
						runner: "vitest",
						passed: null,
						failed: null,
						skipped: null,
					},
					{
						name: "packages/shared",
						runner: "vitest",
						passed: null,
						failed: null,
						skipped: null,
					},
					{
						name: "workspace",
						runner: "cargo",
						passed: null,
						failed: null,
						skipped: null,
					},
					{ name: "scripts", runner: "node", passed: null, failed: null, skipped: null },
				],
			},
			lint: { clippyWarnings: null, eslintErrors: null, eslintWarnings: null },
			typecheckErrors: null,
			advisories: { rust: null, npm: null },
			size: {
				linesOfCode: { rust: 10, typescript: 5 },
				files: 2,
				desktopBundleBytes: null,
				desktopBundleGzipBytes: null,
			},
			dependencies: { cargo: 700, npm: 1200 },
		}
	);
});

test("adds TypeScript tests only when every package ran, and sums failures from all", () => {
	const vitest = (passed, failed) =>
		JSON.stringify({ numPassedTests: passed, numFailedTests: failed, numPendingTests: 0 });
	const record = buildRecord({
		reports: {
			...noReports,
			vitest: { desktop: vitest(10, 1), shared: vitest(20, 0) },
			cargoTest: "test result: FAILED. 3 passed; 2 failed; 1 ignored;",
		},
		repo,
		sha: "abc",
		date: "2026-12-02T00:00:00.000Z",
		runUrl: null,
	});
	assert.deepEqual(record.tests, {
		rust: 3,
		typescript: null,
		scripts: null,
		failed: 3,
		skipped: 1,
		suites: [
			{ name: "apps/desktop", runner: "vitest", passed: 10, failed: 1, skipped: 0 },
			{ name: "apps/mobile", runner: "vitest", passed: null, failed: null, skipped: null },
			{ name: "packages/shared", runner: "vitest", passed: 20, failed: 0, skipped: 0 },
			{ name: "workspace", runner: "cargo", passed: 3, failed: 2, skipped: 1 },
			{ name: "scripts", runner: "node", passed: null, failed: null, skipped: null },
		],
	});
	const all = buildRecord({
		reports: {
			...noReports,
			vitest: { desktop: vitest(10, 0), mobile: vitest(5, 0), shared: vitest(20, 0) },
		},
		repo,
		sha: "abc",
		date: "2026-12-02T00:00:00.000Z",
		runUrl: null,
	});
	assert.equal(all.tests.typescript, 35);
});

test("builds files.json from the coverage reports, one file per line", () => {
	const files = buildFiles({
		reports: {
			...noReports,
			typescriptCoverage: {
				shared: summary([1, 2], [1, 2], [1, 2], [1, 2], {
					"/w/packages/shared/src/a.ts": entry([1, 2], [1, 2], [1, 2], [0, 0]),
				}),
			},
			rustCoverage: rustReport([
				rustFile("/w/crates/core/src/lib.rs", [10, 5], [2, 1], [4, 2]),
			]),
		},
		sha: "abc",
		date: "2026-12-02T00:00:00.000Z",
	});
	assert.deepEqual(files, {
		version: 1,
		sha: "abc",
		date: "2026-12-02T00:00:00.000Z",
		packages: [
			{
				name: "packages/shared",
				language: "typescript",
				report: "typescript/shared",
				files: [["src/a.ts", 1, 2, 1, 2, 0, 0, 1, 2]],
			},
			{
				name: "crates/core",
				language: "rust",
				report: "rust/coverage/w/crates/core",
				files: [["src/lib.rs", 5, 10, 1, 2, 2, 4]],
			},
		],
	});
	const text = filesJson(files);
	assert.deepEqual(JSON.parse(text), files);
	assert.ok(text.endsWith("}\n"));
	assert.ok(text.includes('\n\t\t\t\t["src/a.ts",1,2,1,2,0,0,1,2]\n'));
	assert.ok(text.includes('\n\t\t\t\t["src/lib.rs",5,10,1,2,2,4]\n'));

	const none = buildFiles({ reports: noReports, sha: "abc", date: "2026-12-02T00:00:00.000Z" });
	assert.deepEqual(none.packages, []);
	assert.deepEqual(JSON.parse(filesJson(none)), none);
	const empty = { ...files, packages: [{ ...files.packages[0], files: [] }] };
	assert.deepEqual(JSON.parse(filesJson(empty)), empty);
});

test("keeps one record per commit, oldest first, at most a thousand", () => {
	const record = (sha, date) => ({ version: 1, sha, date });
	let history = mergeHistory(null, record("b", "2026-12-02T00:00:00.000Z"));
	history = mergeHistory(history, record("a", "2026-12-01T00:00:00.000Z"));
	history = mergeHistory(history, {
		...record("b", "2026-12-02T00:00:00.000Z"),
		runUrl: "again",
	});
	assert.deepEqual(
		history.records.map((entry) => [entry.sha, entry.runUrl ?? null]),
		[
			["a", null],
			["b", "again"],
		]
	);
	assert.deepEqual(mergeHistory({ version: 2 }, record("c", "x")).records.length, 1);

	const many = {
		version: 1,
		records: Array.from({ length: HISTORY_RECORDS }, (_, index) =>
			record(`s${index}`, new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString())
		),
	};
	const capped = mergeHistory(many, record("new", "2027-01-01T00:00:00.000Z"));
	assert.equal(capped.records.length, HISTORY_RECORDS);
	assert.equal(capped.records[0].sha, "s1");
	assert.equal(capped.records.at(-1).sha, "new");
});

test("reads the report folder and writes latest.json, history.json and files.json", async () => {
	const base = await mkdtemp(join(tmpdir(), "quality-"));
	try {
		const reports = join(base, "reports");
		const write = async (path, text) => {
			await mkdir(dirname(join(reports, path)), { recursive: true });
			await writeFile(join(reports, path), text);
		};
		await write(
			REPORTS.typescriptCoverage("shared"),
			summary([1, 2], [1, 2], [1, 2], [1, 2], {
				[`${base}/packages/shared/src/a.ts`]: entry([1, 2], [1, 2], [1, 2], [1, 2]),
			})
		);
		await write(REPORTS.eslint, "[]");
		await write(REPORTS.typecheck, "");
		await write(REPORTS.nodeTest, "# pass 4\n# fail 0\n");
		// A folder where a file should be reads as missing.
		await mkdir(join(reports, REPORTS.cargoTest), { recursive: true });

		const read = await readReports(reports);
		assert.equal(read.cargoTest, null);
		assert.equal(read.typescriptCoverage.desktop, null);

		const out = join(base, "data");
		const root = join(base, "repo");
		await mkdir(join(root, "apps/desktop/dist"), { recursive: true });
		await writeFile(join(root, "apps/desktop/dist/index.html"), "<html></html>");
		await writeFile(join(root, "Cargo.toml"), '[workspace.package]\nversion = "0.2.0"\n');

		await run({
			reports,
			out,
			root,
			sha: "abc",
			date: "2026-12-02T10:00:00+01:00",
			runUrl: "https://example.invalid/runs/1",
		});
		const { record } = await run({
			reports,
			out,
			root,
			sha: "def",
			date: "not a date",
			now: new Date("2026-12-03T00:00:00Z"),
		});
		assert.equal(record.date, "2026-12-03T00:00:00.000Z");
		assert.equal(record.runUrl, null);

		const latest = JSON.parse(await readFile(join(out, "quality/latest.json"), "utf8"));
		const history = JSON.parse(await readFile(join(out, "quality/history.json"), "utf8"));
		assert.equal(latest.sha, "def");
		assert.deepEqual(
			history.records.map((entry) => [entry.sha, entry.date]),
			[
				["abc", "2026-12-02T09:00:00.000Z"],
				["def", "2026-12-03T00:00:00.000Z"],
			]
		);
		assert.equal(latest.appVersion, "0.2.0");
		assert.equal(latest.tests.scripts, 4);
		assert.equal(latest.lint.eslintErrors, 0);
		assert.equal(latest.typecheckErrors, 0);
		assert.equal(latest.size.desktopBundleBytes, 13);
		assert.deepEqual(latest.size.linesOfCode, {});
		assert.equal(latest.size.files, 0);
		assert.deepEqual(
			latest.coverage.packages.map((entry) => entry.name),
			["packages/shared"]
		);
		const files = JSON.parse(await readFile(join(out, "quality/files.json"), "utf8"));
		assert.deepEqual([files.sha, files.date], ["def", "2026-12-03T00:00:00.000Z"]);
		assert.deepEqual(files.packages, [
			{
				name: "packages/shared",
				language: "typescript",
				report: "typescript/shared",
				files: [["src/a.ts", 1, 2, 1, 2, 1, 2, 1, 2]],
			},
		]);

		// No reports folder at all still writes a record, and replaces the
		// files with none.
		const { record: bare } = await run({ out, root, sha: "ghi", date: "2026-12-04T00:00:00Z" });
		assert.equal(bare.coverage.packages.length, 0);
		assert.equal(bare.tests.scripts, null);
		const after = JSON.parse(await readFile(join(out, "quality/files.json"), "utf8"));
		assert.deepEqual([after.sha, after.packages], ["ghi", []]);
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});
