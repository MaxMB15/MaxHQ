// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
	BUILDS,
	FULL,
	HIDDEN,
	NOT_ON_WINDOWS,
	affected,
	changedFiles,
	commands,
	dependents,
	githubOutput,
	matches,
	readWorkspace,
	summary,
} from "./affected.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts/affected.mjs");

// The real graph, so a new crate or dependency is covered without a fixture.
const workspace = readWorkspace(root);
const crateNames = workspace.crates.map((crate) => crate.name);

// Sorts crate names the way the plan lists them.
const order = (a, b) => crateNames.indexOf(a) - crateNames.indexOf(b);

/** The plan for `paths`, with every path still on disk unless `exists` says otherwise. */
const plan = (paths, options = {}) =>
	affected(paths, workspace, { exists: () => true, ...options });

const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
	.split("\n")
	.filter(Boolean);

test("folders, names with * and exact paths match", () => {
	assert.ok(matches("guide/", "guide/map.json"));
	assert.ok(!matches("guide/", "apps/guide/map.json"));
	assert.ok(matches("rust-toolchain*", "rust-toolchain.toml"));
	assert.ok(matches("spec/workflow/v1/*.json", "spec/workflow/v1/run.schema.json"));
	assert.ok(!matches("spec/workflow/v1/*.json", "spec/workflow/v1/examples/a.json"));
	assert.ok(matches("Cargo.lock", "Cargo.lock"));
	assert.ok(!matches("Cargo.toml", "crates/core/Cargo.toml"));
});

test("a dev-dependency's user is checked but not followed", () => {
	const users = new Map([
		[
			"a",
			[
				{ name: "b", dev: false },
				{ name: "d", dev: true },
			],
		],
		["b", [{ name: "c", dev: false }]],
		["d", [{ name: "e", dev: false }]],
	]);
	assert.deepEqual([...dependents(["a"], users)].sort(), ["a", "b", "c", "d"]);
	// What the change builds into leaves the tests out.
	assert.deepEqual([...dependents(["a"], users, { dev: false })].sort(), ["a", "b", "c"]);
	// A normal edge from elsewhere still follows it.
	users.get("b").push({ name: "d", dev: false });
	assert.deepEqual([...dependents(["a"], users)].sort(), ["a", "b", "c", "d", "e"]);
});

test("a path in each crate checks that crate", () => {
	assert.ok(crateNames.length >= 14, `only ${crateNames.length} crates`);
	for (const crate of workspace.crates) {
		const result = plan([`${crate.dir}/src/new_module.rs`]);
		assert.ok(result.rust.includes(crate.name), `${crate.dir} misses ${crate.name}`);
		assert.deepEqual(result.ts, {}, `${crate.dir} reaches a pnpm package`);
		assert.equal(result.full, false);
	}
});

test("a protocol change reaches the daemon, the app, the phone and the Tauri crate", () => {
	const { rust } = plan(["crates/protocol/src/model.rs"]);
	for (const name of ["maxd", "maxhq-app", "maxhq-mobile", "maxhq-desktop", "maxhq-core"]) {
		assert.ok(rust.includes(name), `misses ${name}`);
	}
	// Crates the protocol doesn't reach stay out.
	for (const name of ["maxhq-wire", "maxhq-term", "maxhq-vm", "maxhq-fake-agent"]) {
		assert.ok(!rust.includes(name), `includes ${name}`);
	}
});

test("a dev-dependency stops at the crate that names it", () => {
	// maxd tests the phone crate, and nothing builds on maxd.
	assert.deepEqual(plan(["crates/mobile/src/lib.rs"]).rust, ["maxd", "maxhq-mobile"].sort(order));
	// maxhq-protocol tests against maxhq-workflow, but the crates that use
	// the protocol don't build that in.
	assert.deepEqual(
		plan(["crates/workflow/src/lib.rs"]).rust,
		["maxd", "maxhq-protocol", "maxhq-workflow"].sort(order)
	);
	assert.deepEqual(plan(["crates/daemon/src/main.rs"]).rust, ["maxd"]);
});

test("every hidden link names files and crates that exist", () => {
	for (const link of HIDDEN) {
		assert.ok(
			tracked.some((file) => matches(link.from, file)),
			`no tracked file matches ${link.from}`
		);
		for (const name of link.crates ?? [])
			assert.ok(crateNames.includes(name), `no crate ${name}`);
		for (const file of link.tests ?? []) assert.ok(tracked.includes(file), `no test ${file}`);
	}
});

