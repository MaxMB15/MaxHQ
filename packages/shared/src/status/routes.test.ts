// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { Route } from "../bindings";
import { setLanguageChoice } from "../i18n";
import { link } from "../test/build";

import {
	addressKind,
	linkRoutes,
	networkAddress,
	networkRouteLabel,
	noAnswerHint,
	saysNoAnswer,
} from "./routes";

const wss = (host: string): Route => ({ type: "ssh", host: `wss://${host}:7466` });
const TAILNET = wss("100.101.102.103");
const LAN = wss("192.168.1.20");

describe("linkRoutes", () => {
	const route = { type: "ssh", host: "ssh://dev@devbox:22" } as const;
	const other = { type: "ssh", host: "ssh://dev@ws-alpha:22" } as const;

	it("falls back to the link's route when it lists none", () => {
		const one = [{ route, last_good_here: false }];
		expect(linkRoutes(link({ id: "a", route }))).toEqual(one);
		expect(linkRoutes(link({ id: "a", route, routes: [] }))).toEqual(one);
	});

	it("keeps the routes it lists, in order", () => {
		const routes = [
			{ route: other, last_good_here: true },
			{ route, last_good_here: false },
		];
		expect(linkRoutes(link({ id: "a", route, routes }))).toEqual(routes);
	});
});

describe("networkAddress", () => {
	it("reads the address out of a network route alone", () => {
		expect(networkAddress("wss://192.168.1.20:7466")).toBe("192.168.1.20");
		expect(networkAddress("wss://[fd00::7]:7466")).toBe("fd00::7");
		expect(networkAddress("wss://devbox.example.ts.net:7466")).toBe("devbox.example.ts.net");
		expect(networkAddress("ssh://dev@devbox:22")).toBeNull();
		expect(networkAddress("max@devbox")).toBeNull();
	});
});

describe("addressKind", () => {
	it("knows Tailscale's ranges and MagicDNS names", () => {
		for (const address of [
			"100.64.0.1",
			"100.101.102.103",
			"100.127.255.255",
			"fd7a:115c:a1e0::1",
			"FD7A:115C:A1E0:AB12:4843:CD96:6258:B240",
			"devbox.tail1234.ts.net",
		])
			expect(addressKind(address), address).toBe("tailnet");
	});

	it("knows the private ranges of a local network", () => {
		for (const address of [
			"10.0.0.1",
			"172.16.0.1",
			"172.31.255.255",
			"192.168.1.20",
			"fd00::7",
			"fc00::1",
			// In fc00::/7, but not in the tailnet's /48.
			"fd7a::1",
		])
			expect(addressKind(address), address).toBe("local");
	});

	it("leaves the rest alone", () => {
		for (const address of [
			"100.63.255.255",
			"100.128.0.1",
			"172.32.0.1",
			"8.8.8.8",
			"fe80::1",
			"2001:db8::1",
			"devbox.local",
			"1.2.3",
			"1:2:3",
		])
			expect(addressKind(address), address).toBe("other");
	});
});

describe("networkRouteLabel", () => {
	it("names a route by where its address is", () => {
		expect(networkRouteLabel("100.101.102.103")).toBe("Tailnet, 100.101.102.103");
		expect(networkRouteLabel("192.168.1.20")).toBe("Local network, 192.168.1.20");
		expect(networkRouteLabel("203.0.113.9")).toBe("Network, 203.0.113.9");
	});
});

describe("noAnswerHint", () => {
	afterEach(() => setLanguageChoice("en"));

	it("names Tailscale for a tailnet address", () => {
		expect(noAnswerHint("Home Mac", [TAILNET])).toBe(
			"No answer at Home Mac's tailnet address. Check that Tailscale is connected on Home Mac and on this phone."
		);
		expect(noAnswerHint("Home Mac", [TAILNET], "cellular")).toBe(
			noAnswerHint("Home Mac", [TAILNET])
		);
	});

	it("asks for the same network for a local address, with no word of Tailscale", () => {
		const hint = noAnswerHint("Home Mac", [LAN], "wifi");
		expect(hint).toBe(
			"No answer at Home Mac's local network address. This phone must be on the same network as Home Mac."
		);
		expect(hint).not.toContain("Tailscale");
	});

	it("says a local address can't answer over cellular", () => {
		expect(noAnswerHint("Home Mac", [LAN], "cellular")).toBe(
			"This phone is on cellular, so it can't reach Home Mac's local network address. Connect it to the same Wi-Fi as Home Mac."
		);
	});

	it("covers both kinds a device lists, and drops the local one over cellular", () => {
		expect(noAnswerHint("Home Mac", [LAN, TAILNET], "wifi")).toBe(
			"No answer at Home Mac's local network or tailnet address. This phone must be on the same network as Home Mac, or Tailscale must be connected on both."
		);
		expect(noAnswerHint("Home Mac", [LAN, TAILNET], "cellular")).toBe(
			noAnswerHint("Home Mac", [TAILNET])
		);
	});

	it("has nothing to say about SSH routes, and something plain for any other address", () => {
		expect(noAnswerHint("devbox", [{ type: "ssh", host: "dev@devbox" }])).toBeNull();
		expect(noAnswerHint("devbox", [wss("203.0.113.9")])).toBe(
			"No answer at devbox's address. Check that devbox is on and connected to a network."
		);
	});

	it("gives the hints in other languages", () => {
		setLanguageChoice("nl");
		expect(noAnswerHint("Home Mac", [TAILNET])).toBe(
			"Geen antwoord op het tailnet-adres van Home Mac. Controleer of Tailscale verbonden is op Home Mac en op deze telefoon."
		);
		setLanguageChoice("de");
		expect(noAnswerHint("Home Mac", [LAN])).toBe(
			"Keine Antwort unter der lokalen Netzwerkadresse von Home Mac. Dieses Telefon muss im selben Netzwerk sein wie Home Mac."
		);
	});
});

describe("saysNoAnswer", () => {
	it("tells a silent address from one that answered", () => {
		expect(saysNoAnswer("the connection timed out")).toBe(true);
		expect(saysNoAnswer("no route to the host")).toBe(true);
		expect(saysNoAnswer("can't reach the host")).toBe(true);
		expect(saysNoAnswer("connection refused")).toBe(false);
		expect(saysNoAnswer("the device showed a different certificate")).toBe(false);
	});
});
