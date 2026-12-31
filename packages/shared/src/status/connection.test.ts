// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { AgentLink, LinkState, NetworkState, Route } from "../bindings";
import { agent, device, link, MIN, network, NOW } from "../test/build";

import type { Check } from "./card";
import {
	agentConnection,
	agentConnectionLook,
	CONNECTION_LABEL,
	deviceConnection,
	deviceLook,
	linkChecks,
	worstLook,
	type ConnectionLook,
} from "./connection";

const states: [LinkState, ConnectionLook, string][] = [
	[{ state: "connected", since: NOW - MIN }, "live", "Connected to devbox"],
	[{ state: "connecting", step: "dialing", attempt: 1 }, "connecting", "Connecting to devbox"],
	[{ state: "connecting", step: "dialing", attempt: 2 }, "connecting", "Reconnecting to devbox"],
	[
		{ state: "connecting", step: "installing_maxd", attempt: 1 },
		"connecting",
		"Installing maxd on devbox",
	],
	[
		{ state: "connecting", step: "handshake", attempt: 1 },
		"connecting",
		"Connecting to maxd on devbox",
	],
	[
		{ state: "connecting", step: "waiting_for_reboot", attempt: 3 },
		"connecting",
		"Waiting for devbox to restart",
	],
	[
		{ state: "connecting", step: "waiting_for_approval", attempt: 1 },
		"connecting",
		"Waiting for approval on devbox",
	],
	[
		{ state: "unreachable", reason: "auth failed", last_seen: null },
		"unreachable",
		"Can't reach devbox",
	],
	[{ state: "unknown" }, "unknown", "Not checked yet"],
];

const nl = (state: LinkState) =>
	link({ id: "devbox", state, network: "tailnet", peer: null, device: "dev-nl" });

describe("device connection", () => {
	it.each(states)("maps %j to its look and hover", (state, look, title) => {
		const conn = deviceConnection({ link: nl(state), network: network() }, NOW);
		expect(conn.look).toBe(look);
		expect(conn.card.title).toBe(title);
		expect(CONNECTION_LABEL[look]).toBeTruthy();
	});

	it("always gives a reason when a device can't be reached", () => {
		const conn = deviceConnection(
			{
				link: nl({
					state: "unreachable",
					reason: "Tailscale is off",
					last_seen: NOW - 131 * MIN,
				}),
			},
			NOW
		);
		expect(conn.card.body).toBe("Tailscale is off. Last reachable at 12:37, 2 h 11 min ago.");
	});

	it("shows the check bar while an attempt runs", () => {
		const conn = deviceConnection(
			{
				link: nl({ state: "connecting", step: "installing_maxd", attempt: 1 }),
				network: network(),
				computerOnline: true,
			},
			NOW
		);
		expect(conn.card.checks?.map((c) => [c.short, c.state])).toEqual([
			["Net", "passed"],
			["Tailnet", "passed"],
			["Peer", "passed"],
			["SSH", "passed"],
			["maxd", "running"],
			["Agent", "unknown"],
		]);
	});

	it("shares a jump host's problem", () => {
		const bastion = link({
			id: "bastion",
			state: { state: "unreachable", reason: "offline", last_seen: null },
		});
		const behind = link({ id: "inner", state: { state: "unknown" }, via: ["max@bastion"] });
		const conn = deviceConnection({ link: behind, jumpHosts: [bastion] }, NOW);
		expect(conn.look).toBe("unreachable");
		expect(conn.card.body).toContain("bastion");
	});

	it("names the route a phone reaches a device's network access by", () => {
		const phone = link({
			id: "devbox",
			route: { type: "ssh", host: "wss://192.168.1.20:7466" },
		});
		const ssh = link({ id: "devbox", route: { type: "ssh", host: "max@devbox" } });
		const route = (l: typeof phone) =>
			deviceConnection({ link: l }, NOW).card.facts?.find((f) => f.label === "Route")?.value;
		expect(route(phone)).toBe("Local network, 192.168.1.20");
		expect(route(ssh)).toBe("SSH as max@devbox");
	});

	it("says how the keys were agreed when the client can tell", () => {
		const exchange = (post_quantum?: boolean | null) =>
			deviceConnection({ link: link({ id: "devbox", post_quantum }) }, NOW).card.facts?.find(
				(f) => f.label === "Encryption"
			)?.value;
		expect(exchange(true)).toBe("Post-quantum");
		expect(exchange(false)).toBe("Standard");
		expect(exchange(null)).toBeUndefined();
		expect(exchange()).toBeUndefined();
	});

	it("says which try it is at any count", () => {
		const body = (attempt: number) =>
			deviceConnection(
				{
					link: link({
						id: "devbox",
						state: { state: "connecting", step: "dialing", attempt },
					}),
				},
				NOW
			).card.body;
		expect([1, 2, 3, 7].map(body)).toEqual(["First try.", "2nd try.", "3rd try.", "7th try."]);
	});
});

