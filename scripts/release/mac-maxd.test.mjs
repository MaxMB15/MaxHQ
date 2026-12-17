// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a release carries for a Mac without the app: mac-maxd.sh, the .pkg it
// makes and the script and the words in it. Nothing here installs a package.
// The script runs on its own with a home folder in a temporary place and a
// shell script for a maxd, so no service of this computer is touched.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { MACS, macListAsset, macPackageAsset } from "./bundles.mjs";
import { fleetManifest } from "./maxd-release.mjs";
import { repoVersion } from "./version.mjs";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const mac = process.platform === "darwin";
const dir = mkdtempSync(join(tmpdir(), "maxhq-mac-maxd-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The environment without a signing identity or CI marker in it.
const bare = (extra = {}) => {
	const env = { ...process.env };
	for (const name of Object.keys(env))
		if (/^(MAXHQ|APPLE)_/.test(name) || name === "GITHUB_ACTIONS") delete env[name];
	return { ...env, ...extra };
};

// The package's scripts folder, as mac-maxd.sh fills it, around a maxd that
// is a shell script: it says its version and writes down what it's asked.
let homes = 0;
const unpacked = (version) => {
	const at = join(dir, `home-${++homes}`);
	const scripts = join(at, "scripts");
	const home = join(at, "home with a space");
	mkdirSync(scripts, { recursive: true });
	mkdirSync(home);
	const standIn = (told) =>
		`#!/bin/sh\nif [ "$1" = --version ]; then echo "maxd ${told} (protocol 1, oldest 1)"; else echo "${told} $*" >>"$HOME/asked"; fi\n`;
	writeFileSync(join(scripts, "maxd"), standIn(version));
	writeFileSync(join(scripts, "release"), `${sha(standIn(version))} ${version}\n`);
	copyFileSync(here("maxd-pkg/scripts/postinstall"), join(scripts, "postinstall"));
	copyFileSync(here("../../crates/client/src/setup/install.sh"), join(scripts, "install.sh"));
	const link = join(home, ".local/bin/maxd");
	return {
		home,
		scripts,
		link,
		standIn,
		build: sha(standIn(version)).slice(0, 16),
		asked: () =>
			existsSync(join(home, "asked")) ? readFileSync(join(home, "asked"), "utf8") : "",
		// Installer gives the package's path, the folder and the volume.
		run: (env = {}) =>
			spawnSync("sh", [join(scripts, "postinstall"), "x.pkg", home, "/"], {
				encoding: "utf8",
				env: bare({ HOME: home, ...env }),
			}),
	};
};

test("the .pkg puts maxd where setup over SSH does and starts it as you", () => {
	const pkg = unpacked("0.2.0");
	const run = pkg.run();
	assert.equal(run.status, 0, run.stderr);
	const versions = join(pkg.home, ".local/lib/maxhq/versions");
	assert.equal(readlinkSync(pkg.link), join(versions, pkg.build, "maxd"));
	assert.equal(readFileSync(pkg.link, "utf8"), pkg.standIn("0.2.0"));
	assert.deepEqual(readdirSync(join(versions, pkg.build)), ["maxd"]);
	assert.deepEqual(readdirSync(join(pkg.home, ".local/bin")), ["maxd"]);
	assert.equal(pkg.asked(), "0.2.0 service install\n");

	// Opening it again is safe.
	assert.equal(pkg.run().status, 0);
	assert.equal(pkg.asked(), "0.2.0 service install\n".repeat(2));

	// maxd's updates and setup use the same name for a link on its way in.
	const paths = readFileSync(here("../../crates/core/src/paths.rs"), "utf8");
	const temp = /MAXD_LINK_TEMP: &str = "([^"]+)"/.exec(paths)[1];
	assert.ok(readFileSync(here("maxd-pkg/scripts/postinstall"), "utf8").includes(` ${temp} `));
});

test("the .pkg replaces an older maxd and leaves a newer one", () => {
	const put = (pkg, version) => {
		mkdirSync(join(pkg.home, ".local/bin"), { recursive: true });
		writeFileSync(pkg.link, pkg.standIn(version), { mode: 0o755 });
	};
	const older = unpacked("0.10.0");
	put(older, "0.9.1");
	assert.equal(older.run().status, 0);
	assert.equal(older.asked(), "0.10.0 service install\n");

	const newer = unpacked("0.10.0");
	put(newer, "0.11.0");
	const run = newer.run();
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /maxd 0\.11\.0 is here already and newer than 0\.10\.0, so it stays/);
	assert.equal(newer.asked(), "0.11.0 service install\n");
	assert.ok(!existsSync(join(newer.home, ".local/lib/maxhq")));
});

