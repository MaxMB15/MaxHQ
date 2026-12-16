// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's routes: the order a link tries them in, and the addresses a
// phone's network routes dial. Network access listens only on private
// addresses, a local network's or a tailnet's, so the kind of address says
// what the phone needs to reach it, and what to check when nothing answers
// there. Tailscale comes up only for a tailnet's address, since every
// route also works without it. An address that answers but refuses points
// at the device's Network access switch, and a phone iOS keeps off its
// local network hears how to let MaxHQ on.

import { t } from "../i18n";

import type { DeviceLink, Route, RouteChoice } from "../bindings";

import type { LocalNetworkAccess, PhoneNetwork } from "./phone-network";

/**
 * A link's routes in the order they're tried. A link that lists none, or
 * an empty list, has just the one it's on.
 */
export const linkRoutes = (link: DeviceLink): readonly RouteChoice[] =>
	link.routes?.length ? link.routes : [{ route: link.route, last_good_here: false }];

/**
 * The address a phone's network route reaches, such as "192.168.1.20" for
 * "wss://192.168.1.20:7466", or null for any other route.
 */
export const networkAddress = (host: string): string | null => {
	const match = /^wss:\/\/(?:\[([^\]]+)\]|([^:/]+))/.exec(host);
	return match ? (match[1] ?? match[2] ?? null) : null;
};

/** Where a network route's address is. */
export type AddressKind = "tailnet" | "local" | "other";

/** An IPv4 address's four octets, or null for anything else. */
const ipv4 = (text: string): number[] | null => {
	const parts = text.split(".");
	if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return null;
	const octets = parts.map(Number);
	return octets.every((octet) => octet <= 255) ? octets : null;
};

/** An IPv6 address's eight groups, or null for anything else. */
const ipv6 = (text: string): number[] | null => {
	const halves = text.split("%")[0]!.split("::");
	if (halves.length > 2) return null;
	const groups = (half: string) => (half === "" ? [] : half.split(":"));
	const head = groups(halves[0]!);
	const tail = groups(halves[1] ?? "");
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
	const all = [...head, ...Array<string>(missing).fill("0"), ...tail];
	return all.every((group) => /^[0-9a-f]{1,4}$/i.test(group))
		? all.map((group) => parseInt(group, 16))
		: null;
};

/**
 * Whether an address is a tailnet's, a local network's or neither. A
 * tailnet address is in Tailscale's ranges, 100.64.0.0/10 or
 * fd7a:115c:a1e0::/48, as the client crate's `is_tailnet_address` has it,
 * or a MagicDNS name. A local one is in a private range: 10/8, 172.16/12,
 * 192.168/16 or fc00::/7.
 */
export const addressKind = (address: string): AddressKind => {
	const host = address.toLowerCase().replace(/\.$/, "");
	const v4 = ipv4(host);
	if (v4) {
		const [a, b] = [v4[0]!, v4[1]!];
		if (a === 100 && (b & 0xc0) === 64) return "tailnet";
		return a === 10 || (a === 172 && (b & 0xf0) === 16) || (a === 192 && b === 168)
			? "local"
			: "other";
	}
	const v6 = ipv6(host);
	if (v6) {
		if (v6[0] === 0xfd7a && v6[1] === 0x115c && v6[2] === 0xa1e0) return "tailnet";
		return (v6[0]! & 0xfe00) === 0xfc00 ? "local" : "other";
	}
	return host.endsWith(".ts.net") ? "tailnet" : "other";
};

/** A network route in words, such as "Tailnet, 100.101.102.103". */
export const networkRouteLabel = (address: string): string => {
	switch (addressKind(address)) {
		case "tailnet":
			return t("Tailnet, {{address}}", { address: address });
		case "local":
			return t("Local network, {{address}}", { address: address });
		case "other":
			return t("Network, {{address}}", { address: address });
	}
};

/** The port a phone's network route dials, such as 7466, or null for any other route. */
const networkPort = (host: string): number | null => {
	const match = /^wss:\/\/(?:\[[^\]]+\]|[^:/]+):(\d{1,5})(?:\/|$)/.exec(host);
	const port = match ? Number(match[1]) : NaN;
	return port > 0 && port < 65536 ? port : null;
};

/**
 * The first local network address and port a link's routes dial, such as
 * 192.168.1.20 and 7466, for asking whether the phone may reach it, or
 * null when it dials none.
 */
