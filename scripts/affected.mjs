// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Works out which checks a change needs, so the pre-commit hook and CI run
// those and skip the rest.
//
//   node scripts/affected.mjs --staged           the staged files
//   node scripts/affected.mjs --since origin/dev the changes since a branch
//   node scripts/affected.mjs <paths...>         these paths
//
// A change in a crate checks that crate and every crate that depends on it,
// read from cargo metadata. A change in a pnpm package type-checks it and the
// packages that depend on it, read from pnpm, and runs the vitest files that
// import what changed. A file at the top of a package, such as its config,
// runs all of that package's tests. Some files reach a check without a
// dependency, through include_str!, a build script or a test that reads
// them, and HIDDEN lists those. FULL lists the files that change everything.
// Anything else, such as docs, only needs formatting, which lint-staged and
// CI's format check cover.
//
// It prints the plan as JSON, or with --output github as key=value lines for
// $GITHUB_OUTPUT. --run runs the checks instead, --full runs all of them, and
// --ci counts .github/ among the files that change everything. CI works the
// plan out once and hands it to its jobs: BUILDS says which apps they pack,
// and --plan <file> --run --no-rust runs its TypeScript and script checks.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// A change to one of these runs every check. A path ending in / covers its
// folder, and * matches within one name. A `ci` entry only counts in CI.
export const FULL = [
	// Workspace members, shared dependency versions, lints and profiles.
	{ path: "Cargo.toml" },
	{ path: "Cargo.lock" },
	// The compiler and its settings.
	{ path: "rust-toolchain*" },
	{ path: ".cargo/" },
	// cargo deny's rules.
	{ path: "deny.toml" },
	// The root scripts, the lockfile, the package list and its patches.
	{ path: "package.json" },
	{ path: "pnpm-lock.yaml" },
	{ path: "pnpm-workspace.yaml" },
	{ path: "patches/" },
	// The one ESLint config for every package.
	{ path: "eslint.config.mjs" },
	// This map. A mistake here could skip a check.
	{ path: "scripts/affected.mjs" },
	// The workflows. Locally an edit to one only needs formatting.
	{ path: ".github/", ci: true },
	// Line endings, which only change in a fresh checkout, such as CI's
	// Windows one.
	{ path: ".gitattributes", ci: true },
];

// Files that reach a check without a dependency between packages. `crates`
// are checked without their dependents, since only their own tests or build
// read the file. `tests` are test files to run: vitest files in a package,
// or node tests under scripts/.
export const HIDDEN = [
	// maxd's build script embeds the guide's pages and map, and its
	// dispatcher tests check the answers. maxhq-core's guide tool test and
	// the desktop's map test read the map.
	{
		from: "guide/",
		crates: ["maxhq-core", "maxd"],
		tests: ["apps/desktop/src/guide/map.test.ts"],
	},
	// The host spec tests in maxhq-core and maxd parse the example through
	// include_str!.
	{ from: "nix/maxhq-host.example.toml", crates: ["maxhq-core", "maxd"] },
	// maxhq-protocol's generated test compares the workflow schemas, and
	// maxhq-workflow's spec test checks the examples against them.
	{ from: "spec/workflow/v1/*.json", crates: ["maxhq-protocol", "maxhq-workflow"] },
	{ from: "spec/workflow/v1/examples/", crates: ["maxhq-workflow"] },
	// maxd's owner words test reads every locale's shared.json.
	{ from: "packages/shared/src/i18n/locales/", crates: ["maxd"] },
	// The Tauri crate's generated test compares the bindings it writes.
	{ from: "packages/shared/src/bindings.ts", crates: ["maxhq-desktop"] },
	{ from: "apps/desktop/src/data/tauri-commands.ts", crates: ["maxhq-desktop"] },
	// The Tauri crate's dev runner test runs this script.
	{ from: "apps/desktop/scripts/dev-app.sh", crates: ["maxhq-desktop"] },
	// maxhq-mobile checks its push sealing against maxd's vectors.
	{ from: "crates/daemon/fixtures/push-vectors.json", crates: ["maxhq-mobile"] },
	// The shared branch name test reads the cases maxd checks.
	{
		from: "crates/daemon/fixtures/branch-names.json",
		tests: ["packages/shared/src/new-agent/branch.test.ts"],
	},
	// The viewer files test reads the client's list of file kinds.
	{
		from: "crates/client/src/media.rs",
		tests: ["packages/shared/src/agent-view/viewer-files.test.ts"],
	},
	// The release manifest test reads the protocol version.
	{ from: "crates/protocol/src/lib.rs", tests: ["scripts/release/manifests.test.mjs"] },
	// The Mac package's tests run setup's own install script, read the name it
	// gives a link on its way in, and the app's words its last page repeats.
	{ from: "crates/client/src/setup/install.sh", tests: ["scripts/release/mac-maxd.test.mjs"] },
	{ from: "crates/core/src/paths.rs", tests: ["scripts/release/mac-maxd.test.mjs"] },
	{
		from: "packages/shared/src/i18n/locales/*/desktop.json",
		tests: ["scripts/release/mac-maxd.test.mjs"],
	},
	// The content policy test imports the app's config. The Tauri crate's
	// folder otherwise counts as Rust only.
	{
		from: "apps/desktop/src-tauri/tauri.conf.json",
		tests: ["apps/desktop/src/app/content-policy.test.ts"],
	},
	// The phone's diagram test reads the desktop's colors with readFileSync,
	// which vitest doesn't follow.
	{
		from: "apps/desktop/src/styles/globals.css",
		tests: ["apps/mobile/src/features/diagrams/pages.test.ts"],
	},
	// The native test reads the phone's build scripts as text.
	{ from: "apps/mobile/scripts/*.ts", tests: ["apps/mobile/scripts/native.test.ts"] },
];

