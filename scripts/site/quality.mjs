// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Turns the reports quality.yml collects into one code-quality record for the
// website, and adds it to the record history kept on the site-data branch.
//
//   node scripts/site/quality.mjs --reports <dir> --out <dataDir> [--root <repo>]
//     [--sha <sha>] [--date <iso>] [--run-url <url>]
//
// Every input is optional. A report that's missing or can't be read becomes
// null in the record, so one failed measure never loses the others. The
// report files, relative to --reports:
//
//   coverage/typescript/desktop/coverage-summary.json  vitest --coverage, json-summary reporter,
//   coverage/typescript/mobile/coverage-summary.json   one per package
//   coverage/typescript/shared/coverage-summary.json
//   coverage/rust/summary.json                         cargo llvm-cov report --json --summary-only
//   tests/vitest-desktop.json                          vitest --reporter=json, one per package
//   tests/vitest-mobile.json
//   tests/vitest-shared.json
//   tests/cargo-test.log                               cargo llvm-cov's test output (cargo test)
//   tests/node-test.log                                node --test --test-reporter=tap
//   lint/clippy.json                                   cargo clippy --message-format=json (stdout)
//   lint/eslint.json                                   eslint -f json
//   typecheck.log                                      pnpm typecheck, stdout and stderr
//   advisories/cargo-deny.json                         cargo deny --format json check advisories (stderr)
//   advisories/pnpm-audit.json                         pnpm audit --json
//
// And from the checkout at --root (default: the current directory):
//
//   apps/desktop/src-tauri/tauri.conf.json, apps/desktop/src-tauri/Cargo.toml
//   and Cargo.toml                                     the app's version
//   the files git tracks                               lines of code, through loc.mjs
//   Cargo.lock, pnpm-lock.yaml                         dependency counts
//   apps/desktop/dist/                                 the desktop bundle's size, if it was built
//
// Writes <dataDir>/quality/latest.json (the record) and
// <dataDir>/quality/history.json (every record, oldest first).

import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { countRepository } from "./loc.mjs";

export const HISTORY_RECORDS = 1000;

/** The TypeScript packages, by the folder their reports go in. */
export const TYPESCRIPT_PACKAGES = [
	{ report: "desktop", name: "apps/desktop" },
	{ report: "mobile", name: "apps/mobile" },
	{ report: "shared", name: "packages/shared" },
];

export const REPORTS = {
	typescriptCoverage: (report) => `coverage/typescript/${report}/coverage-summary.json`,
	rustCoverage: "coverage/rust/summary.json",
	vitest: (report) => `tests/vitest-${report}.json`,
	cargoTest: "tests/cargo-test.log",
	nodeTest: "tests/node-test.log",
	clippy: "lint/clippy.json",
	eslint: "lint/eslint.json",
	typecheck: "typecheck.log",
	cargoDeny: "advisories/cargo-deny.json",
	pnpmAudit: "advisories/pnpm-audit.json",
};

// Colour codes in the logs: ESC, [, numbers, a letter. Built from a string
// because a control character in a regex literal reads as a typo.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

/** A percentage with one decimal. Nothing to cover counts as fully covered. */
export const percent = (covered, total) =>
	total > 0 ? Math.round((covered / total) * 1000) / 10 : 100;

