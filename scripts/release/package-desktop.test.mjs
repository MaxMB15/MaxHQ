// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	FLEET_STAGE,
	buildEnv,
	bundleOutputs,
	fleetResources,
	holds,
	sidecarName,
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
