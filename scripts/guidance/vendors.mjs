// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Runs one prompt through a vendor's real CLI, as close to how MaxHQ runs
// it as a script can, with MaxHQ's tools served by stub.mjs. Each runs
// under the login its CLI already has, in a folder of its own, and none of
// them in a mode that skips permissions.
//
// Each function resolves with the reply's text, the calls to MaxHQ's tools
// and what the CLI says the run used.

import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { answerTo } from "./stub.mjs";

const STUB = fileURLToPath(new URL("stub.mjs", import.meta.url));

/** The longest a run may take. */
const DEADLINE_MS = 240_000;

/** This process's variables without the ones a surrounding agent set. */
const cleanEnv = (also = {}) => {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|GIT_)/.test(name))
	);
	return { ...env, ...also };
};

/** Starts a CLI whose stdin and stdout carry a line of JSON a message. */
const start = (command, args, { cwd, env, log, onLine }) => {
	const child = spawn(command, args, {
		cwd,
		env: cleanEnv(env),
		stdio: ["pipe", "pipe", "pipe"],
	});
	const lines = [];
	let stderr = "";
	child.stderr.on("data", (chunk) => (stderr += chunk));
	createInterface({ input: child.stdout }).on("line", (line) => {
		let message;
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		lines.push(message);
		onLine(message);
	});
	const ended = new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("exit", () => {
			clearTimeout(late);
			writeFileSync(log, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
			resolve(stderr);
		});
	});
	const late = setTimeout(() => child.kill(), DEADLINE_MS);
	return {
		send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
		end: () => child.stdin.end(),
		kill: () => child.kill(),
		ended,
	};
};

const readCalls = (file) =>
	readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));

/**
 * Claude Code as `claude -p` on stream JSON. MaxHQ serves its tools over
 * the same pipe; here they come from the stub on stdio, and the built-in
 * tools are cut to the few the prompt needs, `tools`, so a run costs less.
 */
