// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MACS } from "./bundles.mjs";
import { buildFor, download, problemsIn, readPins, unpack, voiceName } from "./speech-engine.mjs";

const dir = mkdtempSync(join(tmpdir(), "maxhq-speech-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const sum = (text) => createHash("sha256").update(text).digest("hex");

// Pins and an archive for an engine of two small libraries.
const engine = () => {
	const root = join(dir, "engine-macos");
	mkdirSync(join(root, "licenses/ggml"), { recursive: true });
	writeFileSync(join(root, "a.dylib"), "a");
	writeFileSync(join(root, "b.dylib"), "b");
	writeFileSync(join(root, "contract.json"), "{}");
	writeFileSync(join(root, "licenses/ggml/LICENSE"), "MIT");
	const file = join(dir, "engine.tar.gz");
	execFileSync("tar", ["-czf", file, "-C", dir, "engine-macos"]);
	const build = {
		target: "here",
		libraries: ["a", "b"].map((name) => ({ name: `${name}.dylib`, sha256: sum(name) })),
	};
	const pins = {
		engine: { version: "1", builds: [build] },
		voice: { url: "https://example.com/x/voice.gguf?download=true", sha256: sum("voice") },
	};
	return { archive: readFileSync(file), build, pins };
};

test("the pins have an engine for every Mac a release builds for", () => {
	const pins = readPins();
	for (const { target } of Object.values(MACS)) {
		const names = buildFor(pins, target).libraries.map(({ name }) => name);
		assert.ok(names.includes("libtranscribe.dylib"), target);
	}
	assert.throws(() => buildFor(pins, "riscv64-apple-darwin"), /no speech engine/);
	assert.match(voiceName(pins), /^silero.*\.gguf$/);
});

test("it unpacks the libraries and their licenses, and nothing else", () => {
	const { archive, build, pins } = engine();
	const out = join(dir, "out");
	unpack(archive, build, out);
	assert.deepEqual(readdirSync(join(out, "lib")).sort(), ["a.dylib", "b.dylib"]);
	assert.equal(readFileSync(join(out, "licenses/ggml/LICENSE"), "utf8"), "MIT");
	assert.deepEqual(problemsIn(out, pins, build), ["voice.gguf is missing"]);
	writeFileSync(join(out, "voice.gguf"), "voice");
	assert.deepEqual(problemsIn(out, pins, build), []);
});

test("a changed, missing or added file is a problem", () => {
	const { archive, build, pins } = engine();
	const out = join(dir, "changed");
	unpack(archive, build, out);
	writeFileSync(join(out, "voice.gguf"), "other");
	writeFileSync(join(out, "lib/a.dylib"), "changed");
	writeFileSync(join(out, "lib/c.dylib"), "c");
	rmSync(join(out, "lib/b.dylib"));
	assert.deepEqual(problemsIn(out, pins, build).sort(), [
		"lib/a.dylib isn't the pinned one",
		"lib/b.dylib is missing",
		"lib/c.dylib isn't one of the engine's libraries",
		"voice.gguf isn't the pinned one",
	]);
});

test("a download that isn't the pinned one is refused after its tries", async () => {
	let asked = 0;
	const server = createServer((_, response) => {
		asked += 1;
		// The first answer is cut short, as by a dropped connection.
		response.end(asked === 1 ? "eng" : "engine");
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	try {
		const url = `http://127.0.0.1:${server.address().port}/engine`;
		const got = await download({ url, sha256: sum("engine") }, { wait: 1 });
		assert.equal(got.toString(), "engine");
		assert.equal(asked, 2);
		await assert.rejects(
			download({ url, sha256: sum("other") }, { tries: 2, wait: 1 }),
			/its SHA-256 is/
		);
	} finally {
		server.close();
	}
});