const parseJson = (text) => {
	if (text === null) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

// Splits a stream of JSON lines, skipping anything that isn't JSON.
const jsonLines = (text) =>
	text.split("\n").flatMap((line) => {
		const trimmed = line.trim();
		if (!trimmed.startsWith("{")) return [];
		try {
			return [JSON.parse(trimmed)];
		} catch {
			return [];
		}
	});

const isCount = (value) => Number.isFinite(value) && value >= 0;

// One metric of an istanbul summary: { total, covered }.
const metric = (summary, name) => {
	const entry = summary?.total?.[name];
	return isCount(entry?.total) && isCount(entry?.covered) ? entry : null;
};

/**
 * Coverage of the TypeScript packages from their coverage-summary.json texts,
 * keyed by package name. The total weighs each package by its size, and is
 * null unless every package reported, so a missing one never shows as a jump.
 */
export const typescriptCoverage = (summaries) => {
	const packages = [];
	const sums = {
		lines: [0, 0],
		statements: [0, 0],
		functions: [0, 0],
		branches: [0, 0],
	};
	let complete = true;
	for (const { name } of TYPESCRIPT_PACKAGES) {
		const summary = parseJson(summaries[name] ?? null);
		const metrics = Object.fromEntries(
			Object.keys(sums).map((key) => [key, metric(summary, key)])
		);
		if (Object.values(metrics).some((value) => !value)) {
			complete = false;
			if (!metrics.lines) continue;
		}
		for (const [key, value] of Object.entries(metrics)) {
			if (!value) continue;
			sums[key][0] += value.covered;
			sums[key][1] += value.total;
		}
		packages.push({
			name,
			language: "typescript",
			lines: percent(metrics.lines.covered, metrics.lines.total),
			coveredLines: metrics.lines.covered,
			totalLines: metrics.lines.total,
		});
	}
	const total = complete
		? Object.fromEntries(
				Object.entries(sums).map(([key, [covered, all]]) => [key, percent(covered, all)])
			)
		: null;
	return { total, packages };
};

// The package a covered file belongs to, from its path.
const rustPackageOf = (filename) => {
	const path = filename.replaceAll("\\", "/");
	return /(?:^|\/)(crates\/[^/]+|apps\/desktop\/src-tauri)\//.exec(path)?.[1] ?? null;
};

/**
 * Rust coverage from `cargo llvm-cov report --json --summary-only`, with one
 * entry per crate.
 */
export const rustCoverage = (text) => {
	const report = parseJson(text);
	const data = Array.isArray(report?.data) ? report.data[0] : null;
	const totals = data?.totals;
	const lines = totals?.lines;
	const functions = totals?.functions;
	const regions = totals?.regions;
	if (
		![lines, functions, regions].every(
			(entry) => isCount(entry?.count) && isCount(entry?.covered)
		)
	)
		return { total: null, packages: [] };
	const crates = new Map();
	for (const file of Array.isArray(data.files) ? data.files : []) {
		const name = rustPackageOf(String(file?.filename ?? ""));
		const fileLines = file?.summary?.lines;
		if (!name || !isCount(fileLines?.count) || !isCount(fileLines?.covered)) continue;
		const entry = crates.get(name) ?? { covered: 0, total: 0 };
		entry.covered += fileLines.covered;
		entry.total += fileLines.count;
		crates.set(name, entry);
	}
	return {
		total: {
			lines: percent(lines.covered, lines.count),
			functions: percent(functions.covered, functions.count),
			regions: percent(regions.covered, regions.count),
		},
		packages: [...crates.entries()]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([name, { covered, total }]) => ({
				name,
				language: "rust",
				lines: percent(covered, total),
				coveredLines: covered,
				totalLines: total,
			})),
	};
};

/** Passed, failed and skipped tests in one vitest JSON report, or null. */
export const vitestCounts = (text) => {
	const report = parseJson(text);
	if (!isCount(report?.numPassedTests) || !isCount(report?.numFailedTests)) return null;
	return {
		passed: report.numPassedTests,
		failed: report.numFailedTests,
		skipped:
			(isCount(report.numPendingTests) ? report.numPendingTests : 0) +
			(isCount(report.numTodoTests) ? report.numTodoTests : 0),
	};
};

/** Sums cargo test's `test result:` lines, or null when there are none. */
export const cargoTestCounts = (text) => {
	if (text === null) return null;
	let found = false;
	const counts = { passed: 0, failed: 0, skipped: 0 };
	const pattern = /test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g;
	for (const match of text.replace(ANSI, "").matchAll(pattern)) {
		found = true;
		counts.passed += Number(match[1]);
		counts.failed += Number(match[2]);
		counts.skipped += Number(match[3]);
	}
	return found ? counts : null;
};

/**
 * Counts from a `node --test` log: the TAP reporter's `# pass N` lines, or the
 * spec reporter's `ℹ pass N`. Null without a pass line.
 */
export const nodeTestCounts = (text) => {
	if (text === null) return null;
	const clean = text.replace(ANSI, "");
	const count = (name) => {
		const match = new RegExp(`^(?:#|ℹ) ${name} (\\d+)\\s*$`, "m").exec(clean);
		return match ? Number(match[1]) : null;
	};
	const passed = count("pass");
	if (passed === null) return null;
	return {
		passed,
		failed: (count("fail") ?? 0) + (count("cancelled") ?? 0),
		skipped: (count("skipped") ?? 0) + (count("todo") ?? 0),
	};
};