describe("agent connection", () => {
	const ctx = {
		link: nl({ state: "connected", since: NOW - MIN }),
		device: device({ id: "dev-nl" }),
	};

	const agentLinks: [AgentLink, ConnectionLook, string][] = [
		[{ state: "live" }, "live", "Live"],
		[
			{ state: "down", reason: "interrupted by a restart", since: NOW - 7 * MIN },
			"agent_down",
			"Agent not running",
		],
		[{ state: "unknown" }, "unknown", "Agent state unknown"],
	];

	it.each(agentLinks)("on a connected device maps %j to its look", (agentLink, look, title) => {
		const conn = agentConnection(agent({ id: "a", link: agentLink }), ctx, NOW);
		expect(conn.look).toBe(look);
		expect(conn.card.title).toBe(title);
	});

	it("says why an agent doesn't run", () => {
		const conn = agentConnection(
			agent({ id: "a", link: { state: "down", reason: "exited", since: NOW - 7 * MIN } }),
			ctx,
			NOW
		);
		expect(conn.card.body).toBe("devbox answers, but the agent doesn't run. Exited at 14:41.");
	});

	it("takes the device's look when the device isn't connected", () => {
		const down = {
			link: nl({ state: "unreachable", reason: "Tailscale is off", last_seen: null }),
		};
		expect(agentConnection(agent({ id: "a" }), down, NOW).look).toBe("unreachable");
		expect(agentConnection(agent({ id: "a" }), undefined, NOW).look).toBe("unknown");
	});

	it("shows an agent whose idle CLI stopped as asleep, and says the next message wakes it", () => {
		const conn = agentConnection(agent({ id: "a", asleep: true, pid: null }), ctx, NOW);
		expect(conn.look).toBe("asleep");
		expect(conn.card).toMatchObject({
			title: "Asleep",
			body: "devbox stopped this agent's CLI after it sat idle. Your next message starts it again, with nothing lost.",
		});
		expect(conn.card.facts.map((f) => f.label)).not.toContain("Process");
		expect(agentConnection(agent({ id: "a", asleep: false }), ctx, NOW).look).toBe("live");
	});

	it("lets the device's state win over asleep", () => {
		const sleeper = agent({ id: "a", asleep: true });
		const down = {
			link: nl({ state: "unreachable", reason: "Tailscale is off", last_seen: null }),
		};
		expect(agentConnection(sleeper, down, NOW).look).toBe("unreachable");
		const reconnecting = { link: nl({ state: "connecting", step: "dialing", attempt: 2 }) };
		expect(agentConnection(sleeper, reconnecting, NOW).look).toBe("connecting");
		const gone = {
			...sleeper,
			link: { state: "down", reason: "exited", since: null },
		} as const;
		expect(agentConnection(gone, ctx, NOW).look).toBe("agent_down");
	});

	it("covers every look", () => {
		const looks = new Set([
			...states.map(([, l]) => l),
			...agentLinks.map(([, l]) => l),
			agentConnection(agent({ id: "a", asleep: true }), ctx, NOW).look,
		]);
		expect([...looks].sort()).toEqual(Object.keys(CONNECTION_LABEL).sort());
	});
});

