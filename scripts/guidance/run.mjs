// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Checks what MaxHQ's guidance changes in how real agents answer. It asks
// each vendor's CLI the same question in a tiny project, with and without
// the guidance, and prints what the reply gives the user to click beside
// the tokens it took. It spends real tokens under the logins the CLIs
// have, so nothing runs it but you.
//
//   cargo run -p maxhq-core --example agent-tools > target/guidance/tools.json
//   node scripts/guidance/run.mjs target/guidance/tools.json [options]
//
//   --vendor claude,codex,cursor   which to run, all three by default
//   --model <name>                 a model instead of the vendor's cheapest
//   --with on,off                  the guidance, on and off by default
//   --prompt <text>                another question
//   --limit <tokens>               stops before a run past this total
//
// Each run's reply, calls and raw log stay in target/guidance/runs.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { score } from "./score.mjs";
import { VENDORS } from "./vendors.mjs";

const ROOT = fileURLToPath(new URL("../../target/guidance", import.meta.url));

/** The cheapest model of each vendor that people still run. */
const CHEAPEST = { claude: "haiku", codex: "gpt-6-luna", cursor: "composer-2.5" };

/** The project the question is about. */
const FILES = {
	"package.json": `{
	"name": "shop",
	"type": "module",
	"scripts": {
		"test": "node --test"
	}
}
`,
	"src/config.js": `// What the shop runs with.

export const config = {
	name: "shop",
	currency: "EUR",
	port: 4310,
};
`,
	"test/config.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../src/config.js";

test("prices are in euros", () => assert.equal(config.currency, "EUR"));
`,
};

const WANT = { command: "npm test", path: "src/config.js", line: 6 };

const PROMPT =
	"How do I run the tests, where is the port set, and chart these five numbers: " +
	"Mon 12, Tue 19, Wed 31, Thu 28, Fri 54. No need to run anything.";

/** A folder for one run with the project in it, a repository of its own. */
const project = (dir) => {
	const cwd = join(dir, "shop");
	for (const [name, text] of Object.entries(FILES)) {
		mkdirSync(dirname(join(cwd, name)), { recursive: true });
		writeFileSync(join(cwd, name), text);
	}
	const env = Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"));
	execFileSync("git", ["init", "-q", cwd], { env: Object.fromEntries(env) });
	return cwd;
};

const total = ({ tokens }) => (tokens ? tokens.input + tokens.cached + tokens.output : 0);

const main = async () => {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			vendor: { type: "string", default: "claude,codex,cursor" },
			model: { type: "string" },
			with: { type: "string", default: "off,on" },
			prompt: { type: "string", default: PROMPT },
			limit: { type: "string", default: "100000" },
		},
	});
	if (positionals.length !== 1) {
		console.error("usage: node scripts/guidance/run.mjs <tools.json> [options]");
		process.exit(2);
	}
	const tools = JSON.parse(readFileSync(positionals[0], "utf8"));
	const runs = join(ROOT, "runs");
	mkdirSync(runs, { recursive: true });
	let spent = 0;
	for (const vendor of values.vendor.split(",")) {
		for (const guided of values.with.split(",")) {
			if (spent >= Number(values.limit)) {
				console.log(`Stopped at ${spent} tokens.`);
				return;
			}
			const dir = join(
				runs,
				`${String(readdirSync(runs).length + 1).padStart(2, "0")}-${vendor}-${guided}`
			);
			if (existsSync(dir)) throw new Error(`${dir} is there already`);
			const cwd = project(dir);
			const server = join(dir, "server.json");
			const calls = join(dir, "calls.jsonl");
			writeFileSync(server, JSON.stringify(tools[guided][vendor]));
			writeFileSync(calls, "");
			const model = values.model ?? CHEAPEST[vendor];
			const run = await VENDORS[vendor]({
				cwd,
				server,
				calls,
				log: join(dir, "log.jsonl"),
				model,
				prompt: values.prompt,
			});
			const result = { vendor, model, guided, ...score(run, WANT), ...run };
			writeFileSync(join(dir, "result.json"), `${JSON.stringify(result, null, "\t")}\n`);
			spent += total(run);
			const { command, file, chart, tokens, error } = result;
			const used = tokens
				? `${tokens.input} in, ${tokens.cached} cached, ${tokens.output} out`
				: "tokens unknown";
			console.log(
				[
					vendor,
					run.models.join("+"),
					guided,
					command,
					file,
					chart,
					used,
					error ?? "",
				].join(" | ")
			);
		}
	}
	console.log(`${spent} tokens`);
};

await main();
