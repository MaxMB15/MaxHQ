// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent, DeviceSettings, McpServer } from "../bindings";
import { account, agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import { mcpCard, mcpLine, mcpRows } from "./mcp";

const server = (
	name: string,
	state: McpServer["state"],
	more: Partial<McpServer> = {}
): McpServer => ({ name, state, ...more });

const held = (servers: McpServer[], more: Partial<Agent> = {}): Agent =>
	agent({
		id: "a",
		workspace: "ws",
		account: "mine",
		vendor: "claude",
		mcp: { servers },
		...more,
	});

/** A view with the agent's folder on this Mac, or elsewhere, and its login in `folder`. */
const view = ({ folder = "/Users/me/.claude", remote = false, os = "macos" } = {}) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				links: [
					link({
						id: "l",
						device: "dev",
						...(remote ? {} : { route: { type: "local" } }),
					}),
				],
				devices: [device({ id: "dev", os })],
				workspaces: [workspace({ id: "ws", device: "dev" })],
				accounts: [account({ id: "mine", device: "dev", config_dir: folder })],
			}),
			{
				entity: "device_settings",
				device: "dev",
				windows_shell: "pwsh",
			} as { entity: "device_settings" } & DeviceSettings,
		],
	});

const command = (servers: McpServer[], where = view(), more: Partial<Agent> = {}) =>
	mcpRows(where, held(servers, more), "desktop")[0]?.help?.command;

describe("mcpLine", () => {
	const lineOf = (servers: McpServer[]) => mcpLine({ mcp: { servers } });

	it("says nothing for a CLI that lists no servers, as from an older maxd", () => {
		expect(mcpLine({})).toBeNull();
		expect(lineOf([])).toBeNull();
	});

	it("counts the servers that work, and stays quiet about the CLI's own", () => {
		const mcp = [
			server("docs", "connected"),
			server("db", "connected"),
			server("mail", "starting"),
			server("codex_apps", "failed", { own: "cli" }),
		];
		expect(lineOf(mcp)).toEqual({ text: "2 connected", trouble: false });
	});

	it("names the one in trouble, also once its card is dismissed", () => {
		const failed = server("db", "failed", { dismissed: true });
		expect(lineOf([server("docs", "connected"), failed])).toEqual({
			text: "db failed",
			trouble: true,
		});
		expect(lineOf([server("plugin:docs:docs", "needs_sign_in")])?.text).toBe(
			"docs (plugin) needs a sign-in"
		);
		expect(lineOf([server("plugin:acme:db", "failed")])?.text).toBe("acme db (plugin) failed");
	});

	it("counts several", () => {
		const mcp = [server("db", "failed"), server("docs", "needs_sign_in")];
		expect(lineOf(mcp)?.text).toBe("2 aren't connected");
	});
});

