// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	FLEET_STAGE,
	buildEnv,
	bundleOutputs,
	fleetResources,
	holds,
	repackAppImage,
	sidecarName,
	tauriTools,
} from "./package-desktop.mjs";
import { endpoint } from "./updater-config.mjs";

test("the sidecar is named for the target, with .exe on Windows", () => {
	assert.equal(sidecarName("x86_64-pc-windows-msvc"), "maxd-x86_64-pc-windows-msvc.exe");
	assert.equal(sidecarName("aarch64-unknown-linux-gnu"), "maxd-aarch64-unknown-linux-gnu");
});

test("the fleet's files go to the top of the resource folder, as in the Mac app", () => {
	assert.equal(FLEET_STAGE, "binaries/fleet");
	assert.deepEqual(fleetResources(["maxd-x86_64-unknown-linux-musl", "maxd-release.json"]), {
		"binaries/fleet/maxd-x86_64-unknown-linux-musl": "maxd-x86_64-unknown-linux-musl",
		"binaries/fleet/maxd-release.json": "maxd-release.json",
	});
});

test("the build sees no update key or Apple secret", () => {
	const env = buildEnv(
		{
			PATH: "/bin",
			TAURI_SIGNING_PRIVATE_KEY: "k",
			TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "p",
			TAURI_SIGNING_PRIVATE_KEY_NEXT: "n",
			TAURI_SIGNING_PRIVATE_KEY_PATH: "/k",
			APPLE_API_KEY: "a",
			MAXHQ_RELEASES_REPO: "owner/MaxHQ",
		},
		"windows"
	);
	assert.deepEqual(env, { PATH: "/bin", MAXHQ_RELEASES_REPO: "owner/MaxHQ" });
	assert.equal(buildEnv({}, "linux").APPIMAGE_EXTRACT_AND_RUN, "1");
});

test("each bundle type has exactly one file in its folder", () => {
	const dir = mkdtempSync(join(tmpdir(), "maxhq-bundles-"));
	try {
		const put = (path) => {
			mkdirSync(join(dir, path, ".."), { recursive: true });
			writeFileSync(join(dir, path), "x");
		};
		put("nsis/MaxHQ_0.2.0_x64-setup.exe");
		put("nsis/MaxHQ_0.2.0_x64-setup.nsi");
		put("msi/MaxHQ_0.2.0_x64_en-US.msi");
		put("appimage/MaxHQ_0.2.0_amd64.AppImage");
		mkdirSync(join(dir, "appimage/MaxHQ.AppDir"));
		put("deb/MaxHQ_0.2.0_amd64.deb");
		put("rpm/MaxHQ-0.2.0-1.x86_64.rpm");
		put("rpm/MaxHQ-0.2.1-1.x86_64.rpm");
		assert.deepEqual(bundleOutputs(dir, ["nsis", "msi"]), {
			nsis: join(dir, "nsis/MaxHQ_0.2.0_x64-setup.exe"),
			msi: join(dir, "msi/MaxHQ_0.2.0_x64_en-US.msi"),
		});
		assert.deepEqual(bundleOutputs(dir, ["appimage", "deb"]), {
			appimage: join(dir, "appimage/MaxHQ_0.2.0_amd64.AppImage"),
			deb: join(dir, "deb/MaxHQ_0.2.0_amd64.deb"),
		});
		assert.throws(() => bundleOutputs(dir, ["rpm"]), /has 2 \*\.rpm, not one/);
		rmSync(join(dir, "msi"), { recursive: true });
		assert.throws(() => bundleOutputs(dir, ["nsis", "msi"]), /has no \*\.msi, not one/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Tauri's AppImage tools are in its cache folder", () => {
	assert.equal(tauriTools({ XDG_CACHE_HOME: "/c" }), "/c/tauri");
	assert.equal(tauriTools({ XDG_CACHE_HOME: "c" }), join(homedir(), ".cache/tauri"));
	assert.equal(tauriTools({}), join(homedir(), ".cache/tauri"));
});

// A fleet folder, an AppDir whose resource folder linuxdeploy left with
// `patched` changed, an AppImage and Tauri's tools folder with the plugin.
const appImageBuild = (patched) => {
	const dir = mkdtempSync(join(tmpdir(), "package-desktop-test-"));
	const fleet = join(dir, "fleet");
	const appDir = join(dir, "MaxHQ.AppDir");
	const resources = join(appDir, "usr/lib/MaxHQ");
	const tools = join(dir, "tools");
	for (const folder of [fleet, resources, tools]) mkdirSync(folder, { recursive: true });
	const files = [
		"maxd-x86_64-unknown-linux-musl",
		"maxd-aarch64-unknown-linux-musl",
		"SHA256SUMS",
	];
	for (const name of files) {
		writeFileSync(join(fleet, name), `${name} bytes`);
		writeFileSync(join(resources, name), patched.includes(name) ? "patched" : `${name} bytes`);
	}
	writeFileSync(join(tools, "linuxdeploy-plugin-appimage.AppImage"), "");
	const appimage = join(dir, "MaxHQ_0.1.0_amd64.AppImage");
	writeFileSync(appimage, "old");
	return { dir, fleet, files, appDir, resources, tools, appimage };
};

test("the AppImage is packed again with the fleet's bytes linuxdeploy changed", () => {
	const build = appImageBuild(["maxd-x86_64-unknown-linux-musl"]);
	try {
		const calls = [];
		const restored = repackAppImage({
			...build,
			arch: "x86_64",
			env: { PATH: "/bin" },
			run: (program, args, options) => {
				calls.push({ program, args, env: options.env, old: existsSync(build.appimage) });
				writeFileSync(build.appimage, "new");
				return { status: 0 };
			},
		});
		assert.deepEqual(restored, ["maxd-x86_64-unknown-linux-musl"]);
		assert.equal(
			readFileSync(join(build.resources, "maxd-x86_64-unknown-linux-musl"), "utf8"),
			"maxd-x86_64-unknown-linux-musl bytes"
		);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].program, join(build.tools, "linuxdeploy-plugin-appimage.AppImage"));
		assert.deepEqual(calls[0].args, ["--appimage-extract-and-run", "--appdir", build.appDir]);
		assert.deepEqual(calls[0].env, {
			PATH: "/bin",
			OUTPUT: build.appimage,
			ARCH: "x86_64",
			APPIMAGE_EXTRACT_AND_RUN: "1",
		});
		// The old AppImage is gone before the plugin writes the new one.
		assert.equal(calls[0].old, false);
		assert.equal(readFileSync(build.appimage, "utf8"), "new");
	} finally {
		rmSync(build.dir, { recursive: true, force: true });
	}
});