describe("the dot alone", () => {
	// Lists that redraw often take the dot without its hover, so the two must
	// never disagree.
	const bastion = (state: LinkState) => link({ id: "bastion", state });
	const contexts = [
		...states.map(([state]) => ({ link: nl(state) })),
		{
			link: link({ id: "inner", state: { state: "unknown" } }),
			jumpHosts: [bastion({ state: "unreachable", reason: "offline", last_seen: null })],
		},
		{
			link: link({ id: "inner", state: { state: "unknown" } }),
			jumpHosts: [bastion({ state: "connecting", step: "dialing", attempt: 1 })],
		},
		...(["asking", "different"] as const).map((claim) => ({
			link: {
				...nl({ state: "connected", since: NOW - MIN }),
				claim: { device: "dev-nl", known_by: null, state: claim, since: NOW - MIN },
			},
		})),
	];
	const agents = [
		agent({ id: "a" }),
		agent({ id: "a", asleep: true }),
		agent({ id: "a", link: { state: "down", reason: "exited", since: null } }),
		agent({ id: "a", link: { state: "unknown" } }),
	];

	it("matches the device's dot with its hover", () => {
		for (const ctx of contexts) expect(deviceLook(ctx)).toBe(deviceConnection(ctx, NOW).look);
	});

	it("matches the agent's dot with its hover", () => {
		for (const a of agents) {
			expect(agentConnectionLook(a, undefined)).toBe(agentConnection(a, undefined, NOW).look);
			for (const ctx of contexts)
				expect(agentConnectionLook(a, ctx)).toBe(agentConnection(a, ctx, NOW).look);
		}
	});
});

describe("worstLook", () => {
	it("ranks not reachable worst, then live, and asleep best", () => {
		expect(worstLook(["live", "unknown", "agent_down", "connecting"])).toBe("agent_down");
		expect(worstLook(["live", "unreachable", "agent_down"])).toBe("unreachable");
		expect(worstLook(["live", "live"])).toBe("live");
		expect(worstLook(["live", "asleep"])).toBe("live");
		expect(worstLook(["asleep", "asleep"])).toBe("asleep");
		expect(worstLook(["asleep", "unknown"])).toBe("unknown");
		expect(worstLook([])).toBeUndefined();
	});
});