test("the .pkg installs nothing as root, or when its maxd isn't the one signed", () => {
	const asRoot = unpacked("0.2.0");
	const bin = join(asRoot.scripts, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "id"), "#!/bin/sh\necho 0\n");
	chmodSync(join(bin, "id"), 0o755);
	const root = asRoot.run({ PATH: `${bin}:${process.env.PATH}` });
	assert.equal(root.status, 1);
	assert.match(root.stderr, /as yourself and not as root/);

	const changed = unpacked("0.2.0");
	writeFileSync(join(changed.scripts, "maxd"), "another maxd");
	const run = changed.run();
	assert.equal(run.status, 3);
	assert.match(run.stderr, /does not match its sha256/);
	for (const pkg of [asRoot, changed]) {
		assert.equal(pkg.asked(), "");
		assert.ok(!existsSync(pkg.link));
	}
});

test("the .pkg leaves a Mac whose app runs its own maxd as it is", { skip: !mac }, () => {
	for (const linked of [false, true]) {
		const pkg = unpacked("0.2.0");
		const macos = join(pkg.home, "Applications/MaxHQ.app/Contents/MacOS");
		mkdirSync(macos, { recursive: true });
		writeFileSync(join(macos, "maxd"), pkg.standIn("0.1.0"), { mode: 0o755 });
		let program = join(macos, "maxd");
		if (linked) {
			mkdirSync(join(pkg.home, ".local/bin"), { recursive: true });
			spawnSync("ln", ["-s", program, pkg.link]);
			program = pkg.link;
		}
		const agents = join(pkg.home, "Library/LaunchAgents");
		mkdirSync(agents, { recursive: true });
		writeFileSync(
			join(agents, "com.maxagenthq.maxd.plist"),
			`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>ProgramArguments</key><array><string>${program}</string><string>run</string></array></dict></plist>\n`
		);
		const run = pkg.run();
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stdout, /runs its own maxd, so nothing was added/);
		assert.equal(pkg.asked(), "");
		assert.ok(!existsSync(join(pkg.home, ".local/lib")));
	}
});

// The app's words and the .pkg's are in different files, so its last page
// could name a button the app no longer has.
test("the .pkg says the next step in the app's words, in each language", () => {
	const resources = here("maxd-pkg/resources");
	const locales = here("../../packages/shared/src/i18n/locales");
	const languages = readdirSync(locales).sort();
	assert.deepEqual(
		readdirSync(resources).sort(),
		languages.map((name) => `${name}.lproj`).sort()
	);
	for (const language of languages) {
		const read = (name) => readFileSync(join(resources, `${language}.lproj`, name), "utf8");
		const app = JSON.parse(readFileSync(join(locales, language, "desktop.json"), "utf8"));
		const last = read("conclusion.html");
		for (const label of ["Devices", "Add device"])
			assert.ok(last.includes(app[label]), `${language}: ${app[label]}`);
		assert.ok(last.includes("~/.local/bin/maxd service uninstall"));
		for (const page of ["welcome.html", "conclusion.html"])
			assert.ok(read(page).includes(`<html lang="${language}">`), `${language} ${page}`);
		const strings = read("Localizable.strings");
		for (const { arch } of MACS)
			assert.match(strings, new RegExp(`"GET_${arch}" = ".*${macPackageAsset(arch)}.*";`));
		assert.match(strings, /"WRONG_MAC" = ".+";/);
	}
});

const tool = (name, args, options) => spawnSync(name, args, { encoding: "utf8", ...options });
const canBuild = mac && tool("cc", ["--version"]).status === 0;

// A tiny program for each Mac CPU, signed ad hoc, with its list.
const signed = (name, cpu, target) => {
	const at = join(dir, name);
	mkdirSync(at, { recursive: true });
	const maxd = join(at, "maxd");
	const built = tool("cc", ["-arch", cpu, "-x", "c", "-o", maxd, "-"], {
		input: "int main(void) { return 0; }\n",
	});
	assert.equal(built.status, 0, built.stderr);
	const identity = ["--identifier", "com.maxagenthq.maxd"];
	tool("codesign", ["--force", "--sign", "-", "--options", "runtime", ...identity, maxd]);
	const list = join(at, "maxd-release.json");
	const sums = [
		[`maxd-${target}`, sha(readFileSync(maxd))],
		["maxd-x86_64-unknown-linux-musl", "0".repeat(64)],
	];
	writeFileSync(list, fleetManifest(repoVersion(), sums));
	writeFileSync(`${list}.sig`, "the app's signature\n");
	return { at, maxd, list, out: join(at, "out") };
};
const make = (args, env) => tool("sh", [here("mac-maxd.sh"), ...args], { env: bare(env) });

