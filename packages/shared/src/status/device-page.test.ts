// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { device, entities, link, MIN, network, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";
import { deviceNode } from "../view/select";
import { deviceChips, splitDetail, sshCommand } from "./device-page";

const view = applySnapshot({
	seq: 1,
	entities: entities({
		devices: [device({ id: "dev-box" }), device({ id: "dev-mac", os: "macos" })],
		networks: [network()],
		links: [
			link({ id: "box", name: "devbox", device: "dev-box", network: "tailnet" }),
			link({ id: "mac", name: "Home Mac", device: "dev-mac", route: { type: "local" } }),
			link({
				id: "pc",
				name: "Desk PC",
				device: "dev-box",
				route: { type: "ssh", host: "dev@pc" },
			}),
			link({
				id: "ubuntu",
				name: "Ubuntu",
				device: "dev-box",
				route: { type: "wsl", distro: "Ubuntu", via: "dev@pc" },
			}),
			link({
				id: "gone",
				device: "dev-box",
				state: { state: "unreachable", reason: "timed out", last_seen: NOW - MIN },
			}),
			link({
				id: "phone",
				name: "Home Mac",
				device: "dev-mac",
				route: { type: "ssh", host: "wss://100.101.102.103:7466" },
			}),
		],
	}),
});

const chips = (id: string) => deviceChips(deviceNode(view, view.tables.device_link.get(id)!, NOW));

describe("deviceChips", () => {
	it("names the network, the route, the OS and maxd's version", () => {
		expect(chips("box")).toEqual(["Needs Tailscale", "SSH as max@box", "Linux", "maxd 0.1.0"]);
		expect(chips("mac")).toEqual(["This Mac", "macOS", "maxd 0.1.0"]);
	});

	it("names a WSL distro's Windows machine", () => {
		expect(chips("ubuntu")[0]).toBe("WSL Ubuntu on Desk PC");
	});

	it("says the version is from when it was last seen", () => {
		expect(chips("gone").at(-1)).toBe("maxd 0.1.0 when last seen");
	});

	it("names a phone's route to network access by its address, not as SSH", () => {
		expect(chips("phone")[0]).toBe("Tailnet, 100.101.102.103");
	});
});

describe("sshCommand", () => {
	it("copies only a route SSH reaches", () => {
		expect(sshCommand({ type: "ssh", host: "dev@devbox" })).toBe("ssh dev@devbox");
		expect(sshCommand({ type: "ssh", host: "ssh://dev@devbox:22" })).toBe(
			"ssh ssh://dev@devbox:22"
		);
		expect(sshCommand({ type: "ssh", host: "wss://192.168.1.20:7466" })).toBeNull();
		expect(sshCommand({ type: "local" })).toBeNull();
		expect(sshCommand({ type: "wsl", distro: "Ubuntu", via: null })).toBeNull();
	});
});

describe("splitDetail", () => {
	it("splits at the first period", () => {
		expect(splitDetail("No route. The host didn't answer. Try later")).toEqual([
			"No route",
			"The host didn't answer. Try later",
		]);
		expect(splitDetail("All fine")).toEqual(["All fine", undefined]);
	});
});