describe("linkChecks", () => {
	const netStates: [NetworkState, string][] = [
		["off", "Tailscale is off on this Mac"],
		["needs_login", "Tailscale wants you to log in again"],
		["needs_approval", "An admin has to approve this Mac on the tailnet"],
		["not_running", "Tailscale isn't running on this Mac"],
	];

	it.each(netStates)("stops at the tailnet when it's %s", (state, detail) => {
		const checks = linkChecks(
			{
				link: nl({ state: "unreachable", reason: "Tailscale is off", last_seen: null }),
				network: network({ state }),
			},
			NOW
		);
		expect(checks.find((c) => c.id === "tailnet")).toMatchObject({ state: "failed", detail });
		expect(checks.filter((c) => c.state === "not_run").map((c) => c.id)).toEqual([
			"peer",
			"ssh",
			"maxd",
		]);
	});

	it("stops at the peer when Tailscale says it's offline", () => {
		const checks = linkChecks(
			{
				link: {
					...nl({
						state: "unreachable",
						reason: "peer offline",
						last_seen: NOW - 46 * MIN,
					}),
					peer: {
						host_name: "devbox",
						dns_name: "devbox.tail1234.ts.net",
						online: false,
						last_seen: NOW - 46 * MIN,
						path: { type: "idle" },
						key_expiry: null,
					},
				},
				network: network(),
				agents: [agent({ id: "a" }), agent({ id: "b" })],
				computerOnline: true,
			},
			NOW
		);
		expect(checks.map((c) => c.state)).toEqual([
			"passed",
			"passed",
			"failed",
			"not_run",
			"not_run",
			"unknown",
		]);
		expect(checks[2]?.detail).toContain("Offline since 14:02");
		expect(checks[5]?.detail).toBe("Unknown. 2 agents last seen here");
	});

	it("reaches a WSL distro on this PC through wsl.exe, with no network between", () => {
		const wsl = (via: string | null) =>
			linkChecks(
				{
					link: {
						...nl({ state: "connected", since: NOW - MIN }),
						network: null,
						route: { type: "wsl", distro: "Ubuntu", via },
					},
					device: device({ id: "dev-nl" }),
				},
				NOW
			);
		const here = wsl(null);
		expect(here.map((c) => [c.id, c.short])).toEqual([
			["ssh", "WSL"],
			["maxd", "maxd"],
			["agents", "Agent"],
		]);
		expect(here[0]?.detail).toBe("Connected as devbox");
		const there = wsl("dev@pc");
		expect(there.map((c) => [c.id, c.short])).toEqual([
			["ssh", "SSH"],
			["maxd", "maxd"],
			["agents", "Agent"],
		]);
		expect(there.find((c) => c.id === "ssh")?.detail).toBe("Connected as dev@pc");
	});

	it("passes every check on a connected device and counts its agents", () => {
		const checks = linkChecks(
			{
				link: nl({ state: "connected", since: NOW - MIN }),
				device: device({ id: "dev-nl" }),
				agents: [
					agent({ id: "a" }),
					agent({ id: "b", link: { state: "down", reason: "exited", since: null } }),
				],
			},
			NOW
		);
		expect(checks.every((c) => c.state === "passed" || c.state === "unknown")).toBe(true);
		expect(checks.find((c) => c.id === "maxd")?.detail).toBe("Answered, maxd 0.1.0");
		expect(checks.find((c) => c.id === "agents")?.detail).toBe("1 running, 1 not running");
	});

	it("counts asleep agents apart from running ones", () => {
		const checks = linkChecks(
			{
				link: nl({ state: "connected", since: NOW - MIN }),
				device: device({ id: "dev-nl" }),
				agents: [
					agent({ id: "a" }),
					agent({ id: "b", asleep: true }),
					agent({ id: "c", link: { state: "down", reason: "exited", since: null } }),
				],
			},
			NOW
		);
		expect(checks.find((c) => c.id === "agents")?.detail).toBe(
			"1 running, 1 asleep, 1 not running"
		);
	});

	it("checks only maxd and the agents on this Mac", () => {
		const checks = linkChecks(
			{
				link: link({ id: "mac", route: { type: "local" } }),
				device: device({ id: "dev-mac" }),
			},
			NOW
		);
		expect(checks.map((c) => c.id)).toEqual(["maxd", "agents"]);
	});

	it("says which SSH try it is at any count", () => {
		const detail = (attempt: number) =>
			linkChecks(
				{
					link: link({
						id: "devbox",
						state: { state: "connecting", step: "dialing", attempt },
					}),
				},
				NOW
			).find((c) => c.id === "ssh")?.detail;
		expect([1, 2, 3, 7].map(detail)).toEqual([
			"Connecting as max@devbox. First try",
			"Connecting as max@devbox. 2nd try",
			"Connecting as max@devbox. 3rd try",
			"Connecting as max@devbox. 7th try",
		]);
	});

	it("shows only checks something runs on a computer's SSH route", () => {
		const dialing: LinkState = { state: "connecting", step: "dialing", attempt: 2 };
		const ssh = link({ id: "devbox", state: dialing });
		const rows = (computerOnline?: boolean) =>
			linkChecks({ link: ssh, computerOnline }, NOW).map((c) => [c.title, c.state, c.detail]);
		// Nothing reads the computer's network, so it isn't a row, and nothing pings.
		expect(rows()).toEqual([
			["SSH", "running", "Connecting as max@devbox. 2nd try"],
			["maxd", "not_run", "Not run"],
			["Agents", "unknown", "Unknown"],
		]);
		expect(rows(true)[0]).toEqual(["This Mac's network", "passed", "Online"]);
		expect(rows(true).map(([, , detail]) => detail)).not.toContain("Not checked yet");
	});

	it("stops at this computer's network while it's offline", () => {
		const down = link({
			id: "devbox",
			state: { state: "unreachable", reason: "can't reach the host", last_seen: null },
		});
		const checks = linkChecks({ link: down, computerOnline: false }, NOW);
		expect(checks.map((c) => [c.title, c.state, c.detail]).slice(0, 2)).toEqual([
			["This Mac's network", "failed", "Offline. Connect this Mac to a network"],
			["SSH", "not_run", "Not run"],
		]);
		// Connected, the system is a moment behind, so the row passes on the link's word.
		const up = link({ id: "devbox", state: { state: "connected", since: NOW - MIN } });
		expect(linkChecks({ link: up, computerOnline: false }, NOW)[0]).toMatchObject({
			state: "passed",
			detail: "Online",
		});
	});

	it("says why the last SSH try failed while the next one runs", () => {
		const retry = link({
			id: "devbox",
			state: {
				state: "connecting",
				step: "dialing",
				attempt: 3,
				last_failure: "auth failed",
			},
		});
		const ssh = linkChecks({ link: retry }, NOW).find((c) => c.id === "ssh");
		expect(ssh).toMatchObject({
			state: "running",
			detail: "Connecting as max@devbox. 3rd try",
			hint: "Last try: auth failed.",
		});
		const first = link({
			id: "devbox",
			state: { state: "connecting", step: "dialing", attempt: 1 },
		});
		expect(linkChecks({ link: first }, NOW).find((c) => c.id === "ssh")?.hint).toBeUndefined();
	});
});

