// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The MCP servers an agent's CLI is set up with, in words. Nothing speaks
// up while they work. One that failed or needs a sign-in says so in the
// agent's menu, on a card in its conversation until you dismiss it, and on
// the page that lists them all, each time with what helps: the command that
// signs in or says more, for a shell where the agent runs, and Restart CLI,
// which has the CLI try again. MaxHQ's own server speaks louder, since an
// agent without it can't start or message others. A `maxd` from before
// `MCP_STATUS_SINCE` lists no servers, so the app then shows none of this.

import type { Agent, McpServer, McpState } from "../bindings";
import { quoteFor } from "../changes/git-commands";
import { t } from "../i18n";
import { isRemoteDevice } from "../ports/select";
import { forLogin } from "../settings/logins";
import { shellOn } from "../settings/windows-shell";
import type { ViewState } from "../view/replica";

import { agentDevice } from "./move-agent";

/** Whether the agent goes without a server's tools and you can help it. */
export const mcpInTrouble = (server: McpServer): boolean =>
	(server.state === "failed" || server.state === "needs_sign_in") && server.own !== "cli";

/** What the agent's CLI is called where a sentence is about the CLI. */
const cliName = (agent: Pick<Agent, "vendor">): string =>
	agent.vendor === "codex" ? "Codex" : "Claude Code";

/**
 * A server's name as the app shows it. Claude Code calls one a plugin
 * brings `plugin:docs:docs`, for the plugin and its server.
 */
const shownName = ({ name }: McpServer): string => {
	const [, plugin, server] = /^plugin:([^:]+):(.+)$/.exec(name) ?? [];
	if (plugin === undefined || server === undefined) return name;
	return t("{{name}} (plugin)", { name: server === plugin ? server : `${plugin} ${server}` });
};

/** What a server's state is called. */
const STATES: Readonly<Record<McpState, string>> = {
	get connected() {
		return t("Connected");
	},
	get starting() {
		return t("Not connected yet");
	},
	get needs_sign_in() {
		return t("Needs a sign-in");
	},
	get failed() {
		return t("Failed");
	},
	get off() {
		return t("Off");
	},
};

/** A command to run where the agent runs, and what it's for. */
export type McpCommand = { readonly command: string; readonly what: string };

/** One server as a list shows it. */
export type McpRow = {
	/** Tells the rows apart: the name as the CLI has it. */
	readonly key: string;
	readonly name: string;
	readonly state: McpState;
	/** The state in words, such as "Needs a sign-in". */
	readonly status: string;
	/** What it's like, for the state's color. */
	readonly tone: "works" | "trouble" | "quiet";
	/** Why the agent goes without it, or whose it is, or null. */
	readonly note: string | null;
	/** The command that helps, or null for none. */
	readonly help: McpCommand | null;
};

/** Where the app shows a command: on the computer itself or on a phone. */
export type McpClient = "desktop" | "phone";

// Why a server is in trouble, or whose it is when it isn't.
const noteOf = (agent: Agent, server: McpServer): string | null => {
	const cli = cliName(agent);
	if (server.own === "maxhq")
		return server.state === "failed"
			? t(
					"Without MaxHQ's own tools the agent can't start or message other agents, send you files or ask you to do something."
				)
			: t("MaxHQ's own tools");
	if (server.own === "cli") return t("{{cli}} brings it along.", { cli });
	if (server.state === "needs_sign_in")
		return t("The agent goes without its tools until you sign in.");
	if (server.state !== "failed") return null;
	const why = server.why;
	if (why?.kind === "timed_out")
		return t("It didn't answer within {{seconds}} seconds.", { seconds: why.seconds });
	if (why?.kind === "said") return t("{{cli}} says: {{text}}", { cli, text: why.text });
	return t("{{cli}} couldn't start it, or it doesn't answer.", { cli });
};

/**
 * Whether a server's name can go in a command: one that starts with a dash
 * would read as a flag, and one `maxd` cut short names no server.
 */
const nameable = (name: string): boolean => !name.startsWith("-") && !name.endsWith("…");