test("the hidden links reach their checks", () => {
	const guide = plan(["guide/agents.md"]);
	// Only the crates that read the guide, not the ones that use them.
	assert.deepEqual(guide.rust, ["maxhq-core", "maxd"].sort(order));
	assert.deepEqual(guide.ts, {
		"apps/desktop": {
			name: "maxhq-desktop",
			typecheck: false,
			tests: ["apps/desktop/src/guide/map.test.ts"],
		},
	});

	const tauri = plan(["apps/desktop/src-tauri/tauri.conf.json"]);
	assert.deepEqual(tauri.rust, ["maxhq-desktop"]);
	assert.deepEqual(tauri.ts["apps/desktop"].tests, [
		"apps/desktop/src/app/content-policy.test.ts",
	]);
	assert.equal(tauri.ts["apps/desktop"].typecheck, false);

	assert.deepEqual(plan(["crates/protocol/src/lib.rs"]).scripts, [
		"scripts/release/manifests.test.mjs",
	]);
	assert.deepEqual(
		plan(["crates/daemon/fixtures/push-vectors.json"]).rust,
		["maxd", "maxhq-mobile"].sort(order)
	);

	const locale = plan(["packages/shared/src/i18n/locales/nl/shared.json"]);
	assert.deepEqual(locale.rust, ["maxd"]);
	assert.ok(locale.ts["packages/shared"].typecheck);

	const bindings = plan(["packages/shared/src/bindings.ts"]);
	assert.deepEqual(bindings.rust, ["maxhq-desktop"]);

	const css = plan(["apps/desktop/src/styles/globals.css"]);
	assert.deepEqual(css.ts["apps/mobile"].tests, [
		"apps/mobile/src/features/diagrams/pages.test.ts",
	]);
	assert.deepEqual(css.ts["apps/desktop"].tests, ["apps/desktop/src/styles/globals.css"]);
});

test("the Tauri crate's folder counts as Rust only", () => {
	const result = plan(["apps/desktop/src-tauri/src/lib.rs"]);
	assert.deepEqual(result.rust, ["maxhq-desktop"]);
	assert.deepEqual(result.ts, {});
});

test("a shared change reaches both apps, and an app change only itself", () => {
	const shared = plan(["packages/shared/src/lib/clock.tsx"]);
	assert.deepEqual(Object.keys(shared.ts).sort(), [
		"apps/desktop",
		"apps/mobile",
		"packages/shared",
	]);
	for (const entry of Object.values(shared.ts)) {
		assert.equal(entry.typecheck, true);
		assert.deepEqual(entry.tests, ["packages/shared/src/lib/clock.tsx"]);
	}
	assert.deepEqual(shared.rust, []);

	const desktop = plan(["apps/desktop/src/app/app.tsx"]);
	assert.deepEqual(Object.keys(desktop.ts), ["apps/desktop"]);
});

test("a file at the top of a package runs all its tests", () => {
	const config = plan(["apps/mobile/babel.config.js"]);
	assert.deepEqual(config.ts, {
		"apps/mobile": { name: "maxhq-mobile", typecheck: true, tests: "all" },
	});
	// A manifest can change how the apps load the shared package.
	const manifest = plan(["packages/shared/package.json"]);
	for (const entry of Object.values(manifest.ts)) assert.equal(entry.tests, "all");
	assert.equal(Object.keys(manifest.ts).length, 3);
});

test("a deleted file runs its package's tests", () => {
	const result = plan(["apps/desktop/src/gone.ts"], { exists: () => false });
	assert.equal(result.ts["apps/desktop"].tests, "all");
});

test("styles and images reach tests without a type check", () => {
	const result = plan(["apps/desktop/src/styles/globals.css"]);
	assert.deepEqual(result.ts["apps/desktop"], {
		name: "maxhq-desktop",
		typecheck: false,
		tests: ["apps/desktop/src/styles/globals.css"],
	});
});

test("a wide change runs all of a package's tests", () => {
	const paths = Array.from({ length: 60 }, (_, i) => `apps/desktop/src/a${i}.ts`);
	assert.equal(plan(paths).ts["apps/desktop"].tests, "all");
});