test(
	"mac-maxd.sh ships the signed maxd, its list and a .pkg with both",
	{ skip: !canBuild },
	() => {
		const hostArch = process.arch === "arm64" ? "aarch64" : "x64";
		for (const [cpu, { target, arch }] of [
			["arm64", MACS[0]],
			["x86_64", MACS[1]],
		]) {
			const { at, maxd, list, out } = signed(`make-${cpu}`, cpu, target);
			const run = make([maxd, list, out]);
			assert.equal(run.status, 0, run.stderr);
			assert.deepEqual(
				readdirSync(out).sort(),
				[
					`maxd-${target}`,
					macListAsset(target),
					`${macListAsset(target)}.sig`,
					macPackageAsset(arch),
				].sort()
			);
			const same = (a, b) =>
				assert.ok(readFileSync(a).equals(readFileSync(b)), `${a} is ${b}`);
			same(join(out, `maxd-${target}`), maxd);
			same(join(out, macListAsset(target)), list);
			same(join(out, `${macListAsset(target)}.sig`), `${list}.sig`);

			const open = join(at, "open");
			const pkg = join(out, macPackageAsset(arch));
			assert.equal(tool("pkgutil", ["--expand", pkg, open]).status, 0);
			const scripts = join(open, "maxd.pkg/Scripts");
			same(join(scripts, "maxd"), maxd);
			same(join(scripts, "postinstall"), here("maxd-pkg/scripts/postinstall"));
			same(join(scripts, "install.sh"), here("../../crates/client/src/setup/install.sh"));
			assert.equal(
				readFileSync(join(scripts, "release"), "utf8"),
				`${sha(readFileSync(maxd))} ${repoVersion()}\n`
			);
			const distribution = readFileSync(join(open, "Distribution"), "utf8");
			assert.doesNotMatch(distribution, /@[A-Z]+@/, "every word is filled in");
			assert.match(
				distribution,
				/<domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"\/>/
			);
			assert.match(distribution, /<os-version min="15\.0"\/>/);

			// Neither of these installs: they ask where it could go, and what
			// could be chosen, which runs its check of the CPU.
			const domains = tool("installer", ["-pkg", pkg, "-dominfo"]);
			assert.equal(domains.stdout.trim(), "CurrentUserHomeDirectory");
			const choices = tool("installer", ["-pkg", pkg, "-showChoicesXML"]);
			const says = `${choices.stdout}${choices.stderr}`;
			if (arch === hostArch) assert.doesNotMatch(says, /maxd_/);
			else assert.ok(says.includes(macPackageAsset(hostArch)), says);
		}
	}
);

test("mac-maxd.sh refuses a maxd its list doesn't vouch for", { skip: !canBuild }, () => {
	const { maxd, list, out } = signed("refuse", "arm64", MACS[0].target);
	const good = readFileSync(list, "utf8");
	writeFileSync(list, good.replace(/"[0-9a-f]{64}"/, `"${"1".repeat(64)}"`));
	const other = make([maxd, list, out]);
	assert.equal(other.status, 1);
	assert.match(other.stderr, /doesn't list maxd-aarch64-apple-darwin with its sha256/);
	writeFileSync(list, good.replace(`"${repoVersion()}"`, '"9.9.9"'));
	assert.match(make([maxd, list, out]).stderr, /is for 9\.9\.9, not /);
	writeFileSync(list, good);
	rmSync(`${list}.sig`);
	assert.match(make([maxd, list, out]).stderr, /maxd-release\.json has no \.sig/);
	assert.ok(!existsSync(out), "nothing is made");
	assert.equal(make([maxd, list, out], { MAXHQ_UNSIGNED_UPDATES: "1" }).status, 0);
	assert.ok(!existsSync(join(out, `${macListAsset(MACS[0].target)}.sig`)));
});

test(
	"a notarized release without the installer certificate has no .pkg",
	{ skip: !canBuild },
	() => {
		const { maxd, list, out } = signed("no-installer", "arm64", MACS[0].target);
		const run = make(["--notarize", maxd, list, out], { GITHUB_ACTIONS: "true" });
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stderr, /::warning::There's no Developer ID Installer certificate/);
		assert.deepEqual(readdirSync(out).sort(), [
			"maxd-aarch64-apple-darwin",
			"maxd-release-aarch64-apple-darwin.json",
			"maxd-release-aarch64-apple-darwin.json.sig",
		]);
	}
);