export const claude = async ({
	cwd,
	env,
	server,
	calls,
	log,
	model,
	prompt,
	tools = "Bash,Read,Write,ToolSearch",
}) => {
	const mcp = {
		mcpServers: { maxhq: { command: process.execPath, args: [STUB, server, calls] } },
	};
	let reply = "";
	let result = {};
	const cli = start(
		"claude",
		[
			"-p",
			...["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
			...["--permission-mode", "acceptEdits", "--allowedTools", "mcp__maxhq"],
			...["--model", model, "--tools", tools],
			...["--mcp-config", JSON.stringify(mcp), "--strict-mcp-config"],
			...["--setting-sources", "", "--no-session-persistence", "--max-turns", "8"],
		],
		{
			cwd,
			env,
			log,
			onLine: (message) => {
				if (message.type === "assistant")
					for (const part of message.message.content)
						if (part.type === "text") reply += `${part.text}\n\n`;
				if (message.type === "result") {
					result = message;
					cli.end();
				}
			},
		}
	);
	cli.send({ type: "user", message: { role: "user", content: prompt } });
	const stderr = await cli.ended;
	const usage = Object.entries(result.modelUsage ?? {});
	const sum = (name) => usage.reduce((total, [, used]) => total + (used[name] ?? 0), 0);
	return {
		reply,
		calls: readCalls(calls),
		error: result.is_error === false ? null : (result.result ?? stderr.trim()),
		models: usage.map(([name]) => name),
		tokens: {
			input: sum("inputTokens") + sum("cacheCreationInputTokens"),
			cached: sum("cacheReadInputTokens"),
			output: sum("outputTokens"),
		},
	};
};

/**
 * Codex through `codex app-server`, with the tools as the thread's
 * `dynamicTools` and the guidance as its developer instructions, the way
 * maxd sends both. `config` is more settings for the CLI's `-c`.
 */
export const codex = async ({ cwd, env, server, calls, log, model, prompt, config = [] }) => {
	const { dynamicTools, developerInstructions } = JSON.parse(readFileSync(server, "utf8"));
	const called = [];
	const tokens = { input: 0, cached: 0, output: 0 };
	let reply = "";
	let error = null;
	let next = 0;
	const asked = new Map();
	const request = (method, params, then) => {
		next += 1;
		asked.set(next, then);
		cli.send({ id: next, method, params });
	};
	const off = ["plugins", "apps", "hooks", "multi_agent", "image_generation"];
	const cli = start(
		"codex",
		[
			"app-server",
			...config.flatMap((one) => ["-c", one]),
			...off.flatMap((f) => ["--disable", f]),
		],
		{
			cwd,
			env,
			log,
			onLine: (message) => {
				if (message.id !== undefined && message.method) {
					// A request of its own: a MaxHQ call is noted and answered,
					// and whatever asks for more than the sandbox gets a no.
					if (message.method === "item/tool/call") {
						const { tool, arguments: args } = message.params;
						called.push({ name: tool, arguments: args });
						const contentItems = [{ type: "inputText", text: answerTo(tool) }];
						cli.send({ id: message.id, result: { contentItems, success: true } });
					} else {
						cli.send({ id: message.id, error: { code: -32601, message: "Not here." } });
					}
				} else if (message.id !== undefined) {
					if (message.error) {
						error = message.error.message;
						cli.end();
					} else asked.get(message.id)?.(message.result);
				} else if (message.method === "item/completed") {
					const { item } = message.params;
					if (item.type === "agentMessage") reply += `${item.text}\n\n`;
				} else if (message.method === "thread/tokenUsage/updated") {
					const { total } = message.params.tokenUsage;
					tokens.cached = total.cachedInputTokens;
					tokens.input = total.inputTokens - total.cachedInputTokens;
					tokens.output = total.outputTokens;
				} else if (message.method === "turn/completed") {
					error = message.params.turn.error?.message ?? null;
					cli.end();
				}
			},
		}
	);
	request(
		"initialize",
		{
			clientInfo: { name: "maxhq", title: "MaxHQ", version: "0.0.0" },
			capabilities: { experimentalApi: true },
		},
		() => {
			cli.send({ method: "initialized" });
			request(
				"thread/start",
				{
					cwd,
					model,
					approvalPolicy: "never",
					sandbox: "workspace-write",
					ephemeral: true,
					dynamicTools,
					developerInstructions,
				},
				({ thread }) =>
					request("turn/start", {
						threadId: thread.id,
						input: [{ type: "text", text: prompt }],
					})
			);
		}
	);
	const stderr = await cli.ended;
	if (!reply && !error) error = stderr.trim().slice(-400) || "no reply";
	writeFileSync(calls, called.map((call) => `${JSON.stringify(call)}\n`).join(""));
	return { reply, calls: called, error, models: [model], tokens };
};

/**
 * Cursor through `agent acp`, with the tools as the session's stdio MCP
 * server, the way maxd names `maxd mcp`. The CLI says nothing of tokens
 * over ACP, so they stay null unless a version starts to.
 */
export const cursor = async ({ cwd, env, server, calls, log, model, prompt }) => {
	let reply = "";
	let error = null;
	let tokens = null;
	let next = 0;
	const asked = new Map();
	const request = (method, params, then) => {
		next += 1;
		asked.set(next, then);
		cli.send({ jsonrpc: "2.0", id: next, method, params });
	};
	const cli = start(
		"cursor-agent",
		["--disable-project-configs", "--trust", "--sandbox", "enabled", "acp"],
		{
			cwd,
			env,
			log,
			onLine: (message) => {
				if (message.method === "session/request_permission") {
					// MaxHQ's own tools may run. Anything else is refused.
					const { options, toolCall } = message.params;
					const kind = /maxhq/.test(JSON.stringify(toolCall))
						? "allow_once"
						: "reject_once";
					const option = options.find((one) => one.kind === kind) ?? options.at(-1);
					const outcome = { outcome: "selected", optionId: option.optionId };
					cli.send({ jsonrpc: "2.0", id: message.id, result: { outcome } });
				} else if (message.method && message.id !== undefined) {
					const refused = { code: -32601, message: "Not here." };
					cli.send({ jsonrpc: "2.0", id: message.id, error: refused });
				} else if (message.method === "session/update") {
					const { update } = message.params;
					if (update.sessionUpdate === "agent_message_chunk")
						reply += update.content.text ?? "";
					else if (update.sessionUpdate === "tool_call") reply += "\n\n";
				} else if (message.id !== undefined) {
					if (message.error) {
						error = message.error.message;
						cli.kill();
					} else asked.get(message.id)?.(message.result);
				}
			},
		}
	);
	request(
		"initialize",
		{
			protocolVersion: 1,
			clientCapabilities: {
				fs: { readTextFile: false, writeTextFile: false },
				terminal: false,
				_meta: { parameterizedModelPicker: true },
			},
			clientInfo: { name: "maxhq", title: "MaxHQ", version: "0.0.0" },
		},
		() =>
			request(
				"session/new",
				{
					cwd,
					mcpServers: [
						{
							name: "maxhq",
							command: process.execPath,
							args: [STUB, server, calls],
							env: [],
						},
					],
				},
				({ sessionId, configOptions = [] }) => {
					const go = () =>
						request(
							"session/prompt",
							{ sessionId, prompt: [{ type: "text", text: prompt }] },
							(result) => {
								if (result.usage) tokens = result.usage;
								cli.kill();
							}
						);
					const models = configOptions.find((option) => option.category === "model");
					const known = models?.options.flatMap((one) => one.options ?? one) ?? [];
					const picked = known.find((one) => one.value.startsWith(model));
					if (!picked) {
						error = `no model ${model} among ${known.map((one) => one.value).join(", ")}`;
						cli.kill();
					} else {
						const params = { sessionId, configId: models.id, value: picked.value };
						request("session/set_config_option", params, go);
					}
				}
			)
	);
	const stderr = await cli.ended;
	if (!reply && !error) error = stderr.trim().slice(-400) || "no reply";
	return { reply, calls: readCalls(calls), error, models: [model], tokens };
};

export const VENDORS = { claude, codex, cursor };