test("the files that change everything run everything", () => {
	for (const entry of FULL.filter((entry) => !entry.ci)) {
		const path = entry.path.endsWith("/") ? `${entry.path}x` : entry.path.replace("*", ".toml");
		const result = plan(["README.md", path]);
		assert.equal(result.full, true, path);
		assert.equal(result.reason, `${path} changed`);
		assert.deepEqual(result.rust, crateNames);
		assert.equal(result.scripts, "all");
		for (const entry of Object.values(result.ts)) assert.deepEqual(entry.tests, "all");
	}
});

test("a workflow change runs everything in CI and only formatting locally", () => {
	for (const path of [".github/workflows/ci.yml", ".gitattributes"]) {
		const local = plan([path]);
		assert.equal(local.full, false, path);
		assert.equal(local.formatOnly, true, path);
		assert.equal(plan([path], { ci: true }).full, true, path);
	}
});

test("every build names crates, packages and files that exist", () => {
	const dirs = workspace.packages.map((pkg) => pkg.dir);
	for (const [name, build] of Object.entries(BUILDS)) {
		for (const crate of build.crates)
			assert.ok(crateNames.includes(crate), `${name}: ${crate}`);
		for (const dir of build.packages) assert.ok(dirs.includes(dir), `${name}: ${dir}`);
		for (const path of build.paths)
			assert.ok(
				tracked.some((file) => matches(path, file)),
				`${name}: no tracked file matches ${path}`
			);
	}
	for (const crate of NOT_ON_WINDOWS) assert.ok(crateNames.includes(crate), crate);
});

test("the app builds run when what they build changes", () => {
	const builds = (...paths) => plan(paths).builds;
	// maxd goes into the desktop app, and the protocol into every app.
	assert.deepEqual(builds("crates/daemon/src/main.rs"), ["desktop"]);
	assert.deepEqual(builds("crates/protocol/src/lib.rs"), ["desktop", "android"]);
	// maxd's tests use the phone core, which leaves maxd's build as it was.
	assert.deepEqual(builds("crates/mobile/src/lib.rs"), ["android"]);
	assert.deepEqual(builds("apps/desktop/src-tauri/src/lib.rs"), ["desktop"]);
	// maxd's push vectors reach the phone core through a hidden link.
	assert.deepEqual(builds("crates/daemon/fixtures/push-vectors.json"), ["desktop", "android"]);

	// The desktop app's frontend and the shared package it uses, not tests.
	assert.deepEqual(builds("apps/desktop/src/app/app.tsx"), ["desktop"]);
	assert.deepEqual(builds("apps/desktop/src/styles/globals.css"), ["desktop"]);
	assert.deepEqual(builds("packages/shared/src/lib/clock.tsx"), ["desktop"]);
	assert.deepEqual(builds("apps/desktop/src/app/content-policy.test.ts"), []);
	assert.deepEqual(builds("guide/devices.md"), ["desktop"]);

	// The phone's native side, not its JavaScript, which Metro serves.
	assert.deepEqual(builds("apps/mobile/src/App.tsx"), []);
	assert.deepEqual(builds("apps/mobile/app.config.ts"), ["android"]);
	assert.deepEqual(builds("apps/mobile/modules/maxhq-push/android/build.gradle"), ["android"]);
	assert.deepEqual(builds("apps/mobile/scripts/native.ts"), ["android"]);
	assert.deepEqual(builds("apps/mobile/scripts/native.test.ts"), []);

	// The packaging scripts. The version reaches both.
	assert.deepEqual(builds("scripts/release/package-desktop.mjs"), ["desktop"]);
	assert.deepEqual(builds("scripts/release/version.mjs"), ["desktop", "android"]);
	assert.deepEqual(builds("scripts/release/sign.mjs"), []);

	assert.deepEqual(builds("docs/notes.md"), []);
	assert.deepEqual(plan(["Cargo.lock"]).builds, Object.keys(BUILDS));
});

test("docs only run formatting", () => {
	const result = plan([
		"README.md",
		"docs/notes.md",
		"spec/workflow/v1/spec.md",
		"spec/workflow/CHANGELOG.md",
		"nix/module.nix",
		".gitignore",
	]);
	assert.equal(result.formatOnly, true);
	assert.deepEqual(result.rust, []);
	assert.deepEqual(result.ts, {});
	assert.deepEqual(result.scripts, []);
	assert.equal(summary(result, workspace), "checks: formatting only, nothing to build or test");
});

test("scripts run their tests, and the hook runs its own", () => {
	assert.equal(plan(["scripts/check-guide.mjs"]).scripts, "all");
	assert.deepEqual(plan([".githooks/pre-commit"]).scripts, ["scripts/install-hooks.test.mjs"]);
});

