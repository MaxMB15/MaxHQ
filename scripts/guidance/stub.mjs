// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Stands in for MaxHQ's tools as a stdio MCP server: it lists the tools
// and the guidance it's given, and only writes down the calls. An agent
// under test can't reach maxd, start an agent or touch a device with it.
//
//   node scripts/guidance/stub.mjs <server.json> <calls.jsonl>
//
// <server.json> holds the `initialize` result and the `tools`, as the
// agent-tools example prints them.

import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

/** What the agent reads after a call. */
export const answerTo = (name) =>
	({
		show_visual: "The user sees it on your timeline.",
		open_file: "The file is open in the user's viewer.",
		send_attachments: "The user sees the files.",
	})[name] ?? "Done.";

/** The answer to one JSON-RPC `message`, or null for a notification. */
export const answer = (server, message, record) => {
	if (message.id === undefined || message.id === null) return null;
	const reply = (result) => ({ jsonrpc: "2.0", id: message.id, result });
	switch (message.method) {
		case "initialize":
			return reply({
				...server.initialize,
				protocolVersion:
					message.params?.protocolVersion ?? server.initialize.protocolVersion,
			});
		case "ping":
			return reply({});
		case "tools/list":
			return reply({ tools: server.tools });
		case "tools/call": {
			const { name, arguments: args } = message.params;
			record({ name, arguments: args });
			return reply({ content: [{ type: "text", text: answerTo(name) }] });
		}
		default:
			return {
				jsonrpc: "2.0",
				id: message.id,
				error: { code: -32601, message: `No method ${message.method}.` },
			};
	}
};

const main = () => {
	const [serverFile, callsFile] = process.argv.slice(2);
	if (!serverFile || !callsFile) {
		console.error("usage: node scripts/guidance/stub.mjs <server.json> <calls.jsonl>");
		process.exit(2);
	}
	const server = JSON.parse(readFileSync(serverFile, "utf8"));
	const record = (call) => appendFileSync(callsFile, `${JSON.stringify(call)}\n`);
	createInterface({ input: process.stdin }).on("line", (line) => {
		if (!line.trim()) return;
		const said = answer(server, JSON.parse(line), record);
		if (said) process.stdout.write(`${JSON.stringify(said)}\n`);
	});
};

if (import.meta.main) main();