export const localNetworkTarget = (link: DeviceLink): { host: string; port: number } | null => {
	for (const { route } of linkRoutes(link)) {
		if (route.type !== "ssh") continue;
		const host = networkAddress(route.host);
		const port = networkPort(route.host);
		if (host !== null && port !== null && addressKind(host) === "local") return { host, port };
	}
	return null;
};

/**
 * What the client says when nothing answers at a route's address: network
 * access's `timed_out` in the client crate's `transport/ws.rs`, and what
 * every transport says in `transport/reach.rs` when the network finds no
 * way there.
 */
const NO_ANSWER: ReadonlySet<string> = new Set([
	"the connection timed out",
	"no route to the host",
	"can't reach the host",
]);

/** Whether a link's reason says nothing answered at the address it dialed. */
export const saysNoAnswer = (reason: string): boolean => NO_ANSWER.has(reason);

/**
 * Whether a link's reason says the device answered at the address but
 * nothing listened on the port: network access's `refused` in the client
 * crate's `transport/ws.rs`.
 */
export const saysRefused = (reason: string): boolean => reason === "connection refused";

/** The kinds of address a device's network routes dial. */
const kindsOf = (routes: readonly Route[]): Set<AddressKind> =>
	new Set(
		routes.flatMap((route) => {
			const address = route.type === "ssh" ? networkAddress(route.host) : null;
			return address === null ? [] : [addressKind(address)];
		})
	);

/**
 * What to check when nothing answers at a device's network routes, by the
 * kinds of address they dial, or null when it has none. A phone on
 * cellular can't reach a local network's address, so that kind counts
 * only off cellular, and a device reached on nothing else gets told to
 * join its network. Off cellular, a phone iOS keeps off the local network
 * gets told how to let MaxHQ on, since being on the same network won't
 * help then.
 */
export const noAnswerHint = (
	name: string,
	routes: readonly Route[],
	phone?: PhoneNetwork | null,
	localNetwork?: LocalNetworkAccess
): string | null => {
	const kinds = kindsOf(routes);
	if (kinds.size === 0) return null;
	const tailnet = kinds.has("tailnet");
	const local = kinds.has("local") && phone !== "cellular";
	if (kinds.has("local") && !tailnet && phone === "cellular")
		return t(
			"This phone is on cellular, so it can't reach {{name}}'s local network address. Connect it to the same Wi-Fi as {{name}}.",
			{ name: name }
		);
	if (local && localNetwork === "denied")
		return tailnet
			? t(
					"MaxHQ isn't allowed on this phone's local network, so it can't reach {{name}}'s local network address. Turn on Local Network for MaxHQ in Settings, or check that Tailscale is connected on {{name}} and on this phone.",
					{ name: name }
				)
			: t(
					"MaxHQ isn't allowed on this phone's local network, so it can't reach {{name}}'s local network address. Turn on Local Network for MaxHQ in Settings.",
					{ name: name }
				);
	if (tailnet && local)
		return t(
			"No answer at {{name}}'s local network or tailnet address. This phone must be on the same network as {{name}}, or Tailscale must be connected on both.",
			{ name: name }
		);
	if (tailnet)
		return t(
			"No answer at {{name}}'s tailnet address. Check that Tailscale is connected on {{name}} and on this phone.",
			{ name: name }
		);
	if (local)
		return t(
			"No answer at {{name}}'s local network address. This phone must be on the same network as {{name}}.",
			{ name: name }
		);
	return t(
		"No answer at {{name}}'s address. Check that {{name}} is on and connected to a network.",
		{ name: name }
	);
};

/**
 * What to check when a device's network routes failed for `reason`, or
 * null when the reason says nothing a check would fix, or the device has
 * no network route. Nothing answering names the network to check, and a
 * refusal the device's Network access switch, which is off, on another
 * port, or has no `maxd` behind it.
 */
export const failureHint = (
	name: string,
	routes: readonly Route[],
	reason: string,
	phone?: PhoneNetwork | null,
	localNetwork?: LocalNetworkAccess
): string | null => {
	if (saysNoAnswer(reason)) return noAnswerHint(name, routes, phone, localNetwork);
	if (!saysRefused(reason) || kindsOf(routes).size === 0) return null;
	return t(
		"{{name}} answered, but nothing listens for phones there. Check that Network access is on in {{name}}'s settings, and that maxd runs on it.",
		{ name: name }
	);
};
