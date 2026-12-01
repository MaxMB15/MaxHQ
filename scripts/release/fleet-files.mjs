// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The fleet folder the Windows and Linux apps carry, so they can add and
// update other devices as the Mac does: each maxd-<target> build,
// SHA256SUMS, maxd-release.json and its .sig. fleet-manifest.sh writes it in
// the release's sign-fleet job, package-desktop.mjs --fleet checks it and
// puts it into the installers, and the build jobs check each installer
// carries it unchanged.
//
//   node scripts/release/fleet-files.mjs check <fleet dir> <dir>
//
// checks the fleet folder, then that <dir> holds each of its files with the
// same bytes. With MAXHQ_UNSIGNED_UPDATES=1 the .sig may be missing.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TARGETS, fleetManifest, sha256 } from "./maxd-release.mjs";
import { repoVersion } from "./version.mjs";

export const MANIFEST = "maxd-release.json";
export const SIGNATURE = `${MANIFEST}.sig`;
export const SUMS = "SHA256SUMS";

// The Linux maxd every fleet folder needs, as maxd-sums.sh requires them.
export const LINUX = ["maxd-x86_64-unknown-linux-musl", "maxd-aarch64-unknown-linux-musl"];

// The `sha256sum` listing's sums by file name.
const readSums = (text) =>
	new Map(
		text
			.split("\n")
			.filter((line) => line.trim())
			.map((line) => {
				const match = /^([0-9a-fA-F]{64}) [ *]?(.+)$/.exec(line.trim());
				if (!match) throw new Error(`"${line}" in ${SUMS} isn't "<sha256>  <name>"`);
				return [match[2].split("/").pop(), match[1].toLowerCase()];
			})
	);

// The files of the fleet folder at `dir`, binaries first, once it's checked:
// maxd-release.json is the manifest maxd-release.mjs writes for `version`
// from the binaries beside it, SHA256SUMS lists the same binaries with the
// same sums, both Linux maxd are there, and the .sig is there unless
// `unsigned`.
export const fleetFiles = (dir, { version, unsigned = false }) => {
	const read = (name) => {
		const path = join(dir, name);
		if (!existsSync(path)) throw new Error(`${dir} has no ${name}`);
		return readFileSync(path);
	};
	const text = read(MANIFEST).toString("utf8");
	let manifest;
	try {
		manifest = JSON.parse(text);
	} catch (error) {
		throw new Error(`${MANIFEST} isn't JSON: ${error.message}`, { cause: error });
	}
	if (manifest.version !== version)
		throw new Error(`${MANIFEST} is for ${manifest.version}, not ${version}`);
	const names = Object.keys(manifest.binaries ?? {});
	for (const name of names)
		if (!TARGETS.some((target) => name === `maxd-${target}`))
			throw new Error(`${MANIFEST} lists ${name}, which isn't maxd-<target>`);
	for (const name of LINUX)
		if (!names.includes(name)) throw new Error(`${MANIFEST} doesn't list ${name}`);
	const entries = names.map((name) => [name, sha256(read(name))]);
	if (fleetManifest(version, entries) !== text)
		throw new Error(`${MANIFEST} doesn't match the binaries in ${dir}`);
	const sums = readSums(read(SUMS).toString("utf8"));
	for (const [name, sum] of entries)
		if (sums.get(name) !== sum) throw new Error(`${SUMS} doesn't list ${name} with its sum`);
	for (const name of sums.keys())
		if (!names.includes(name))
			throw new Error(`${SUMS} lists ${name}, which ${MANIFEST} doesn't`);
	const signed = existsSync(join(dir, SIGNATURE));
	if (!signed && !unsigned) throw new Error(`${dir} has no ${SIGNATURE}`);
	return [...names, SUMS, MANIFEST, ...(signed ? [SIGNATURE] : [])];
};

// The files of `fleet` that `dir` lacks or holds with other bytes.
export const differences = (fleet, files, dir) =>
	files.filter((name) => {
		const path = join(dir, name);
		return !existsSync(path) || !readFileSync(path).equals(readFileSync(join(fleet, name)));
	});

const main = () => {
	const [command, fleet, dir, ...rest] = process.argv.slice(2);
	try {
		if (command !== "check" || !fleet || !dir || rest.length)
			throw new Error("usage: fleet-files.mjs check <fleet dir> <dir>");
		const files = fleetFiles(fleet, {
			version: repoVersion(),
			unsigned: process.env.MAXHQ_UNSIGNED_UPDATES === "1",
		});
		const wrong = differences(fleet, files, dir);
		if (wrong.length)
			throw new Error(`${dir} lacks these or holds other bytes: ${wrong.join(", ")}`);
		console.log(`${dir} carries the fleet: ${files.join(", ")}`);
	} catch (error) {
		const prefix = process.env.GITHUB_ACTIONS ? "::error::" : "";
		console.error(`${prefix}fleet-files.mjs: ${error.message}`);
		process.exit(1);
	}
};

if (import.meta.main) main();
