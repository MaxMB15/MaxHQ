// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the scripts here that open the app in a browser share: their
// arguments, Playwright, and a server for the builds.

import { createReadStream, existsSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";

/** The `--flags` and the folders on the command line. */
export const argsOf = () => {
	const flags = new Map();
	const builds = [];
	for (const arg of process.argv.slice(2)) {
		const flag = /^--([a-z]+)(?:=(.*))?$/.exec(arg);
		if (flag) flags.set(flag[1], flag[2] ?? "");
		else builds.push(path.resolve(arg));
	}
	return { flags, builds };
};

/** Stops with a word on how to use the script unless every one of `builds` is there. */
export const needBuilds = (builds, usage) => {
	if (builds.length > 0 && builds.every((dir) => existsSync(path.join(dir, "index.html"))))
		return;
	console.error(`usage: ${usage}`);
	process.exit(2);
};

/** Playwright, from the folder in PLAYWRIGHT. */
export const playwright = () => {
	const home = path.resolve(process.env.PLAYWRIGHT ?? "node_modules/playwright-core");
	if (!existsSync(path.join(home, "index.js"))) {
		console.error(`Set PLAYWRIGHT to the folder of playwright-core. It isn't in ${home}.`);
		process.exit(2);
	}
	return createRequire(path.join(home, "package.json"))("./index.js");
};

const TYPES = {
	".html": "text/html",
	".js": "text/javascript",
	".css": "text/css",
	".svg": "image/svg+xml",
	".wasm": "application/wasm",
	".woff2": "font/woff2",
};

// Two builds come from one port. The name the page asks for tells which.
const HOSTS = ["localhost", "127.0.0.1"];

/** Serves up to two builds, each at its own address. */
export const serve = async (builds, port) => {
	const server = createServer((request, response) => {
		const dir = builds[HOSTS.indexOf(request.headers.host.split(":")[0])] ?? builds[0];
		const name = new URL(request.url, "http://localhost").pathname;
		const file = path.join(dir, path.normalize(name === "/" ? "/index.html" : name));
		if (!file.startsWith(dir) || !existsSync(file)) return response.writeHead(404).end();
		response.writeHead(200, {
			"Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
		});
		createReadStream(file).pipe(response);
	});
	await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
	return {
		urls: builds.map((_, n) => `http://${HOSTS[n]}:${port}/`),
		stop: () => server.close(),
	};
};