/** The key=value lines as an object, checking each line on the way. */
const parseOutput = (text) => {
	assert.ok(text.endsWith("\n"));
	const lines = text.slice(0, -1).split("\n");
	const pairs = lines.map((line) => {
		const at = line.indexOf("=");
		assert.ok(at > 0, `no key in ${line}`);
		const key = line.slice(0, at);
		assert.match(key, /^[a-z_]+$/);
		return [key, line.slice(at + 1)];
	});
	assert.equal(new Set(pairs.map(([key]) => key)).size, pairs.length, "a key repeats");
	return Object.fromEntries(pairs);
};

test("the GitHub output is one key=value line each", () => {
	const result = plan(["crates/daemon/src/main.rs", "apps/desktop/src/app/app.tsx"]);
	const output = parseOutput(githubOutput(result));
	assert.equal(output.full, "false");
	assert.equal(output.rust, "true");
	assert.equal(output.crates, "maxd");
	assert.equal(output.cargo_args, "-p maxd");
	assert.equal(output.ts, "true");
	assert.equal(output.typecheck_filters, "--filter ./apps/desktop");
	assert.equal(output.desktop_tests, "related");
	assert.equal(output.scripts, "false");
	assert.equal(output.format_only, "false");
	assert.equal(output.rust_windows, "true");
	assert.equal(output.windows_cargo_args, "-p maxd");
	assert.equal(output.desktop_build, "true");
	assert.equal(output.android_build, "false");
	assert.deepEqual(JSON.parse(output.json), result);

	const full = parseOutput(githubOutput(plan(["Cargo.lock"])));
	assert.equal(full.full, "true");
	assert.equal(full.reason, "Cargo.lock changed");
	assert.equal(full.cargo_args, "--workspace");
	assert.equal(full.windows_cargo_args, "--workspace --exclude maxhq-mobile");
	assert.equal(full.rust_windows, "true");
	assert.equal(full.desktop_build, "true");
	assert.equal(full.android_build, "true");
	assert.equal(full.desktop_tests, "all");
	assert.equal(full.scripts, "true");

	// Windows leaves the phone core out, so a plan of it alone leaves Windows idle.
	const mobileOnly = parseOutput(
		githubOutput({ ...plan(["docs/a.md"]), rust: ["maxhq-mobile"] })
	);
	assert.equal(mobileOnly.rust, "true");
	assert.equal(mobileOnly.cargo_args, "-p maxhq-mobile");
	assert.equal(mobileOnly.rust_windows, "false");
	assert.equal(mobileOnly.windows_cargo_args, "");
	// A change to the phone core reaches maxd's tests, which Windows runs.
	const phone = parseOutput(githubOutput(plan(["crates/mobile/src/lib.rs"])));
	assert.equal(phone.windows_cargo_args, "-p maxd");
	assert.equal(phone.android_build, "true");
	assert.equal(phone.desktop_build, "false");

	// A line break in a value can't start a key of its own.
	const odd = parseOutput(githubOutput({ ...plan(["Cargo.lock"]), reason: "a\nb=c changed" }));
	assert.equal(odd.reason, "a b=c changed");
	assert.equal(odd.b, undefined);
});

test("the commands run the cheap checks first", () => {
	const result = plan([
		"crates/daemon/src/main.rs",
		"apps/desktop/src/app/app.tsx",
		"scripts/check-guide.mjs",
	]);
	assert.deepEqual(commands(result, "/repo"), [
		["pnpm", ["--filter", "./apps/desktop", "typecheck"]],
		[
			"pnpm",
			[
				"--filter",
				"./apps/desktop",
				"exec",
				"vitest",
				"related",
				"--run",
				"--passWithNoTests",
				resolve("/repo", "apps/desktop/src/app/app.tsx"),
			],
		],
		["pnpm", ["test:scripts"]],
		["cargo", ["clippy", "-p", "maxd", "--all-targets", "--locked", "--", "-D", "warnings"]],
		["cargo", ["test", "-p", "maxd", "--locked"]],
	]);
	assert.deepEqual(commands(plan(["docs/a.md"])), []);
	assert.deepEqual(commands(plan([".githooks/pre-commit"])), [
		["node", ["--test", "scripts/install-hooks.test.mjs"]],
	]);
	// The full run is the one CI and the hook have always run.
	assert.deepEqual(commands(plan(["Cargo.lock"])), [
		["pnpm", ["typecheck"]],
		["cargo", ["clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"]],
		["pnpm", ["test"]],
	]);
});