/**
 * Clippy warnings in a --message-format=json stream. Cargo checks a crate's
 * library and its tests separately, so the same warning can come twice; one
 * span counts once. Null when the stream never says the build finished.
 */
export const clippyWarnings = (text) => {
	if (text === null) return null;
	const messages = jsonLines(text);
	if (!messages.some((message) => message.reason === "build-finished")) return null;
	const seen = new Set();
	for (const { reason, message } of messages) {
		if (reason !== "compiler-message" || message?.level !== "warning") continue;
		const span = (message.spans ?? []).find((entry) => entry.is_primary) ?? message.spans?.[0];
		// rustc's "N warnings emitted" lines have no span and repeat the count.
		if (!span && /warnings? (emitted|generated)/.test(message.message ?? "")) continue;
		seen.add(
			JSON.stringify([
				message.code?.code ?? null,
				message.message,
				span ? [span.file_name, span.line_start, span.column_start] : null,
			])
		);
	}
	return seen.size;
};

/** ESLint's errors and warnings from its JSON output. */
export const eslintCounts = (text) => {
	const results = parseJson(text);
	if (!Array.isArray(results)) return { errors: null, warnings: null };
	let errors = 0;
	let warnings = 0;
	for (const result of results) {
		if (isCount(result?.errorCount)) errors += result.errorCount;
		if (isCount(result?.warningCount)) warnings += result.warningCount;
	}
	return { errors, warnings };
};

/** TypeScript errors in a typecheck log, one per `error TSnnnn` line. */
export const typecheckErrors = (text) => {
	if (text === null) return null;
	return text
		.replace(ANSI, "")
		.split("\n")
		.filter((line) => /\berror TS\d+/.test(line)).length;
};

const ADVISORY_CODES = new Set(["vulnerability", "unmaintained", "unsound", "notice", "yanked"]);

/**
 * Advisories cargo deny reports as errors or warnings: vulnerabilities,
 * unmaintained, unsound and yanked crates. Null without its summary line,
 * which means the check never finished.
 */
export const cargoDenyAdvisories = (text) => {
	if (text === null) return null;
	const entries = jsonLines(text);
	if (!entries.some((entry) => entry.type === "summary")) return null;
	const seen = new Set();
	for (const { type, fields } of entries) {
		if (type !== "diagnostic") continue;
		if (fields?.severity !== "error" && fields?.severity !== "warning") continue;
		if (!fields.advisory && !ADVISORY_CODES.has(fields.code)) continue;
		const id = fields.advisory?.id ?? fields.code;
		const where = fields.labels?.[0]?.span ?? fields.message;
		seen.add(`${id} ${where}`);
	}
	return seen.size;
};

/** Vulnerabilities `pnpm audit --json` found, summed over its severities. */
export const pnpmAuditAdvisories = (text) => {
	const report = parseJson(text);
	const counts = report?.metadata?.vulnerabilities;
	if (counts && typeof counts === "object") {
		const values = Object.values(counts).filter(isCount);
		if (values.length) return values.reduce((sum, value) => sum + value, 0);
	}
	if (report?.advisories && typeof report.advisories === "object")
		return Object.keys(report.advisories).length;
	return null;
};

/**
 * Third-party crates in Cargo.lock. The workspace's own crates have no
 * `source`, so they don't count.
 */
export const cargoDependencies = (text) => {
	if (text === null) return null;
	return text
		.split(/^\[\[package\]\]$/m)
		.slice(1)
		.filter((block) => /^source = /m.test(block)).length;
};

/**
 * Packages in pnpm-lock.yaml: the keys under each top-level `packages:`. The
 * workspace's own packages sit under `importers:` instead.
 */
