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
	buildRecord,
	bundleSize,
	cargoDenyAdvisories,
	cargoDependencies,
	cargoTestCounts,
	clippyWarnings,
	eslintCounts,
	mergeHistory,
	nodeTestCounts,
	percent,
	pnpmAuditAdvisories,
	pnpmDependencies,
	readReports,
	run,
	rustCoverage,
	typecheckErrors,
	typescriptCoverage,
	vitestCounts,
} from "./quality.mjs";

const summary = (lines, statements, functions, branches) =>
	JSON.stringify({
		total: {
			lines: { total: lines[1], covered: lines[0], skipped: 0, pct: 0 },
			statements: { total: statements[1], covered: statements[0], skipped: 0, pct: 0 },
			functions: { total: functions[1], covered: functions[0], skipped: 0, pct: 0 },
			branches: { total: branches[1], covered: branches[0], skipped: 0, pct: 0 },
		},
	});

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
		},
		{ name: "apps/mobile", language: "typescript", lines: 0, coveredLines: 0, totalLines: 100 },
		{
			name: "packages/shared",
			language: "typescript",
			lines: 100,
			coveredLines: 200,
			totalLines: 200,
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
});

test("reads Rust coverage and groups it by crate", () => {
	const file = (filename, count, covered) => ({
		filename,
		summary: { lines: { count, covered, percent: 0 } },
	});
	const report = JSON.stringify({
		type: "llvm.coverage.json.export",
		version: "3.1.0",
		data: [
			{
				files: [
					file("/home/runner/work/MaxHQ/MaxHQ/crates/core/src/lib.rs", 100, 90),
					file("/home/runner/work/MaxHQ/MaxHQ/crates/core/src/a.rs", 100, 50),
					file("/home/runner/work/MaxHQ/MaxHQ/apps/desktop/src-tauri/src/main.rs", 10, 1),
					file("C:\\work\\crates\\wire\\src\\lib.rs", 4, 4),
					file("/elsewhere/build.rs", 6, 0),
				],
				totals: {
					lines: { count: 220, covered: 145, percent: 65.9 },
					functions: { count: 30, covered: 20, percent: 66.7 },
					regions: { count: 400, covered: 300, notcovered: 100, percent: 75 },
				},
			},
		],
	});
	assert.deepEqual(rustCoverage(report), {
		total: { lines: 65.9, functions: 66.7, regions: 75 },
		packages: [
			{
				name: "apps/desktop/src-tauri",
				language: "rust",
				lines: 10,
				coveredLines: 1,
				totalLines: 10,
			},
			{
				name: "crates/core",
				language: "rust",
				lines: 70,
				coveredLines: 140,
				totalLines: 200,
			},
			{ name: "crates/wire", language: "rust", lines: 100, coveredLines: 4, totalLines: 4 },
		],
	});
	assert.deepEqual(rustCoverage(null), { total: null, packages: [] });
	assert.deepEqual(rustCoverage('{"data":[]}'), { total: null, packages: [] });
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
			tests: { rust: null, typescript: null, scripts: null, failed: 0, skipped: 0 },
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

test("reads the report folder and writes latest.json and history.json", async () => {
	const base = await mkdtemp(join(tmpdir(), "quality-"));
	try {
		const reports = join(base, "reports");
		const write = async (path, text) => {
			await mkdir(dirname(join(reports, path)), { recursive: true });
			await writeFile(join(reports, path), text);
		};
		await write(REPORTS.typescriptCoverage("shared"), summary([1, 2], [1, 2], [1, 2], [1, 2]));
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

		// No reports folder at all still writes a record.
		const { record: bare } = await run({ out, root, sha: "ghi", date: "2026-12-04T00:00:00Z" });
		assert.equal(bare.coverage.packages.length, 0);
		assert.equal(bare.tests.scripts, null);
	} finally {
		await rm(base, { recursive: true, force: true });
	}
});