// The command that helps with a server in trouble. A sign-in opens a page
// in the browser of the device it runs on. When you aren't at that device
// it prints the page's address instead.
const helpOf = (
	view: ViewState,
	agent: Agent,
	server: McpServer,
	client: McpClient
): McpCommand | null => {
	const device = agentDevice(view, agent);
	const { vendor } = agent;
	if (device === null || !mcpInTrouble(server) || server.own != null) return null;
	if ((vendor !== "claude" && vendor !== "codex") || !nameable(server.name)) return null;
	const signsIn = server.state === "needs_sign_in";
	// Codex gives its reason, and its own command says no more.
	if (!signsIn && vendor === "codex") return null;
	const shell = shellOn(view, device);
	const elsewhere = client === "phone" || isRemoteDevice(view, device);
	const words = signsIn
		? [vendor, "mcp", "login", server.name, ...(elsewhere ? ["--no-browser"] : [])]
		: [vendor, "mcp", "get", server.name];
	const command = words.map((word) => quoteFor(shell, word)).join(" ");
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	return {
		command: account ? forLogin(vendor, account.config_dir, command, shell) : command,
		what: signsIn
			? t("Signs in to {{name}}", { name: shownName(server) })
			: t("Says what's wrong"),
	};
};

const rowOf = (view: ViewState, agent: Agent, server: McpServer, client: McpClient): McpRow => ({
	key: server.name,
	name: shownName(server),
	state: server.state,
	status: STATES[server.state],
	tone: mcpInTrouble(server) ? "trouble" : server.state === "connected" ? "works" : "quiet",
	note: noteOf(agent, server),
	help: helpOf(view, agent, server, client),
});

/** The servers, those in trouble first and each group in the CLI's order. */
const inOrder = (servers: readonly McpServer[]): McpServer[] => {
	const troubled = servers.filter(mcpInTrouble);
	return [
		...troubled.filter((server) => server.own === "maxhq"),
		...troubled.filter((server) => server.own !== "maxhq"),
		...servers.filter((server) => !mcpInTrouble(server)),
	];
};

/** Every server of the agent, for the page that lists them. */
export const mcpRows = (view: ViewState, agent: Agent, client: McpClient): McpRow[] =>
	inOrder(agent.mcp?.servers ?? []).map((server) => rowOf(view, agent, server, client));

/** What the agent's menu and details say about its servers. */
export type McpLine = { readonly text: string; readonly trouble: boolean };

/** The one line about the agent's servers, or null when its CLI lists none. */
export const mcpLine = (agent: Pick<Agent, "mcp">): McpLine | null => {
	const servers = agent.mcp?.servers ?? [];
	if (servers.length === 0) return null;
	const troubled = inOrder(servers).filter(mcpInTrouble);
	const [first] = troubled;
	if (!first) {
		const count = servers.filter((server) => server.state === "connected").length;
		return { text: t("{{count, number}} connected", { count }), trouble: false };
	}
	const name = shownName(first);
	return {
		trouble: true,
		text:
			troubled.length > 1
				? t("{{count, number}} aren't connected", { count: troubled.length })
				: first.state === "failed"
					? t("{{name}} failed", { name })
					: t("{{name}} needs a sign-in", { name }),
	};
};

/** The card about the servers in trouble. */
export type McpCard = {
	readonly title: string;
	/** What it means for the agent, and what to do. */
	readonly body: string;
	readonly rows: readonly McpRow[];
};

const titleOf = (servers: readonly McpServer[]): string => {
	const [first] = servers;
	if (first?.own === "maxhq") return t("This agent can't reach MaxHQ");
	if (servers.length > 1)
		return servers.every((server) => server.state === "needs_sign_in")
			? t("{{count, number}} MCP servers need a sign-in", { count: servers.length })
			: t("{{count, number}} MCP servers aren't connected", { count: servers.length });
	const name = first ? shownName(first) : "";
	return first?.state === "failed"
		? t("The MCP server {{name}} failed", { name })
		: t("The MCP server {{name}} needs a sign-in", { name });
};

/**
 * The card about the agent's servers in trouble that you haven't dismissed,
 * or null for none, and for an agent that went on on another device.
 */
export const mcpCard = (view: ViewState, agent: Agent): McpCard | null => {
	if (agent.moved?.to) return null;
	const servers = inOrder(agent.mcp?.servers ?? []).filter(
		(server) => mcpInTrouble(server) && server.dismissed !== true
	);
	if (servers.length === 0) return null;
	return {
		title: titleOf(servers),
		body: servers.some((server) => server.state === "needs_sign_in")
			? t("Sign in with the command, then restart the CLI so the agent gets the tools.")
			: t("Restart the CLI to try again. The conversation goes on where it was."),
		rows: servers.map((server) => rowOf(view, agent, server, "desktop")),
	};
};