// The CI jobs that build an app, and what reaches each build: one of its
// crates, a file in one of its pnpm packages or in a package they use, or a
// path. Test files reach no build.
export const BUILDS = {
	// desktop-linux and desktop-windows pack the desktop app with the maxd it
	// carries, through the release's packaging script.
	desktop: {
		crates: ["maxd", "maxhq-desktop"],
		packages: ["apps/desktop"],
		paths: [
			"scripts/release/package-desktop.mjs",
			"scripts/release/bundles.mjs",
			"scripts/release/fleet-files.mjs",
			"scripts/release/updater-config.mjs",
			"scripts/release/version.mjs",
			"scripts/release/check-linux-packages.sh",
			"scripts/release/lib.sh",
		],
	},
	// android builds the phone core and the debug APK. That APK loads its
	// JavaScript from Metro, so the app's src/ doesn't reach it: its config,
	// icons, native modules and build scripts do, and the version the config
	// reads.
	android: {
		crates: ["maxhq-mobile"],
		packages: [],
		paths: [
			"apps/mobile/*",
			"apps/mobile/assets/",
			"apps/mobile/modules/",
			"apps/mobile/scripts/",
			"scripts/release/version.mjs",
		],
	},
};

// Crates CI's rust-windows job leaves out, since no phone runs Windows.
export const NOT_ON_WINDOWS = ["maxhq-mobile"];

// Changes to the pre-commit hook run its own tests.
const HOOK_TESTS = ["scripts/install-hooks.test.mjs"];

// Files tsc reads. Others, such as styles and images, only reach tests.
const TYPED = /\.(?:[cm]?[jt]sx?|json)$/;

// Test files, which reach no app build.
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

// Past this many changed files a package runs all its tests. A change that
// wide reaches most of them anyway, and the list would outgrow a Windows
// command line.
const MAX_RELATED = 50;

/** Whether `path` matches `pattern`: a folder ending in /, a name with *, or an exact path. */
export const matches = (pattern, path) => {
	if (pattern.endsWith("/")) return path.startsWith(pattern);
	if (!pattern.includes("*")) return path === pattern;
	const parts = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
	return new RegExp(`^${parts.join("[^/]*")}$`).test(path);
};