export const pnpmDependencies = (text) => {
	if (text === null) return null;
	let inPackages = false;
	let found = false;
	let count = 0;
	for (const line of text.split("\n")) {
		if (/^\S/.test(line)) {
			inPackages = /^packages:\s*$/.test(line);
			found ||= inPackages;
			continue;
		}
		if (inPackages && /^ {2}[^\s#].*:(\s.*)?$/.test(line)) count++;
	}
	return found ? count : null;
};

const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

// A plain string value in one section of a TOML file.
const tomlString = (text, section, key) => {
	let inSection = false;
	for (const line of (text ?? "").split("\n")) {
		const header = /^\s*\[([^\]]+)\]\s*(#.*)?$/.exec(line);
		if (header) inSection = header[1].trim() === section;
		else if (inSection) {
			const value = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line)?.[1];
			if (value !== undefined) return value;
		}
	}
	return null;
};

/**
 * The app's version: tauri.conf.json's, else the desktop crate's, else the
 * workspace's in the root Cargo.toml.
 */
export const appVersion = ({ tauriConf, desktopCargo, rootCargo }) => {
	const candidates = [
		parseJson(tauriConf)?.version,
		tomlString(desktopCargo, "package", "version"),
		tomlString(rootCargo, "workspace.package", "version"),
	];
	return candidates.find((value) => typeof value === "string" && SEMVER.test(value)) ?? null;
};

/** Bytes and gzip bytes of every file under `directory`, or nulls. */
export const bundleSize = async (directory) => {
	let bytes = 0;
	let gzipBytes = 0;
	let files = 0;
	const walk = async (path) => {
		for (const entry of await readdir(path, { withFileTypes: true })) {
			const child = join(path, entry.name);
			if (entry.isDirectory()) await walk(child);
			else if (entry.isFile()) {
				const content = await readFile(child);
				bytes += content.length;
				gzipBytes += gzipSync(content).length;
				files++;
			}
		}
	};
	try {
		await walk(directory);
	} catch {
		return { bytes: null, gzipBytes: null };
	}
	return files ? { bytes, gzipBytes } : { bytes: null, gzipBytes: null };
};

/**
 * Builds the record from report texts (null for a missing one) and facts
 * about the checkout.
 */
export const buildRecord = ({ reports, repo, sha, date, runUrl }) => {
	const typescript = typescriptCoverage(
		Object.fromEntries(
			TYPESCRIPT_PACKAGES.map(({ report, name }) => [
				name,
				reports.typescriptCoverage[report],
			])
		)
	);
	const rust = rustCoverage(reports.rustCoverage);

	const vitest = TYPESCRIPT_PACKAGES.map(({ report }) => vitestCounts(reports.vitest[report]));
	const cargo = cargoTestCounts(reports.cargoTest);
	const node = nodeTestCounts(reports.nodeTest);
	const ran = [...vitest, cargo, node].filter(Boolean);

	const eslint = eslintCounts(reports.eslint);
	return {
		version: 1,
		sha,
		date,
		runUrl,
		appVersion: repo.appVersion,
		coverage: {
			typescript: typescript.total,
			rust: rust.total,
			packages: [...typescript.packages, ...rust.packages],
		},
		tests: {
			rust: cargo?.passed ?? null,
			// A total from some packages would read as tests disappearing.
			typescript: vitest.every(Boolean)
				? vitest.reduce((sum, counts) => sum + counts.passed, 0)
				: null,
			scripts: node?.passed ?? null,
			failed: ran.reduce((sum, counts) => sum + counts.failed, 0),
			skipped: ran.reduce((sum, counts) => sum + counts.skipped, 0),
		},
		lint: {
			clippyWarnings: clippyWarnings(reports.clippy),
			eslintErrors: eslint.errors,
			eslintWarnings: eslint.warnings,
		},
		typecheckErrors: typecheckErrors(reports.typecheck),
		advisories: {
			rust: cargoDenyAdvisories(reports.cargoDeny),
			npm: pnpmAuditAdvisories(reports.pnpmAudit),
		},
		size: {
			linesOfCode: repo.linesOfCode,
			files: repo.files,
			desktopBundleBytes: repo.bundle.bytes,
			desktopBundleGzipBytes: repo.bundle.gzipBytes,
		},
		dependencies: { cargo: repo.cargoDependencies, npm: repo.npmDependencies },
	};
};

const isHistory = (value) =>
	value !== null &&
	typeof value === "object" &&
	value.version === 1 &&
	Array.isArray(value.records) &&
	value.records.every((record) => record && typeof record === "object");

/**
 * Adds `record` to `history`: a record for the same commit is replaced, the
 * oldest comes first, and the newest HISTORY_RECORDS stay. A history this
 * script didn't write starts over.
 */
export const mergeHistory = (history, record) => {
	const records = (isHistory(history) ? history.records : []).filter(
		(entry) => entry.sha !== record.sha
	);
	records.push(record);
	// A stable sort keeps commits with the same time in the order they came.
	records.sort((a, b) => String(a.date).localeCompare(String(b.date)));
	return { version: 1, records: records.slice(-HISTORY_RECORDS) };
};

const readText = async (path) => {
	try {
		if (!(await stat(path)).isFile()) return null;
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
};

/** Reads every report file under `directory`; a missing one is null. */
export const readReports = async (directory) => {
	const read = (path) => (directory ? readText(join(directory, path)) : Promise.resolve(null));
	const perPackage = async (pathOf) =>
		Object.fromEntries(
			await Promise.all(
				TYPESCRIPT_PACKAGES.map(async ({ report }) => [report, await read(pathOf(report))])
			)
		);
	return {
		typescriptCoverage: await perPackage(REPORTS.typescriptCoverage),
		rustCoverage: await read(REPORTS.rustCoverage),
		vitest: await perPackage(REPORTS.vitest),
		cargoTest: await read(REPORTS.cargoTest),
		nodeTest: await read(REPORTS.nodeTest),
		clippy: await read(REPORTS.clippy),
		eslint: await read(REPORTS.eslint),
		typecheck: await read(REPORTS.typecheck),
		cargoDeny: await read(REPORTS.cargoDeny),
		pnpmAudit: await read(REPORTS.pnpmAudit),
	};
};

const gitEnv = () =>
	Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

/** Facts about the checkout at `root` that need no report. */
export const readRepository = async (root) => {
	const read = (path) => readText(join(root, path));
	let loc = { linesOfCode: {}, files: 0 };
	try {
		loc = countRepository({ root });
	} catch {
		// Not a git checkout: the record says nothing about its size.
	}
	return {
		appVersion: appVersion({
			tauriConf: await read("apps/desktop/src-tauri/tauri.conf.json"),
			desktopCargo: await read("apps/desktop/src-tauri/Cargo.toml"),
			rootCargo: await read("Cargo.toml"),
		}),
		linesOfCode: loc.linesOfCode,
		files: loc.files,
		cargoDependencies: cargoDependencies(await read("Cargo.lock")),
		npmDependencies: pnpmDependencies(await read("pnpm-lock.yaml")),
		bundle: await bundleSize(join(root, "apps/desktop/dist")),
	};
};

const headOf = (root) => {
	try {
		return execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
			env: gitEnv(),
			stdio: ["ignore", "pipe", "pipe"],
		})
			.toString()
			.trim();
	} catch {
		return null;
	}
};

