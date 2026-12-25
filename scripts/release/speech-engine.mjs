// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Gets the speech engine the Mac app carries, for package-macos.sh.
//
//   node scripts/release/speech-engine.mjs fetch --target <triple> --out <dir>
//   node scripts/release/speech-engine.mjs check --target <triple> --out <dir>
//
// fetch downloads the engine's archive and the voice detection model that
// crates/speech/src/pins.json pins, checks both against their SHA-256, and
// leaves in <dir>: lib/ with the libraries, their licenses in licenses/ and
// the model. check fails unless lib/ and the model are still exactly what's
// pinned. The signing job runs it first, so it never puts our signature on
// anything else. Off the Mac, the app downloads the same files itself.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const PINS = fileURLToPath(new URL("../../crates/speech/src/pins.json", import.meta.url));

export const readPins = () => JSON.parse(readFileSync(PINS, "utf8"));

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const buildFor = (pins, target) => {
	const build = pins.engine.builds.find((one) => one.target === target);
	if (!build) throw new Error(`pins.json has no speech engine for ${target}`);
	return build;
};

export const voiceName = (pins) => basename(new URL(pins.voice.url).pathname);

// What in `dir` isn't what's pinned, in words, or nothing.
export const problemsIn = (dir, pins, build) => {
	const left = new Map(build.libraries.map(({ name, sha256: sum }) => [name, sum]));
	const problems = [];
	for (const name of readdirSync(join(dir, "lib"))) {
		const sum = left.get(name);
		left.delete(name);
		if (sum === undefined) problems.push(`lib/${name} isn't one of the engine's libraries`);
		else if (sha256(readFileSync(join(dir, "lib", name))) !== sum)
			problems.push(`lib/${name} isn't the pinned one`);
	}
	for (const name of left.keys()) problems.push(`lib/${name} is missing`);
	const voice = voiceName(pins);
	if (!readdirSync(dir).includes(voice)) problems.push(`${voice} is missing`);
	else if (sha256(readFileSync(join(dir, voice))) !== pins.voice.sha256)
		problems.push(`${voice} isn't the pinned one`);
	return problems;
};

// A pinned file's bytes, once they match. A dropped connection gets three
// more tries.
export const download = async (pin, { tries = 4, wait = 10_000 } = {}) => {
	for (let left = tries - 1; ; left -= 1) {
		try {
			const response = await fetch(pin.url);
			if (!response.ok) throw new Error(`the server said ${response.status}`);
			const bytes = Buffer.from(await response.arrayBuffer());
			const sum = sha256(bytes);
			if (sum !== pin.sha256) throw new Error(`its SHA-256 is ${sum}, not ${pin.sha256}`);
			return bytes;
		} catch (error) {
			if (left <= 0) throw new Error(`${pin.url}: ${error.message}`, { cause: error });
			await new Promise((done) => setTimeout(done, wait));
		}
	}
};

// Unpacks the archive's libraries and licenses into `dir`.
export const unpack = (archive, build, dir) => {
	const temp = mkdtempSync(join(tmpdir(), "maxhq-speech-engine-"));
	try {
		writeFileSync(join(temp, "engine.tar.gz"), archive);
		const out = join(temp, "out");
		mkdirSync(out);
		execFileSync("tar", [
			"-xzf",
			join(temp, "engine.tar.gz"),
			"-C",
			out,
			"--strip-components",
			"1",
		]);
		mkdirSync(join(dir, "lib"), { recursive: true });
		for (const { name } of build.libraries)
			copyFileSync(join(out, name), join(dir, "lib", name));
		cpSync(join(out, "licenses"), join(dir, "licenses"), { recursive: true });
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
};

const main = async () => {
	const { values, positionals } = parseArgs({
		options: { target: { type: "string" }, out: { type: "string" } },
		allowPositionals: true,
	});
	const [verb] = positionals;
	const { target, out } = values;
	if (!["fetch", "check"].includes(verb) || !target || !out)
		throw new Error("usage: speech-engine.mjs fetch|check --target <triple> --out <dir>");
	const pins = readPins();
	const build = buildFor(pins, target);
	if (verb === "fetch") {
		const [archive, voice] = await Promise.all([download(build.archive), download(pins.voice)]);
		rmSync(out, { recursive: true, force: true });
		mkdirSync(out, { recursive: true });
		unpack(archive, build, out);
		writeFileSync(join(out, voiceName(pins)), voice);
	}
	const problems = problemsIn(out, pins, build);
	if (problems.length > 0) throw new Error(problems.join("; "));
	console.log(`Speech engine ${pins.engine.version} for ${target} is the pinned one.`);
};

if (import.meta.main)
	main().catch((error) => {
		console.error(
			process.env.GITHUB_ACTIONS
				? `::error::speech-engine.mjs: ${error.message}`
				: `speech-engine.mjs: ${error.message}`
		);
		process.exit(1);
	});