/**
 * The names `start` reaches through `users`, which maps a name to the ones
 * that depend on it, each marked `dev` for a dev-dependency. A
 * dev-dependency only builds into its user's tests, so a user reached that
 * way is checked but not followed further. `dev: false` leaves those users
 * out, for what a change builds into rather than what it checks.
 */
export const dependents = (start, users, { dev = true } = {}) => {
	const seen = new Set();
	const devOnly = new Set();
	const work = [...start];
	while (work.length > 0) {
		const name = work.pop();
		if (seen.has(name)) continue;
		seen.add(name);
		for (const user of users.get(name) ?? []) {
			if (user.dev) devOnly.add(user.name);
			else work.push(user.name);
		}
	}
	return dev ? new Set([...seen, ...devOnly]) : seen;
};

const addUser = (users, of, user) => {
	if (!users.has(of)) users.set(of, []);
	users.get(of).push(user);
};

const posix = (path) => path.split(sep).join("/");

/**
 * The crates and pnpm packages under `root`, each with its folder and the
 * ones that depend on it. Only path dependencies and workspace links count.
 */
export const readWorkspace = (root = ROOT) => {
	const meta = JSON.parse(
		execFileSync(
			"cargo",
			[
				"metadata",
				"--format-version",
				"1",
				"--no-deps",
				"--manifest-path",
				resolve(root, "Cargo.toml"),
			],
			{ encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
		)
	);
	const members = new Set(meta.workspace_members);
	const crates = meta.packages
		.filter((pkg) => members.has(pkg.id))
		.map((pkg) => ({
			name: pkg.name,
			dir: posix(relative(root, dirname(pkg.manifest_path))),
			deps: pkg.dependencies,
		}));
	const byDir = new Map(crates.map((crate) => [crate.dir, crate.name]));
	const crateUsers = new Map();
	for (const crate of crates) {
		for (const dep of crate.deps) {
			const name = dep.path && byDir.get(posix(relative(root, dep.path)));
			if (name) addUser(crateUsers, name, { name: crate.name, dev: dep.kind === "dev" });
		}
	}

	// --only-projects lists each package with only its workspace links.
	const projects = JSON.parse(
		execFileSync("pnpm", ["ls", "-r", "--depth", "0", "--json", "--only-projects"], {
			cwd: root,
			encoding: "utf8",
			shell: process.platform === "win32",
			maxBuffer: 64 * 1024 * 1024,
		})
	);
	const packages = projects
		.map((project) => ({ ...project, dir: posix(relative(root, project.path)) }))
		.filter((project) => project.dir !== "");
	const packageUsers = new Map();
	for (const project of packages) {
		const links = {
			...project.dependencies,
			...project.devDependencies,
			...project.optionalDependencies,
		};
		for (const link of Object.values(links)) {
			if (!link.path) continue;
			addUser(packageUsers, posix(relative(root, link.path)), {
				name: project.dir,
				dev: false,
			});
		}
	}

	return {
		root,
		crates: crates.map(({ name, dir }) => ({ name, dir })),
		crateUsers,
		packages: packages.map(({ name, dir }) => ({ name, dir })),
		packageUsers,
	};
};

// The entry in `list` whose folder holds `path`, the deepest one when they nest.
const owner = (list, path) =>
	list
		.filter((entry) => path.startsWith(`${entry.dir}/`))
		.sort((a, b) => b.dir.length - a.dir.length)[0];

/** The plan that runs every check. */
export const fullPlan = (workspace, reason) => ({
	full: true,
	reason,
	rust: workspace.crates.map((crate) => crate.name),
	ts: Object.fromEntries(
		workspace.packages.map((pkg) => [
			pkg.dir,
			{ name: pkg.name, typecheck: true, tests: "all" },
		])
	),
	scripts: "all",
	builds: Object.keys(BUILDS),
	formatOnly: false,
});

/**
 * The checks that `paths`, relative to the workspace root with / between
 * names, need. `exists` tells a deleted file apart: vitest can't find what
 * imported a file that's gone, so a deletion runs the package's tests.
 */
export const affected = (paths, workspace, options = {}) => {
	const ci = options.ci ?? false;
	const exists = options.exists ?? ((path) => existsSync(resolve(workspace.root, path)));

	for (const path of paths) {
		const hit = FULL.find((entry) => (ci || !entry.ci) && matches(entry.path, path));
		if (hit) return fullPlan(workspace, `${path} changed`);
	}

	const crates = new Set();
	const hiddenCrates = new Set();
	const packages = new Map(
		workspace.packages.map((pkg) => [
			pkg.dir,
			{ typecheck: false, all: false, related: new Set() },
		])
	);
	const scripts = new Set();
	let allScripts = false;
	const builds = new Set();

	const test = (file) => {
		const pkg = owner(workspace.packages, file);
		if (pkg) packages.get(pkg.dir).related.add(file);
		else scripts.add(file);
	};

	// The builds a file reaches, given the packages its change reaches.
	const build = (path, reached = new Set()) => {
		if (TEST_FILE.test(path)) return;
		for (const [name, { packages: dirs, paths: files }] of Object.entries(BUILDS)) {
			if (dirs.some((dir) => reached.has(dir)) || files.some((file) => matches(file, path)))
				builds.add(name);
		}
	};

	for (const path of paths) {
		for (const link of HIDDEN.filter((entry) => matches(entry.from, path))) {
			for (const name of link.crates ?? []) hiddenCrates.add(name);
			for (const file of link.tests ?? []) test(file);
		}

		// A crate's folder counts as Rust only, even inside a pnpm package.
		const crate = owner(workspace.crates, path);
		if (crate) {
			crates.add(crate.name);
			continue;
		}

		const pkg = owner(workspace.packages, path);
		if (pkg) {
			const inner = path.slice(pkg.dir.length + 1);
			const top = !inner.includes("/");
			const reached = dependents([pkg.dir], workspace.packageUsers);
			build(path, reached);
			for (const dir of reached) {
				const state = packages.get(dir);
				if (top || TYPED.test(path)) state.typecheck = true;
				// A manifest can change how its users resolve it. Other
				// top-level files, such as configs, only touch their own
				// package.
				if (inner === "package.json" || ((top || !exists(path)) && dir === pkg.dir))
					state.all = true;
				else state.related.add(path);
			}
			continue;
		}

		build(path);
		if (path.startsWith("scripts/")) allScripts = true;
		else if (path.startsWith(".githooks/")) for (const file of HOOK_TESTS) scripts.add(file);
	}

	const reached = dependents(crates, workspace.crateUsers);
	const rust = workspace.crates
		.map((crate) => crate.name)
		.filter((name) => reached.has(name) || hiddenCrates.has(name));
	// A crate whose tests alone use the change builds the same app as before.
	// A hidden link may feed a build script, so it counts.
	const built = dependents(crates, workspace.crateUsers, { dev: false });
	for (const [name, { crates: names }] of Object.entries(BUILDS)) {
		if (names.some((crate) => built.has(crate) || hiddenCrates.has(crate))) builds.add(name);
	}
	const ts = {};
	for (const pkg of workspace.packages) {
		const state = packages.get(pkg.dir);
		if (!state.typecheck && !state.all && state.related.size === 0) continue;
		ts[pkg.dir] = {
			name: pkg.name,
			typecheck: state.typecheck,
			tests:
				state.all || state.related.size > MAX_RELATED ? "all" : [...state.related].sort(),
		};
	}
	const scriptTests = allScripts ? "all" : [...scripts].sort();
	return {
		full: false,
		reason: "",
		rust,
		ts,
		scripts: scriptTests,
		builds: Object.keys(BUILDS).filter((name) => builds.has(name)),
		formatOnly:
			rust.length === 0 &&
			Object.keys(ts).length === 0 &&
			scriptTests.length === 0 &&
			builds.size === 0,
	};
};

const git = (root, args, env) =>
	execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});

