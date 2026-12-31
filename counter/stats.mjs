// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Prints the counter's totals as tables, one for each query in stats.sql.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const TITLES = [
	"Devices a day, over the last 30 days",
	"Devices a week, from Monday",
	"Devices a month. Compare stayed with the new ones of the month before",
	"Systems and versions, in days used over the last 30 days",
];

// wrangler shows no results for a file, only for a command, and would take
// one that starts with a comment for an option.
const sql = readFileSync(new URL("stats.sql", import.meta.url), "utf8")
	.replace(/^--.*$/gm, "")
	.trim();
const reply = execFileSync(
	"pnpm",
	["dlx", "wrangler@4", "d1", "execute", "maxhq-counter", "--remote", "--json", "--command", sql],
	{ cwd: import.meta.dirname, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
);
const tables = JSON.parse(reply.slice(reply.indexOf("[")));
tables.forEach(({ results }, i) => {
	console.log(`\n${TITLES[i]}`);
	if (results.length > 0) console.table(results);
	else console.log("Nothing yet.");
});
