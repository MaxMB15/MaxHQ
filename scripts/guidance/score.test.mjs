// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { test } from "node:test";

import { score } from "./score.mjs";
import { answer } from "./stub.mjs";

const want = { command: "npm test", path: "src/config.js", line: 6 };
const scored = (reply, calls = []) => score({ reply, calls }, want);

test("a command counts by what the app lets you do with it", () => {
	const command = (reply) => scored(reply).command;
	assert.equal(command("Run this:\n\n```sh\nnpm test\n```\n"), "labeled");
	assert.equal(command("Run this:\n\n```\nnpm test\n```\n"), "run");
	assert.equal(command('```json\n{ "run": "npm test" }\n```\n'), "block");
	assert.equal(command("Run `npm test`."), "inline");
	assert.equal(command("Use the test script."), "none");
});

test("a file counts by whether it opens, and at its line", () => {
	const file = (reply) => scored(reply).file;
	assert.equal(file("See [the config](src/config.js:6)."), "link:line");
	assert.equal(file("See [the config](/work/shop/src/config.js)."), "link");
	assert.equal(file("See `src/config.js:6`."), "code:line");
	assert.equal(file("See `src/config.js`, line 6."), "code");
	assert.equal(file("See src/config.js."), "plain");
	assert.equal(file("```js\n// src/config.js\n```\n"), "none");
});

test("numbers count by what draws them", () => {
	const chart = (reply, calls) => scored(reply, calls).chart;
	assert.equal(chart("Here it is.", [{ name: "show_visual" }]), "tool");
	assert.equal(chart('```html visual title="Week"\n<p></p>\n```\n'), "fence");
	assert.equal(chart("```mermaid\nxychart-beta\n```\n"), "mermaid");
	assert.equal(chart("```\nMon ████ 12\n```\n"), "drawing");
	assert.equal(chart("| Day | Value |\n|---|---|\n| Mon | 12 |\n"), "table");
	assert.equal(chart("Friday was the best day."), "none");
});

test("the stub answers the handshake and only writes a call down", () => {
	const server = { initialize: { instructions: "Be kind." }, tools: [{ name: "show_visual" }] };
	const calls = [];
	const ask = (method, params) =>
		answer(server, { id: 1, method, params }, (call) => calls.push(call));
	const hello = ask("initialize", { protocolVersion: "2025-06-18" }).result;
	assert.deepEqual(hello, { instructions: "Be kind.", protocolVersion: "2025-06-18" });
	assert.deepEqual(ask("tools/list").result.tools, server.tools);
	ask("tools/call", { name: "show_visual", arguments: { title: "Week" } });
	assert.deepEqual(calls, [{ name: "show_visual", arguments: { title: "Week" } }]);
	assert.equal(ask("resources/list").error.code, -32601);
	assert.equal(answer(server, { method: "notifications/initialized" }, assert.fail), null);
});