const names = (text) => text.split("\0").filter(Boolean);

/**
 * The changed paths: the staged ones with `{ staged: true }`, or with
 * `{ since: ref }` the ones that differ from where the branch left `ref`,
 * untracked files included. Undefined when `ref` or that point can't be
 * found, such as a new branch's all-zero `before`, so the caller runs
 * everything.
 */
export const changedFiles = (root, { staged = false, since, env = process.env }) => {
	if (staged)
		return names(git(root, ["diff", "--cached", "--name-only", "--no-renames", "-z"], env));
	let base;
	try {
		base = git(root, ["merge-base", since, "HEAD"], env).trim();
	} catch {
		return undefined;
	}
	return [
		...new Set([
			...names(git(root, ["diff", "--name-only", "--no-renames", "-z", base], env)),
			...names(git(root, ["ls-files", "--others", "--exclude-standard", "-z"], env)),
		]),
	];
};

const yesNo = (value) => (value ? "true" : "false");
const short = (dir) => dir.split("/").pop();

/** The plan as key=value lines for $GITHUB_OUTPUT. */
export const githubOutput = (plan) => {
	const dirs = Object.keys(plan.ts);
	const picked = (names) => names.map((name) => `-p ${name}`).join(" ");
	const windows = plan.rust.filter((name) => !NOT_ON_WINDOWS.includes(name));
	const lines = [
		["full", yesNo(plan.full)],
		["reason", plan.reason],
		["rust", yesNo(plan.rust.length > 0)],
		["crates", plan.rust.join(" ")],
		["cargo_args", plan.full ? "--workspace" : picked(plan.rust)],
		["rust_windows", yesNo(windows.length > 0)],
		[
			"windows_cargo_args",
			plan.full
				? ["--workspace", ...NOT_ON_WINDOWS.map((name) => `--exclude ${name}`)].join(" ")
				: picked(windows),
		],
		["desktop_build", yesNo(plan.builds.includes("desktop"))],
		["android_build", yesNo(plan.builds.includes("android"))],
		["ts", yesNo(dirs.length > 0)],
		[
			"typecheck_filters",
			dirs
				.filter((dir) => plan.ts[dir].typecheck)
				.map((dir) => `--filter ./${dir}`)
				.join(" "),
		],
	];
	for (const dir of dirs) {
		const { tests } = plan.ts[dir];
		lines.push([
			`${short(dir)}_tests`,
			tests === "all" ? "all" : tests.length > 0 ? "related" : "none",
		]);
	}
	lines.push(
		["scripts", yesNo(plan.scripts.length > 0)],
		["format_only", yesNo(plan.formatOnly)],
		["json", JSON.stringify(plan)]
	);
	// A file name may hold a line break, which would start a line of its own.
	return lines.map(([key, value]) => `${key}=${value.replace(/[\r\n]+/g, " ")}\n`).join("");
};

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** One line that says what runs and why. */
export const summary = (plan, workspace) => {
	if (plan.full) return `checks: everything (${plan.reason})`;
	if (plan.formatOnly) return "checks: formatting only, nothing to build or test";
	const parts = [];
	if (plan.rust.length === workspace?.crates.length) parts.push(`all ${plan.rust.length} crates`);
	else if (plan.rust.length > 0)
		parts.push(`${plan.rust.join(", ")} (${count(plan.rust.length, "crate", "crates")})`);
	for (const [dir, { typecheck, tests }] of Object.entries(plan.ts)) {
		const what = [];
		if (typecheck) what.push("typecheck");
		if (tests === "all") what.push("all tests");
		else if (tests.length > 0)
			what.push(`tests related to ${count(tests.length, "file", "files")}`);
		parts.push(`${short(dir)} (${what.join(", ")})`);
	}
	if (plan.scripts === "all") parts.push("scripts (all tests)");
	else if (plan.scripts.length > 0)
		parts.push(`scripts (${count(plan.scripts.length, "test file", "test files")})`);
	return `checks: ${parts.join("; ")}`;
};

