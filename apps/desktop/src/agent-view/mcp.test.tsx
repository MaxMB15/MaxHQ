// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider, useView } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import type { Agent, McpServer } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";

import { AgentMenu } from "./header-menu";
import { McpCard, McpDialog } from "./mcp";

const ID = "agent-open-file";

// The sample agent as the view has it, so what a press changes shows.
const WithAgent = ({ children }: { children: (agent: Agent) => React.ReactNode }) => {
	const agent = useView((s) => s.view.tables.agent.get(ID));
	return agent ? children(agent) : null;
};

/** Draws `children` for the sample agent, whose servers are `mcp` when given. */
const show = (
	children: (agent: Agent) => React.ReactNode,
	{ mcp, over = {} }: { mcp?: McpServer[]; over?: Partial<Agent> } = {}
): DataSource => {
	const sample = mockSource({ now: () => NOW, tick: false });
	const { snapshot } = sample;
	const changed: DataSource["snapshot"] = async () => {
		const state = await snapshot();
		return {
			...state,
			entities: state.entities.map((e) =>
				e.entity === "agent" && e.id === ID
					? { ...e, ...(mcp ? { mcp: { servers: mcp } } : {}), ...over }
					: e
			),
		};
	};
	const source = Object.assign(sample, { snapshot: changed });
	render(
		<ServicesProvider source={source}>
			<FixedNow value={NOW}>
				<WithAgent>{children}</WithAgent>
			</FixedNow>
		</ServicesProvider>
	);
	return source;
};

const card = (name: string | RegExp) => screen.findByRole("region", { name });

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("McpCard", () => {
	it("names each server in trouble with the command that helps, and dismisses them all", async () => {
		const source = show((agent) => <McpCard agent={agent} />);
		const found = await card("2 MCP servers aren't connected");
		expect(found).toHaveTextContent("docs (plugin) The agent goes without its tools");
		expect(found).toHaveTextContent("claude mcp login plugin:docs:docs");
		expect(found).toHaveTextContent("release-db Claude Code couldn't start it");
		expect(found).toHaveTextContent("claude mcp get release-db");
		expect(found).not.toHaveTextContent("tickets");
		// Each command runs the way one in a reply does.
		expect(within(found).getAllByRole("button", { name: "Run this code" })).toHaveLength(2);

		const dismiss = vi.spyOn(source, "dismissMcp");
		fireEvent.click(within(found).getByRole("button", { name: "Dismiss" }));
		await waitFor(() => expect(found).not.toBeInTheDocument());
		expect(dismiss).toHaveBeenCalledWith(ID);
	});

	it("restarts the CLI, which gives them another try", async () => {
		const source = show((agent) => <McpCard agent={agent} />, {
			over: { activity: { state: "idle" }, session: "s-open" },
		});
		const restart = vi.spyOn(source, "restartCli");
		const found = await card(/aren't connected/);
		fireEvent.click(within(found).getByRole("button", { name: "Restart CLI now" }));
		await waitFor(() => expect(restart).toHaveBeenCalledWith(ID));
	});

	it("says why a press didn't work, and stays", async () => {
		const source = show((agent) => <McpCard agent={agent} />);
		vi.spyOn(source, "dismissMcp").mockResolvedValue({
			status: "error",
			error: { kind: "not_connected", device: "Mac" },
		});
		const found = await card(/aren't connected/);
		fireEvent.click(within(found).getByRole("button", { name: "Dismiss" }));
		expect(await within(found).findByRole("alert")).toHaveTextContent(
			"The device isn't connected, so nothing changed"
		);
	});

	it("says it plainly when the agent has no MaxHQ tools", async () => {
		show((agent) => <McpCard agent={agent} />, {
			mcp: [{ name: "maxhq", state: "failed", own: "maxhq" }],
		});
		const found = await card("This agent can't reach MaxHQ");
		expect(found).toHaveTextContent("can't start or message other agents");
		expect(within(found).queryByRole("button", { name: "Run this code" })).toBeNull();
	});

	it("stays away while every server works, and with an older maxd", async () => {
		show(
			(agent) => (
				<>
					<McpCard agent={agent} />
					<p>drawn</p>
				</>
			),
			{ mcp: [{ name: "tickets", state: "connected" }] }
		);
		await screen.findByText("drawn");
		expect(screen.queryByRole("region")).toBeNull();
		cleanup();
		show((agent) => (
			<>
				<McpCard agent={{ ...agent, mcp: undefined }} />
				<p>drawn</p>
			</>
		));
		await screen.findByText("drawn");
		expect(screen.queryByRole("region")).toBeNull();
	});
});

describe("the agent's menu", () => {
	/** Opens the menu, and gives its line about the servers and what a click on that calls. */
	const open = async (options?: { mcp: McpServer[] }) => {
		const onServers = vi.fn();
		const noop = () => {};
		show(
			(agent) => (
				<AgentMenu
					agent={agent}
					onChanges={noop}
					onEnd={noop}
					onServers={onServers}
					commands={null}
					commandsFolded={false}
					onFail={noop}
				/>
			),
			options
		);
		fireEvent.click(await screen.findByRole("button", { name: "More" }));
		const menu = await screen.findByRole("menu");
		return {
			line: within(menu).queryByRole("menuitem", { name: /^MCP servers/ }),
			onServers,
		};
	};

	it("has one line about the servers, which opens the list", async () => {
		const { line, onServers } = await open();
		expect(line).toHaveTextContent("2 aren't connected");
		fireEvent.click(line!);
		expect(onServers).toHaveBeenCalled();
	});

	it("has none for a CLI that lists no servers", async () => {
		expect((await open({ mcp: [] })).line).toBeNull();
	});
});

describe("McpDialog", () => {
	it("lists every server with its state, those in trouble first", async () => {
		show((agent) => <McpDialog agent={agent} open onOpenChange={() => {}} />);
		const dialog = await screen.findByRole("dialog", { name: "MCP servers" });
		const rows = within(dialog).getAllByRole("listitem");
		expect(rows.map((row) => row.textContent?.slice(0, 28))).toEqual([
			"docs (plugin)Needs a sign-in",
			"release-dbFailedClaude Code ",
			"maxhqConnectedMaxHQ's own to",
			"ticketsConnected",
			"calendarOff",
		]);
		expect(within(dialog).getByRole("button", { name: /^Restart CLI/ })).toBeInTheDocument();
	});
});