const isoDate = (value, fallback) => {
	const parsed = value ? new Date(value) : null;
	return parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : fallback;
};

const readJson = async (path) => parseJson(await readText(path));
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, "\t") + "\n");

/** Builds the record and writes latest.json and history.json under `out`. */
export const run = async ({
	reports,
	out,
	root = process.cwd(),
	sha,
	date,
	runUrl,
	now = new Date(),
}) => {
	const record = buildRecord({
		reports: await readReports(reports),
		repo: await readRepository(root),
		sha: sha || headOf(root),
		date: isoDate(date, now.toISOString()),
		runUrl: runUrl || null,
	});
	const directory = join(out, "quality");
	await mkdir(directory, { recursive: true });
	const history = mergeHistory(await readJson(join(directory, "history.json")), record);
	await writeJson(join(directory, "latest.json"), record);
	await writeJson(join(directory, "history.json"), history);
	return { record, history };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { values } = parseArgs({
		options: {
			reports: { type: "string" },
			out: { type: "string" },
			root: { type: "string" },
			sha: { type: "string" },
			date: { type: "string" },
			"run-url": { type: "string" },
		},
	});
	if (!values.out) {
		console.error(
			"Usage: node scripts/site/quality.mjs --out <dataDir> [--reports <dir>] [--root <repo>] [--sha <sha>] [--date <iso>] [--run-url <url>]"
		);
		process.exit(2);
	}
	const { record, history } = await run({
		reports: values.reports && resolve(values.reports),
		out: resolve(values.out),
		root: resolve(values.root ?? "."),
		sha: values.sha,
		date: values.date,
		runUrl: values["run-url"],
	});
	const missing = [];
	const walk = (value, path) => {
		if (value === null) missing.push(path);
		else if (value && typeof value === "object" && !Array.isArray(value))
			for (const [key, child] of Object.entries(value))
				walk(child, path ? `${path}.${key}` : key);
	};
	walk(record, "");
	console.log(
		`Recorded ${record.sha ?? "an unknown commit"}; history has ${history.records.length} records.`
	);
	if (missing.length) console.log(`Not measured: ${missing.join(", ")}.`);
}