/** The commands that carry out `plan`, cheapest first, as [command, args]. */
export const commands = (plan, root = ROOT) => {
	if (plan.full)
		return [
			["pnpm", ["typecheck"]],
			[
				"cargo",
				["clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"],
			],
			["pnpm", ["test"]],
		];
	const steps = [];
	const typed = Object.keys(plan.ts).filter((dir) => plan.ts[dir].typecheck);
	if (typed.length > 0)
		steps.push(["pnpm", [...typed.flatMap((dir) => ["--filter", `./${dir}`]), "typecheck"]]);
	for (const [dir, { tests }] of Object.entries(plan.ts)) {
		if (tests === "all") steps.push(["pnpm", ["--filter", `./${dir}`, "test"]]);
		else if (tests.length > 0)
			steps.push([
				"pnpm",
				[
					"--filter",
					`./${dir}`,
					"exec",
					"vitest",
					"related",
					"--run",
					"--passWithNoTests",
					...tests.map((file) => resolve(root, file)),
				],
			]);
	}
	if (plan.scripts === "all") steps.push(["pnpm", ["test:scripts"]]);
	else if (plan.scripts.length > 0) steps.push(["node", ["--test", ...plan.scripts]]);
	if (plan.rust.length > 0) {
		const picked = plan.rust.flatMap((name) => ["-p", name]);
		steps.push([
			"cargo",
			["clippy", ...picked, "--all-targets", "--locked", "--", "-D", "warnings"],
		]);
		steps.push(["cargo", ["test", ...picked, "--locked"]]);
	}
	return steps;
};