describe("mcpRows", () => {
	it("puts the servers in trouble first, MaxHQ's own ahead", () => {
		const mcp = [
			server("docs", "connected"),
			server("db", "failed"),
			server("maxhq", "failed", { own: "maxhq" }),
			server("mail", "off"),
		];
		const rows = mcpRows(view(), held(mcp), "desktop");
		expect(rows.map(({ name, status, tone }) => [name, status, tone])).toEqual([
			["maxhq", "Failed", "trouble"],
			["db", "Failed", "trouble"],
			["docs", "Connected", "works"],
			["mail", "Off", "quiet"],
		]);
		expect(rows[0]?.note).toContain("can't start or message other agents");
		expect(rows[0]?.help).toBeNull();
	});

	it("says why a server failed", () => {
		const note = (why: McpServer["why"], vendor: Agent["vendor"] = "codex") =>
			mcpRows(view(), held([server("db", "failed", { why })], { vendor }), "desktop")[0]
				?.note;
		expect(note({ kind: "timed_out", seconds: 30 })).toBe(
			"It didn't answer within 30 seconds."
		);
		expect(note({ kind: "said", text: "no such file" })).toBe("Codex says: no such file");
		expect(note(null, "claude")).toBe("Claude Code couldn't start it, or it doesn't answer.");
	});

	it("gives the command that signs in with the agent's own CLI and login", () => {
		const docs = [server("docs", "needs_sign_in")];
		const codex = { vendor: "codex" } as const;
		expect(command(docs)).toBe("claude mcp login docs");
		expect(command([server("claude.ai Mail", "needs_sign_in")])).toBe(
			"claude mcp login 'claude.ai Mail'"
		);
		expect(command([server("plugin:docs:docs", "needs_sign_in")])).toBe(
			"claude mcp login plugin:docs:docs"
		);
		expect(command(docs, view({ folder: "/Users/me/.claude-work" }))).toBe(
			"CLAUDE_CONFIG_DIR=/Users/me/.claude-work claude mcp login docs"
		);
		expect(command(docs, view({ folder: "/Users/me/.codex" }), codex)).toBe(
			"codex mcp login docs"
		);
		expect(command(docs, view({ folder: "/srv/codex" }), codex)).toBe(
			"CODEX_HOME=/srv/codex codex mcp login docs"
		);
	});

	it("prints the page's address where no browser of yours can open", () => {
		const docs = [server("docs", "needs_sign_in")];
		expect(command(docs, view({ remote: true }))).toBe("claude mcp login docs --no-browser");
		expect(mcpRows(view(), held(docs), "phone")[0]?.help?.command).toBe(
			"claude mcp login docs --no-browser"
		);
	});

	it("writes the command for the device's own shell", () => {
		const work = view({ os: "windows", folder: "C:\\Users\\me\\.claude-work" });
		expect(command([server("my docs", "needs_sign_in")], work)).toBe(
			"$env:CLAUDE_CONFIG_DIR = 'C:\\Users\\me\\.claude-work'; claude mcp login 'my docs'"
		);
		const own = view({ os: "windows", folder: "C:\\Users\\me\\.claude" });
		expect(command([server("docs", "needs_sign_in")], own)).toBe("claude mcp login docs");
	});

	it("never lets a server's name run anything", () => {
		expect(command([server("$(touch x); 'y", "needs_sign_in")])).toBe(
			"claude mcp login '$(touch x); '\\''y'"
		);
		expect(command([server("--help", "needs_sign_in")])).toBeUndefined();
		expect(command([server("cut short…", "needs_sign_in")])).toBeUndefined();
	});

	it("has Claude Code say why, where it gave no reason, and leaves Codex's as it is", () => {
		const db = [server("db", "failed")];
		expect(command(db)).toBe("claude mcp get db");
		expect(command(db, view(), { vendor: "codex" })).toBeUndefined();
	});
});

describe("mcpCard", () => {
	it("shows nothing while every server works or its card is dismissed", () => {
		expect(mcpCard(view(), held([]))).toBeNull();
		const mcp = [
			server("docs", "connected"),
			server("mail", "starting"),
			server("db", "failed", { dismissed: true }),
			server("codex_apps", "failed", { own: "cli" }),
		];
		expect(mcpCard(view(), held(mcp))).toBeNull();
	});

	it("shows nothing for an agent that moved to another device", () => {
		const moved = { to: { device: "other", agent: "b" } };
		expect(mcpCard(view(), held([server("db", "failed")], { moved }))).toBeNull();
	});

	it("names one server and says what helps", () => {
		const signIn = mcpCard(view(), held([server("docs", "needs_sign_in")]));
		expect(signIn?.title).toBe("The MCP server docs needs a sign-in");
		expect(signIn?.body).toContain("Sign in with the command");
		const failed = mcpCard(view(), held([server("db", "failed")]));
		expect(failed?.title).toBe("The MCP server db failed");
		expect(failed?.body).toContain("Restart the CLI");
	});

	it("counts several, without the ones you dismissed", () => {
		const mcp = [
			server("docs", "needs_sign_in"),
			server("mail", "needs_sign_in"),
			server("db", "failed", { dismissed: true }),
		];
		const card = mcpCard(view(), held(mcp));
		expect(card?.title).toBe("2 MCP servers need a sign-in");
		expect(card?.rows.map((row) => row.name)).toEqual(["docs", "mail"]);
		const mixed = [server("docs", "needs_sign_in"), server("db", "failed")];
		expect(mcpCard(view(), held(mixed))?.title).toBe("2 MCP servers aren't connected");
	});

	it("says it plainly when MaxHQ's own tools are missing", () => {
		const mcp = [server("docs", "needs_sign_in"), server("maxhq", "failed", { own: "maxhq" })];
		expect(mcpCard(view(), held(mcp))?.title).toBe("This agent can't reach MaxHQ");
	});
});