test("the AppImage stays as Tauri made it when linuxdeploy changed nothing", () => {
	const build = appImageBuild([]);
	try {
		const restored = repackAppImage({
			...build,
			arch: "aarch64",
			env: {},
			run: () => assert.fail("packed again"),
		});
		assert.deepEqual(restored, []);
		assert.equal(readFileSync(build.appimage, "utf8"), "old");
	} finally {
		rmSync(build.dir, { recursive: true, force: true });
	}
});

test("packing the AppImage again fails without the plugin or when it fails", () => {
	const build = appImageBuild(["SHA256SUMS"]);
	try {
		const failed = { status: 1 };
		assert.throws(
			() => repackAppImage({ ...build, arch: "x86_64", env: {}, run: () => failed }),
			/didn't pack .*AppImage again \(exit 1\)/
		);
		rmSync(join(build.tools, "linuxdeploy-plugin-appimage.AppImage"));
		writeFileSync(join(build.resources, "SHA256SUMS"), "patched");
		assert.throws(
			() => repackAppImage({ ...build, arch: "x86_64", env: {}, run: () => failed }),
			/there's no .*linuxdeploy-plugin-appimage\.AppImage/
		);
	} finally {
		rmSync(build.dir, { recursive: true, force: true });
	}
});

test("the smoke check finds text in a program's bytes", () => {
	const dir = mkdtempSync(join(tmpdir(), "maxhq-holds-"));
	try {
		const program = join(dir, "maxhq-desktop");
		const url = endpoint("owner/MaxHQ", "latest-v2.json");
		writeFileSync(
			program,
			Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(url), Buffer.from([0])])
		);
		assert.ok(holds(program, url));
		assert.ok(!holds(program, endpoint("owner/MaxHQ", "latest.json")));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the script refuses a target it doesn't build and a missing maxd", () => {
	const script = fileURLToPath(new URL("./package-desktop.mjs", import.meta.url));
	const run = (...args) =>
		spawnSync(process.execPath, [script, ...args], {
			encoding: "utf8",
			env: { ...process.env, GITHUB_ACTIONS: "" },
		});
	const musl = run("--target", "x86_64-unknown-linux-musl", "--maxd", script, "--out", "out");
	assert.equal(musl.status, 1);
	assert.match(musl.stderr, /isn't a desktop target/);
	const missing = run(
		"--target",
		"x86_64-unknown-linux-gnu",
		"--maxd",
		"/nonexistent/maxd",
		"--out",
		"o"
	);
	assert.equal(missing.status, 1);
	assert.match(missing.stderr, /there's no maxd at \/nonexistent\/maxd/);
	assert.match(run().stderr, /--target, --maxd and --out are required/);
	// A fleet folder is checked before anything is built or staged.
	const fleet = run(
		"--target",
		"x86_64-unknown-linux-gnu",
		"--maxd",
		script,
		"--fleet",
		"/nonexistent/fleet",
		"--out",
		"o"
	);
	assert.equal(fleet.status, 1);
	assert.match(fleet.stderr, /\/nonexistent\/fleet has no maxd-release\.json/);
});
