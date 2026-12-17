// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When a device page asks iOS whether MaxHQ may use the phone's local
// network, and what the answer means. With Local Network off for the app,
// a device's local address fails as if nothing answered there, so the
// page asks the app's network module once the link isn't connected, the
// device has a local address and the phone is on Wi-Fi, where being on the
// same network should have worked. On cellular a local address can't work
// anyway, and connected there's nothing to explain.

import type { DeviceLink } from "@maxhq/shared/bindings";
import type { LocalNetworkAccess, PhoneNetwork } from "@maxhq/shared/status/phone-network";
import { localNetworkTarget } from "@maxhq/shared/status/routes";

/** What a page asks about: an address and port, and a key that changes when it should ask again. */
export type LocalNetworkQuestion = {
	readonly host: string;
	readonly port: number;
	/** Changes with each failure and try, so a new one asks again. */
	readonly key: string;
};

/** What `link`'s page asks, on a phone on `phone`, or null when it has no reason to. */
export const localNetworkQuestion = (
	link: DeviceLink,
	phone: PhoneNetwork | null
): LocalNetworkQuestion | null => {
	const state = link.state;
	if (state.state === "connected" || phone !== "wifi") return null;
	const target = localNetworkTarget(link);
	if (target === null) return null;
	const why =
		state.state === "unreachable"
			? state.reason
			: state.state === "connecting"
				? `${state.attempt}`
				: state.state;
	return { ...target, key: `${link.id} ${target.host}:${target.port} ${state.state} ${why}` };
};

/** The module's answer, with anything else read as unknown. */
export const localNetworkOf = (answer: unknown): LocalNetworkAccess =>
	answer === "allowed" || answer === "denied" ? answer : "unknown";
