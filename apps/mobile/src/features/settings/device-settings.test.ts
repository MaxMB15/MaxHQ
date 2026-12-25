// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { ACCESS_ASK_SINCE, type Entity, FCM_SINCE } from "@maxhq/shared/bindings";
import { deviceSettingsOf, settingsWhy } from "@maxhq/shared/settings/device-settings";
import { device, entities, link } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { draftOf, mayRevoke, missingAccessRow, someCards } from "./device-settings";

const view = applySnapshot({
	seq: 1,
	entities: [
		...entities({
			devices: [
				device({ id: "dev-mac", os: "macos" }),
				device({ id: "dev-pc", os: "windows" }),
				device({
					id: "dev-box",
					workspace_host: { networks: ["guarded"], pools: ["ssd"] },
				}),
			],
			links: [
				link({ id: "mac", route: { type: "local" } }),
				link({ id: "pc", protocol: FCM_SINCE }),
				link({
					id: "box",
					capabilities: {
						transfers: true,
						tunnels: true,
						workspaces: true,
						skills: true,
					},
				}),
			],
		}),
		{
			entity: "network_access",
			device: "dev-box",
			on: false,
			port: 7717,
			hosts: [],
			pin: null,
			problem: null,
		} as Entity,
	],
});

describe("draftOf", () => {
	it("keeps what you typed only while the value is still the one you started from", () => {
		expect(draftOf({ text: "12", from: 5 }, 5)).toBe("12");
		expect(draftOf({ text: "12", from: 5 }, 7)).toBeNull();
		expect(draftOf(null, 5)).toBeNull();
	});
});

describe("someCards", () => {
	it("gives a Mac its sleep and Cursor cards and its app keys", () => {
		expect(someCards(view, "dev-mac")).toEqual({
			sleep: true,
			cursor: true,
			chatgpt: true,
			workspaces: false,
			library: false,
			network: false,
			appKeys: true,
		});
	});

	it("gives a PC on a ported maxd its sleep and Cursor cards", () => {
		expect(someCards(view, "dev-pc")).toMatchObject({
			sleep: true,
			cursor: true,
			chatgpt: true,
		});
	});

	it("gives an Incus host its workspaces, and what its maxd offers", () => {
		expect(someCards(view, "dev-box")).toEqual({
			sleep: false,
			cursor: false,
			chatgpt: false,
			workspaces: true,
			library: true,
			network: true,
			appKeys: false,
		});
	});
});

describe("missingAccessRow", () => {
	const at = (protocol: number) =>
		applySnapshot({
			seq: 1,
			entities: entities({
				devices: [device({ id: "dev-mac", os: "macos" })],
				links: [link({ id: "mac", route: { type: "local" }, protocol })],
			}),
		});
	const live = (v: ReturnType<typeof at>) => settingsWhy(v, "dev-mac", "Mac", true);

	it("shows what the device has, Ask me at first, with what the choice does", () => {
		const v = at(ACCESS_ASK_SINCE);
		const fields = deviceSettingsOf(v, "dev-mac");
		expect(fields.missing_access).toBe("ask");
		expect(missingAccessRow(v, "dev-mac", fields, live(v))).toEqual({
			value: "ask",
			sub: "The call waits for your answer on a card in the agent's feed, for up to 10 minutes.",
		});
		const refused = { ...fields, missing_access: "refuse" as const };
		expect(missingAccessRow(v, "dev-mac", refused, live(v))).toMatchObject({
			value: "refuse",
			sub: expect.stringMatching(/^The call fails without asking, as before\./),
		});
	});

	it("shows Refuse on a maxd from before the setting, and why it can't change", () => {
		const old = at(ACCESS_ASK_SINCE - 1);
		expect(
			missingAccessRow(old, "dev-mac", deviceSettingsOf(old, "dev-mac"), live(old))
		).toEqual({ value: "refuse", sub: "Mac's maxd is too old for this. Update it first." });
		const v = at(ACCESS_ASK_SINCE);
		const offline = settingsWhy(v, "dev-mac", "Mac", false);
		expect(missingAccessRow(v, "dev-mac", deviceSettingsOf(v, "dev-mac"), offline)).toEqual({
			value: "ask",
			sub: "Connect to Mac to change it.",
		});
	});
});

describe("revoking a phone's sign-in", () => {
	const session = {
		id: "s-1",
		device: "dev-mac",
		phone: "tablet",
		created: 0,
		expires: 1,
		last_used: null,
	};

	it("needs the switch for another phone, and never for this one", () => {
		expect(mayRevoke(session, "phone", false)).toBe(false);
		expect(mayRevoke(session, null, false)).toBe(false);
		expect(mayRevoke(session, "phone", true)).toBe(true);
		expect(mayRevoke(session, "tablet", false)).toBe(true);
	});
});
