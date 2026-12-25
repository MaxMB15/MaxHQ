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
// --ci counts the workflows among the files that change everything. CI works the
// plan out once and hands it to its jobs: BUILDS says which apps they pack,
// and --plan <file> --run --no-rust runs its TypeScript and script checks.
// --without <package> leaves out one package's tests there, and --only
// <package> --shard 1/3 runs a third of them.
//
// --near is what the commit hook asks for: the lint and types of what the
// paths are part of, and only the tests beside them. What else they could
// break is CI's to find.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// A change to one of these runs every check. A path ending in / covers its
// folder, and * matches within one name. A `ci` entry only counts in CI, and
// a `types` one can change the types a TypeScript package sees.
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
	{ path: "package.json", types: true },
	{ path: "pnpm-lock.yaml", types: true },
	{ path: "pnpm-workspace.yaml", types: true },
	{ path: "patches/", types: true },
	// The one ESLint config for every package.
	{ path: "eslint.config.mjs" },
	// This map. A mistake here could skip a check.
	{ path: "scripts/affected.mjs" },
	// The workflows, but not the docs and forms beside them. Locally an edit to
	// one only needs formatting.
	{ path: ".github/workflows/", ci: true },
	{ path: ".github/actions/", ci: true },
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
	// maxhq-core has the next release key built in, and its tests and the Tauri
	// crate's check a release list signed for tests. maxd keeps all of them.
	{ from: "crates/daemon/src/fleet/next-release-key.pub", crates: ["maxhq-core"] },
	{
		from: "crates/daemon/src/fleet/release/test-only/",
		crates: ["maxhq-core", "maxhq-desktop"],
	},
	// maxd's owner words test reads every locale's shared.json.
	{ from: "packages/shared/src/i18n/locales/", crates: ["maxd"] },
	// The Tauri crate's generated test compares the bindings it writes.
	{ from: "packages/shared/src/bindings.ts", crates: ["maxhq-desktop"] },
	{ from: "apps/desktop/src/data/tauri-commands.ts", crates: ["maxhq-desktop"] },
	// The Tauri crate's dev runner test runs this script.
	{ from: "apps/desktop/scripts/dev-app.sh", crates: ["maxhq-desktop"] },
	// The speech engine's test reads which engine is pinned.
	{ from: "crates/speech/src/pins.json", tests: ["scripts/release/speech-engine.test.mjs"] },
	// maxhq-mobile checks its push sealing against maxd's vectors.
	{ from: "crates/daemon/fixtures/push-vectors.json", crates: ["maxhq-mobile"] },
	// The shared branch name test reads the cases maxd checks.
	{
		from: "crates/daemon/fixtures/branch-names.json",
		tests: ["packages/shared/src/new-agent/branch.test.ts"],
	},
	// maxhq-core and the shared package read a clone's address by the same cases.
	{
		from: "crates/daemon/fixtures/clone-addresses.json",
		crates: ["maxhq-core"],
		tests: ["packages/shared/src/clone/address.test.ts"],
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
	// The content policy test imports the app's config, and a maxd test
	// compares the update key in it with maxd's. The Tauri crate's folder
	// otherwise counts as Rust only.
	{
		from: "apps/desktop/src-tauri/tauri.conf.json",
		crates: ["maxd"],
		tests: ["apps/desktop/src/app/content-policy.test.ts"],
	},
	// The phone's diagram test reads the desktop's colors with readFileSync,
	// which vitest doesn't follow.
	{
		from: "apps/desktop/src/styles/globals.css",
		tests: ["apps/mobile/src/features/diagrams/pages.test.ts"],
	},
	// The native test reads the phone's build scripts as text, and the release
	// steps' test runs them as the signing jobs do.
	{
		from: "apps/mobile/scripts/*.ts",
		tests: ["apps/mobile/scripts/native.test.ts", "scripts/release/release-steps.test.mjs"],
	},
	// The site's translation test looks through all of its source for strings,
	// and checks them with the script that checks the apps'.
	{ from: "site/src/", tests: ["site/src/i18n.test.ts"] },
	{ from: "scripts/check-translations.mjs", tests: ["site/src/i18n.test.ts"] },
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
			"scripts/release/start-app.sh",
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

// maxd's own tests take as long to build and run as all the others together.
// CI runs them in a job of their own on macOS and Windows, and a commit
// leaves them to CI.
const OWN_JOB = { crate: "maxd", tests: "--bin maxd" };

// What the compiler takes in besides Rust and manifests, so clippy can fail
// on a change to it: files a build script or a macro turns into code. The
// texts a crate embeds aren't among them, such as the guide, schemas, keys
// and fixtures. Clippy can't find anything in those, and CI runs the tests
// that read them.
export const COMPILED = [
	// crates/system-model's build script compiles the Swift with the script.
	"crates/system-model/src/model.swift",
	"crates/system-model/build-model.sh",
	// tauri_build and generate_context! check the app's config and icons.
	"apps/desktop/src-tauri/*.conf.json",
	"apps/desktop/src-tauri/capabilities/",
	"apps/desktop/src-tauri/icons/*",
];

const isCompiled = (path) =>
	/\.rs$|(?:^|\/)Cargo\.toml$/.test(path) || COMPILED.some((pattern) => matches(pattern, path));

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
			// What cargo test runs: the library's tests, a program's or a
			// file's under tests/. Examples and build scripts have none.
			tests: pkg.targets
				.filter((target) => target.test)
				.map(({ kind: [kind], name }) =>
					kind === "bin" || kind === "test" ? `--${kind} ${name}` : "--lib"
				),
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
		crates: crates.map(({ name, dir, tests }) => ({ name, dir, tests })),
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

// The names a test file imports things by: "./rows", "@/sidebar/rows.css?raw".
const IMPORTED = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;

/**
 * The test files beside `path` that import it, or `path` itself when it's a
 * test. Only its own folder counts: CI runs every test the change reaches.
 */
const testsBeside = (path, root) => {
	if (TEST_FILE.test(path)) return existsSync(resolve(root, path)) ? [path] : [];
	const dir = dirname(path);
	if (!existsSync(resolve(root, dir))) return [];
	const [file, stem] = [basename(path), basename(path).replace(/\.[^.]+$/, "")];
	return readdirSync(resolve(root, dir))
		.filter((name) => TEST_FILE.test(name))
		.map((name) => `${dir}/${name}`)
		.filter((test) =>
			[...readFileSync(resolve(root, test), "utf8").matchAll(IMPORTED)].some(([, from]) =>
				[file, stem].includes(basename(from.replace(/\?.*$/, "")))
			)
		);
};

/**
 * Which of its crate's tests sit beside a Rust file, as filters for cargo
 * test: the module's own, and the ones named after it in the tests of the
 * module it's in. `inner` is the path in the crate's folder `dir`, such as
 * src/session/saves.rs. Empty when there are none, and for the crate's root:
 * a filter picks every test whose name holds it, and `tests::` is in all.
 */
export const rustTestsBeside = (inner, dir) => {
	const file = resolve(dir, inner);
	if (!/^src\/.*\.rs$/.test(inner) || !existsSync(file)) return [];
	const names = inner.slice("src/".length, -".rs".length).split("/");
	if (["mod", "lib", "main"].includes(names.at(-1))) names.pop();
	if (names.length === 0 || names.join() === "tests") return [];
	if (names.includes("tests")) return [`${names.join("::")}::`];
	const [parent, name] = [names.slice(0, -1), names.at(-1)];
	const beside = [`${name}.rs`, `${name}/mod.rs`].map((test) =>
		resolve(dir, "src", ...parent, "tests", test)
	);
	return [
		...(/\bmod tests\b/.test(readFileSync(file, "utf8")) ? [[...names, "tests"]] : []),
		...(parent.length > 0 && beside.some((at) => existsSync(at))
			? [[...parent, "tests", name]]
			: []),
	].map((path) => `${path.join("::")}::`);
};

/**
 * The checks a commit waits for: clippy on the crates whose code is in
 * `paths`, types in the packages they reach, and the tests beside them, but
 * for maxd's. A file that changes everything reaches the types of every
 * package, if it can change them, but no crate it isn't in. `ci` is the plan
 * CI makes of the same paths.
 */
export const near = (paths, workspace) => {
	const ci = affected(paths, workspace, { ci: true });
	const typed = (path) => {
		const wide = FULL.find((entry) => matches(entry.path, path));
		return !wide || wide.types;
	};
	const reached = affected(paths.filter(typed), workspace).ts;
	const crates = new Set();
	const rustTests = new Map();
	const tests = new Set();
	for (const path of paths) {
		const crate = owner(workspace.crates, path);
		if (crate) {
			if (!isCompiled(path)) continue;
			crates.add(crate.name);
			if (crate.name === OWN_JOB.crate) continue;
			const inner = path.slice(crate.dir.length + 1);
			for (const one of rustTestsBeside(inner, resolve(workspace.root, crate.dir)))
				rustTests.set(crate.name, new Set([...(rustTests.get(crate.name) ?? []), one]));
		} else if (path.startsWith(".githooks/")) for (const file of HOOK_TESTS) tests.add(file);
		else for (const file of testsBeside(path, workspace.root)) tests.add(file);
	}
	const inPackage = (dir) => [...tests].filter((file) => file.startsWith(`${dir}/`)).sort();
	const ts = {};
	for (const { dir, name } of workspace.packages) {
		const typecheck = reached[dir]?.typecheck ?? false;
		const beside = inPackage(dir);
		if (typecheck || beside.length > 0) ts[dir] = { name, typecheck, tests: beside };
	}
	const rust = workspace.crates.map((crate) => crate.name).filter((name) => crates.has(name));
	const scripts = [...tests].filter((file) => !owner(workspace.packages, file)).sort();
	return {
		near: true,
		ci,
		full: false,
		reason: "",
		rust,
		rustTests: Object.fromEntries(
			[...rustTests].map(([name, filters]) => [name, [...filters].sort()])
		),
		ts,
		scripts,
		builds: [],
		formatOnly: rust.length + scripts.length + Object.keys(ts).length === 0,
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

/**
 * The jobs that share the tests of the crates `names`, as cargo test's flags
 * for each: maxd's own tests, and every other target, by name. `halve` is a
 * filter that puts maxd's own tests in two jobs: the ones it picks, and all
 * that it doesn't.
 */
export const testJobs = (names, workspace, { halve } = {}) => {
	const rest = new Set();
	let own = false;
	for (const { name, tests } of workspace.crates.filter((crate) => names.includes(crate.name)))
		for (const flag of tests)
			if (name === OWN_JOB.crate && flag === OWN_JOB.tests) own = true;
			else rest.add(flag);
	const { crate, tests } = OWN_JOB;
	const maxd = halve
		? [
				{ name: `${crate}, ${halve.replace(/:+$/, "")}`, targets: `${tests} -- ${halve}` },
				{ name: `${crate}, others`, targets: `${tests} -- --skip ${halve}` },
			]
		: [{ name: crate, targets: tests }];
	return [
		...(own ? maxd : []),
		...(rest.size > 0 ? [{ name: "rest", targets: [...rest].sort().join(" ") }] : []),
	];
};

// Starting git is slow on Windows, so maxd's tests take twice as long to run
// there as to build. This picks a little under half of them by time.
const HALF_ON_WINDOWS = "session::";

const yesNo = (value) => (value ? "true" : "false");
const short = (dir) => dir.split("/").pop();

/** The plan as key=value lines for $GITHUB_OUTPUT. */
export const githubOutput = (plan, workspace = readWorkspace()) => {
	const dirs = Object.keys(plan.ts);
	const picked = (names) => names.map((name) => `-p ${name}`).join(" ");
	const windows = plan.rust.filter((name) => !NOT_ON_WINDOWS.includes(name));
	const lines = [
		["full", yesNo(plan.full)],
		["reason", plan.reason],
		["rust", yesNo(plan.rust.length > 0)],
		["crates", plan.rust.join(" ")],
		["cargo_args", plan.full ? "--workspace" : picked(plan.rust)],
		["test_jobs", JSON.stringify(testJobs(plan.rust, workspace))],
		["rust_windows", yesNo(windows.length > 0)],
		[
			"windows_cargo_args",
			plan.full
				? ["--workspace", ...NOT_ON_WINDOWS.map((name) => `--exclude ${name}`)].join(" ")
				: picked(windows),
		],
		[
			"windows_test_jobs",
			JSON.stringify(testJobs(windows, workspace, { halve: HALF_ON_WINDOWS })),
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
		else if (plan.near && tests.length > 0)
			what.push(count(tests.length, "test file", "test files"));
		else if (tests.length > 0)
			what.push(`tests related to ${count(tests.length, "file", "files")}`);
		if (what.length > 0) parts.push(`${short(dir)} (${what.join(", ")})`);
	}
	if (plan.scripts === "all") parts.push("scripts (all tests)");
	else if (plan.scripts.length > 0)
		parts.push(`scripts (${count(plan.scripts.length, "test file", "test files")})`);
	return `checks: ${parts.join("; ")}`;
};

/** One line that says what a commit leaves to CI, or nothing when that's nothing. */
export const leftToCi = ({ ci }) => {
	if (ci.full) return `left to CI: every check (${ci.reason})`;
	const parts = [];
	if (ci.rust.length > 0)
		parts.push(`the tests of ${ci.rust.join(", ")} on Linux, macOS and Windows`);
	const tested = Object.keys(ci.ts).filter((dir) => ci.ts[dir].tests.length > 0);
	if (tested.length > 0)
		parts.push(`every test the change reaches in ${tested.map(short).join(", ")}`);
	if (ci.scripts.length > 0) parts.push("the scripts' tests");
	if (ci.builds.length > 0) parts.push(`the ${ci.builds.join(" and ")} app builds`);
	return parts.length > 0 ? `left to CI: ${parts.join("; ")}` : "";
};

/**
 * The commands that carry out `plan`, cheapest first, as [command, args].
 * `shard`, such as 1/3, runs that part of the packages' test files.
 */
export const commands = (plan, root = ROOT, shard = undefined) => {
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
	const part = shard ? [`--shard=${shard}`] : [];
	for (const [dir, { tests }] of Object.entries(plan.ts)) {
		const vitest = (...args) => ["pnpm", ["--filter", `./${dir}`, "exec", "vitest", ...args]];
		if (tests === "all") steps.push(vitest("run", ...part));
		else if (tests.length > 0)
			steps.push(
				vitest(
					"related",
					"--run",
					"--passWithNoTests",
					...part,
					...tests.map((file) => resolve(root, file))
				)
			);
	}
	if (plan.scripts === "all") steps.push(["pnpm", ["test:scripts"]]);
	else if (plan.scripts.length > 0) steps.push(["node", ["--test", ...plan.scripts]]);
	if (plan.rust.length > 0) {
		const picked = plan.rust.flatMap((name) => ["-p", name]);
		steps.push([
			"cargo",
			["clippy", ...picked, "--all-targets", "--locked", "--", "-D", "warnings"],
		]);
		if (!plan.near) steps.push(["cargo", ["test", ...picked, "--locked"]]);
	}
	// Each crate on its own: a filter would pick tests of another crate too.
	for (const [name, filters] of Object.entries(plan.rustTests ?? {}))
		steps.push(["cargo", ["test", "-p", name, "--locked", "--", ...filters]]);
	return steps;
};

/**
 * What one of CI's jobs runs of `plan`: all but the crates, which have jobs
 * of their own, less the tests of the package `without`, or only the tests
 * of the package `only`. Read as a plan that isn't full, the rest of a full
 * plan runs the same checks as `pnpm test` does.
 */
export const partOf = (plan, { without, only }) => {
	const ts = {};
	for (const [dir, entry] of Object.entries(plan.ts)) {
		if (only === undefined) ts[dir] = dir === without ? { ...entry, tests: [] } : entry;
		else if (dir === only) ts[dir] = { ...entry, typecheck: false };
	}
	const scripts = only ? [] : plan.scripts;
	return {
		...plan,
		full: false,
		rust: [],
		ts,
		scripts,
		formatOnly: Object.keys(ts).length === 0 && scripts.length === 0,
	};
};

const usage = `usage: node scripts/affected.mjs [--staged | --since <ref> | --full | --plan <file> | <paths...>]
                                [--ci | --near] [--output json|github |
                                --run [--no-rust] [--without <package> | --only <package>] [--shard <n/of>]]`;

const EXAMPLES = {
	"--since": "origin/dev",
	"--output": "github",
	"--plan": "plan.json",
	"--without": "apps/desktop",
	"--only": "apps/desktop",
	"--shard": "1/3",
};

const parse = (argv) => {
	const options = { paths: [], output: "json" };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--staged") options.staged = true;
		else if (arg === "--full") options.full = true;
		else if (arg === "--ci") options.ci = true;
		else if (arg === "--near") options.near = true;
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
		if (!paths) plan = fullPlan(workspace, `can't find where HEAD left ${options.since}`);
		else if (options.near) plan = near(paths, workspace);
		else plan = affected(paths, workspace, { ci: options.ci });
	}

	if (!options.run) {
		process.stdout.write(
			options.output === "github"
				? githubOutput(plan, workspace)
				: `${JSON.stringify(plan, null, "\t")}\n`
		);
		return;
	}
	if (options.noRust || options.without || options.only) plan = partOf(plan, options);
	console.log(summary(plan, workspace));
	const left = plan.near && leftToCi(plan);
	if (left) console.log(left);
	for (const [command, args] of commands(plan, ROOT, options.shard)) {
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
