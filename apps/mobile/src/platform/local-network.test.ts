// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { DeviceLink, LinkState, Route } from "@maxhq/shared/bindings";

import { localNetworkOf, localNetworkQuestion } from "./local-network";

const LAN: Route = { type: "ssh", host: "wss://192.168.1.20:7466" };
const TAILNET: Route = { type: "ssh", host: "wss://100.101.102.103:7466" };

const mac = (state: LinkState, ...routes: Route[]): DeviceLink => ({
	id: "mac",
	name: "Home Mac",
	device: "dev-mac",
	route: routes[0] ?? TAILNET,
	routes: routes.map((route) => ({ route, last_good_here: false })),
	state,
	network: null,
	peer: null,
	via: [],
	capabilities: null,
	waiting: [],
});

const timedOut: LinkState = {
	state: "unreachable",
	reason: "the connection timed out",
	last_seen: null,
};

describe("asking whether MaxHQ may use the local network", () => {
	it("asks about a device's local address while it's down and the phone is on Wi-Fi", () => {
		const question = localNetworkQuestion(mac(timedOut, TAILNET, LAN), "wifi");
		expect(question).toMatchObject({ host: "192.168.1.20", port: 7466 });
	});

	it("doesn't ask while connected, on cellular, offline, or for a device with no local address", () => {
		const connected: LinkState = { state: "connected", since: 0 };
		expect(localNetworkQuestion(mac(connected, LAN), "wifi")).toBeNull();
		expect(localNetworkQuestion(mac(timedOut, LAN), "cellular")).toBeNull();
		expect(localNetworkQuestion(mac(timedOut, LAN), "none")).toBeNull();
		expect(localNetworkQuestion(mac(timedOut, LAN), null)).toBeNull();
		expect(localNetworkQuestion(mac(timedOut, TAILNET), "wifi")).toBeNull();
	});

	it("asks again with each failure and try", () => {
		const key = (state: LinkState) => localNetworkQuestion(mac(state, LAN), "wifi")?.key;
		const refused: LinkState = { ...timedOut, reason: "connection refused" };
		const second: LinkState = { state: "connecting", step: "dialing", attempt: 2 };
		const third: LinkState = { state: "connecting", step: "dialing", attempt: 3 };
		const keys = [key(timedOut), key(refused), key(second), key(third)];
		expect(new Set(keys).size).toBe(4);
		expect(key(timedOut)).toBe(key({ ...timedOut }));
	});

	it("reads only the answers it knows", () => {
		expect(localNetworkOf("denied")).toBe("denied");
		expect(localNetworkOf("allowed")).toBe("allowed");
		expect(localNetworkOf("unknown")).toBe("unknown");
		expect(localNetworkOf(undefined)).toBe("unknown");
		expect(localNetworkOf("maybe")).toBe("unknown");
	});
});