const usage = `usage: node scripts/affected.mjs [--staged | --since <ref> | --full | --plan <file> | <paths...>]
                                [--ci] [--run [--no-rust] | --output json|github]`;

const EXAMPLES = { "--since": "origin/dev", "--output": "github", "--plan": "plan.json" };

const parse = (argv) => {
	const options = { paths: [], output: "json" };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--staged") options.staged = true;
		else if (arg === "--full") options.full = true;
		else if (arg === "--ci") options.ci = true;
		else if (arg === "--run") options.run = true;
		else if (arg === "--no-rust") options.noRust = true;
		else if (arg in EXAMPLES) {
			const value = argv[++i];
			if (!value) throw new Error(`${arg} needs a value, such as ${EXAMPLES[arg]}.`);
			options[arg.slice(2)] = value;
		} else if (arg.startsWith("-")) throw new Error(`Unknown option ${arg}.\n${usage}`);
		else options.paths.push(arg);
	}
	if (!["json", "github"].includes(options.output))
		throw new Error(`--output takes json or github.\n${usage}`);
	return options;
};

const main = () => {
	let options;
	try {
		options = parse(process.argv.slice(2));
	} catch (error) {
		console.error(error.message);
		process.exit(2);
	}
	// A plan read with --plan needs no workspace, so the job that runs it
	// needs no Rust.
	const workspace = options.plan ? undefined : readWorkspace();
	let plan;
	if (options.plan) plan = JSON.parse(readFileSync(options.plan, "utf8"));
	else if (options.full) plan = fullPlan(workspace, "asked for every check");
	else {
		const paths =
			options.staged || options.since
				? changedFiles(ROOT, options)
				: options.paths.map((path) => posix(relative(ROOT, resolve(path))));
		plan = paths
			? affected(paths, workspace, { ci: options.ci })
			: fullPlan(workspace, `can't find where HEAD left ${options.since}`);
	}

	if (!options.run) {
		process.stdout.write(
			options.output === "github"
				? githubOutput(plan)
				: `${JSON.stringify(plan, null, "\t")}\n`
		);
		return;
	}
	// CI checks the crates in jobs of their own. Read as a plan that isn't
	// full, the rest of a full plan runs the same checks as `pnpm test` does.
	if (options.noRust)
		plan = {
			...plan,
			full: false,
			rust: [],
			formatOnly: Object.keys(plan.ts).length === 0 && plan.scripts.length === 0,
		};
	console.log(summary(plan, workspace));
	for (const [command, args] of commands(plan)) {
		console.log(`$ ${command} ${args.join(" ")}`);
		// pnpm is a .cmd file on Windows, which only a shell can start.
		const result = spawnSync(command, args, {
			cwd: ROOT,
			stdio: "inherit",
			shell: process.platform === "win32",
		});
		if (result.status !== 0) process.exit(result.status ?? 1);
	}
};

// Node names the module by its real path, also when it was started through a
// symlink, so the path it was started by is compared the same way.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