describe("linkChecks on a phone", () => {
	const TAILNET = { type: "ssh", host: "wss://100.101.102.103:7466" } as const;
	const LAN = { type: "ssh", host: "wss://192.168.1.20:7466" } as const;
	const mac = (state: LinkState, ...routes: Route[]) =>
		link({
			id: "mac",
			name: "Home Mac",
			route: routes[0] ?? TAILNET,
			routes: routes.map((route) => ({ route, last_good_here: false })),
			state,
		});
	const rows = (checks: Check[]) => checks.map((c) => [c.title, c.state, c.detail]);
	const timedOut: LinkState = {
		state: "unreachable",
		reason: "the connection timed out",
		last_seen: NOW - 5 * MIN,
	};

	it("runs every row it shows on a route to network access, with no SSH or ping", () => {
		const dialing: LinkState = { state: "connecting", step: "dialing", attempt: 7 };
		const checks = linkChecks({ link: mac(dialing, TAILNET), phoneNetwork: "cellular" }, NOW);
		expect(rows(checks)).toEqual([
			["This phone's network", "passed", "Online, on cellular"],
			["Network access", "running", "Connecting to 100.101.102.103:7466. 7th try"],
			["maxd", "not_run", "Not run"],
			["Agents", "unknown", "Unknown"],
		]);
		expect(checks.map((c) => c.short)).toEqual(["Net", "Access", "maxd", "Agent"]);
	});

	it("names Tailscale when nothing answers at a tailnet address", () => {
		const checks = linkChecks({ link: mac(timedOut, TAILNET), phoneNetwork: "wifi" }, NOW);
		expect(checks.find((c) => c.id === "ssh")).toMatchObject({
			title: "Network access",
			state: "failed",
			detail: "The connection timed out. No answer at Home Mac's tailnet address. Check that Tailscale is connected on Home Mac and on this phone. Last worked at 14:43.",
		});
	});

	it("asks for the same network when nothing answers at a local address", () => {
		const checks = linkChecks({ link: mac(timedOut, LAN), phoneNetwork: "wifi" }, NOW);
		const detail = checks.find((c) => c.id === "ssh")?.detail;
		expect(detail).toBe(
			"The connection timed out. No answer at Home Mac's local network address. This phone must be on the same network as Home Mac. Last worked at 14:43."
		);
		expect(detail).not.toContain("Tailscale");
	});

	it("gives no hint when the address answered", () => {
		const refused: LinkState = {
			state: "unreachable",
			reason: "the device showed a different certificate",
			last_seen: null,
		};
		const checks = linkChecks({ link: mac(refused, TAILNET), phoneNetwork: "wifi" }, NOW);
		expect(checks.find((c) => c.id === "ssh")?.detail).toBe(
			"The device showed a different certificate"
		);
	});

	it("stops at the phone's own network while it's offline", () => {
		const checks = linkChecks({ link: mac(timedOut, TAILNET), phoneNetwork: "none" }, NOW);
		expect(rows(checks).slice(0, 3)).toEqual([
			[
				"This phone's network",
				"failed",
				"Offline. Connect this phone to Wi-Fi or cellular data",
			],
			["Network access", "not_run", "Not run"],
			["maxd", "not_run", "Not run"],
		]);
	});

	it("starts an SSH route at the phone's network, with no ping", () => {
		const ssh = link({ id: "devbox", route: { type: "ssh", host: "ssh://dev@devbox:22" } });
		const checks = linkChecks({ link: ssh, phoneNetwork: "wifi" }, NOW);
		expect(checks.map((c) => [c.id, c.title])).toEqual([
			["net", "This phone's network"],
			["ssh", "SSH"],
			["maxd", "maxd"],
			["agents", "Agents"],
		]);
	});

	it("keeps saying what to check while the next try runs", () => {
		const retry: LinkState = {
			state: "connecting",
			step: "dialing",
			attempt: 3,
			last_failure: "the connection timed out",
		};
		const checks = linkChecks({ link: mac(retry, TAILNET), phoneNetwork: "wifi" }, NOW);
		expect(checks.find((c) => c.id === "ssh")).toMatchObject({
			state: "running",
			detail: "Connecting to 100.101.102.103:7466. 3rd try",
			hint: "Last try: the connection timed out. No answer at Home Mac's tailnet address. Check that Tailscale is connected on Home Mac and on this phone.",
		});
	});

	it("points at Network access when the address answers but refuses", () => {
		const refused: LinkState = {
			state: "unreachable",
			reason: "connection refused",
			last_seen: null,
		};
		const checks = linkChecks({ link: mac(refused, LAN), phoneNetwork: "wifi" }, NOW);
		expect(checks.find((c) => c.id === "ssh")?.detail).toBe(
			"Connection refused. Home Mac answered, but nothing listens for phones there. Check that Network access is on in Home Mac's settings, and that maxd runs on it."
		);
		const retry: LinkState = {
			state: "connecting",
			step: "dialing",
			attempt: 2,
			last_failure: "connection refused",
		};
		const again = linkChecks({ link: mac(retry, LAN), phoneNetwork: "wifi" }, NOW);
		expect(again.find((c) => c.id === "ssh")?.hint).toBe(
			"Last try: connection refused. Home Mac answered, but nothing listens for phones there. Check that Network access is on in Home Mac's settings, and that maxd runs on it."
		);
	});

	it("says how to let MaxHQ on the local network when iOS keeps it off", () => {
		const checks = linkChecks(
			{ link: mac(timedOut, LAN), phoneNetwork: "wifi", localNetwork: "denied" },
			NOW
		);
		expect(checks.find((c) => c.id === "ssh")?.detail).toBe(
			"The connection timed out. MaxHQ isn't allowed on this phone's local network, so it can't reach Home Mac's local network address. Turn on Local Network for MaxHQ in Settings. Last worked at 14:43."
		);
		// Allowed, the same network is what to check.
		const allowed = linkChecks(
			{ link: mac(timedOut, LAN), phoneNetwork: "wifi", localNetwork: "allowed" },
			NOW
		);
		expect(allowed.find((c) => c.id === "ssh")?.detail).toContain(
			"This phone must be on the same network as Home Mac."
		);
	});

	it("words a connected route to network access", () => {
		const checks = linkChecks(
			{ link: mac({ state: "connected", since: NOW - MIN }, LAN), phoneNetwork: "wifi" },
			NOW
		);
		expect(checks.find((c) => c.id === "ssh")?.detail).toBe("Connected to 192.168.1.20:7466");
	});
});