test("the summary says what runs", () => {
	assert.equal(
		summary(plan(["crates/mobile/src/lib.rs", "packages/shared/src/lib/clock.tsx"]), workspace),
		"checks: maxd, maxhq-mobile (2 crates); desktop (typecheck, tests related to 1 file); " +
			"mobile (typecheck, tests related to 1 file); shared (typecheck, tests related to 1 file)"
	);
	assert.equal(
		summary(plan(["Cargo.lock"]), workspace),
		"checks: everything (Cargo.lock changed)"
	);
	assert.equal(
		summary(plan(["crates/protocol/src/lib.rs"]), workspace).split("; ")[1],
		"scripts (1 test file)"
	);
});

/** A scratch repo whose git sees only what's in it. */
const scratch = (t) => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "affected-")));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// The commit hook sets GIT_INDEX_FILE and friends, which would aim these
	// commands at the commit being made.
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))
	);
	return {
		dir,
		env: { ...env, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
	};
};

test("changed files come from the index or from a branch point", (t) => {
	const { dir, env } = scratch(t);
	const git = (...args) =>
		execFileSync(
			"git",
			["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
			{
				cwd: dir,
				env,
				stdio: "pipe",
			}
		);
	git("init", "-b", "main");
	writeFileSync(join(dir, "a.txt"), "a\n");
	writeFileSync(join(dir, "b.txt"), "b\n");
	git("add", ".");
	git("commit", "-m", "first");
	git("switch", "-c", "topic");
	writeFileSync(join(dir, "a.txt"), "changed\n");
	git("commit", "-am", "second");
	git("mv", "b.txt", "c.txt");
	writeFileSync(join(dir, "new.txt"), "untracked\n");

	// A rename counts as both names.
	assert.deepEqual(changedFiles(dir, { staged: true, env }).sort(), ["b.txt", "c.txt"]);
	assert.deepEqual(changedFiles(dir, { since: "main", env }).sort(), [
		"a.txt",
		"b.txt",
		"c.txt",
		"new.txt",
	]);
	assert.equal(changedFiles(dir, { since: "0".repeat(40), env }), undefined);
	assert.equal(changedFiles(dir, { since: "no-such-branch", env }), undefined);
});

test("the command line prints the plan", () => {
	const run = (...args) => spawnSync("node", [script, ...args], { cwd: root, encoding: "utf8" });
	const github = run("--output", "github", "crates/daemon/src/main.rs");
	assert.equal(github.status, 0, github.stderr);
	assert.equal(parseOutput(github.stdout).crates, "maxd");

	const json = run("--full");
	assert.equal(json.status, 0, json.stderr);
	assert.equal(JSON.parse(json.stdout).full, true);

	const missing = run("--since");
	assert.equal(missing.status, 2);
	assert.match(missing.stderr, /--since needs a value/);
	assert.equal(run("--plan").status, 2);
});

test("a saved plan runs again without Rust", (t) => {
	const { dir } = scratch(t);
	const file = join(dir, "plan.json");
	writeFileSync(file, JSON.stringify(plan(["crates/daemon/src/main.rs"])));
	const run = (...args) => spawnSync("node", [script, ...args], { cwd: root, encoding: "utf8" });

	const github = run("--plan", file, "--output", "github");
	assert.equal(github.status, 0, github.stderr);
	assert.equal(parseOutput(github.stdout).cargo_args, "-p maxd");

	// The Rust jobs check maxd, which leaves nothing here but formatting.
	const rest = run("--plan", file, "--run", "--no-rust");
	assert.equal(rest.status, 0, rest.stderr);
	assert.match(rest.stdout, /formatting only/);
	assert.doesNotMatch(rest.stdout + rest.stderr, /cargo/);
});

test("the script runs when started by a relative or linked path", (t) => {
	const { dir } = scratch(t);
	const link = join(dir, "affected.mjs");
	symlinkSync(script, link);
	for (const path of ["scripts/affected.mjs", link]) {
		const result = spawnSync("node", [path, "--output", "github", "docs/a.md"], {
			cwd: root,
			encoding: "utf8",
		});
		assert.equal(result.status, 0, `${path}: ${result.stderr}`);
		assert.equal(parseOutput(result.stdout).format_only, "true", path);
	}
});
