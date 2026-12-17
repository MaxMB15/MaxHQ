// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { DeviceRestart, Notice } from "../bindings";
import { agent, device, entities, MIN, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import { earlierRows } from "./inbox";
import {
	restartClicked,
	restartList,
	restartOf,
	restartOfNotice,
	restartOfPush,
	restartText,
	restartTitle,
} from "./restart";

const report: DeviceRestart = {
	boot_id: "b2",
	at: NOW - 2 * MIN,
	resumed: ["busy"],
	stopped: ["asking", "gone"],
};

const view = applySnapshot({
	seq: 1,
	entities: entities({
		devices: [device({ id: "dev-mac", name: "studio-mac", restart: report })],
		agents: [
			agent({ id: "busy", title: "Ship the build" }),
			agent({ id: "asking", title: "Fix the login" }),
		],
	}),
});

describe("a restart's list", () => {
	it("opens from a push that names the device", () => {
		expect(restartOfPush("restart:dev-mac")).toBe("dev-mac");
		expect(restartOfPush("restart:")).toBeNull();
		expect(restartOfPush("run-gate:g1")).toBeNull();
		expect(restartOfPush("agent-1")).toBeNull();
	});

	it("opens from a notification's click on the device, never an agent's", () => {
		expect(restartClicked(view, "dev-mac")).toBe("dev-mac");
		expect(restartClicked(view, "busy")).toBeNull();
		expect(restartClicked(view, "elsewhere")).toBeNull();
		expect(restartOf(view, "dev-mac")).toEqual({ device: "dev-mac", restart: report });
	});

	it("lists those that wait for you first, and one that's gone can't open", () => {
		expect(restartList(view, report)).toEqual({
			waiting: [
				{ agent: "asking", title: "Fix the login", gone: false },
				{ agent: "gone", title: "This agent is gone", gone: true },
			],
			carrying: [{ agent: "busy", title: "Ship the build", gone: false }],
		});
		expect(restartTitle(view, "dev-mac")).toBe("studio-mac restarted");
	});

	it("says what became of the agents", () => {
		expect(restartText(1, 0)).toBe("Restarted while an agent was busy. It carries on.");
		expect(restartText(2, 0)).toBe("Restarted while 2 agents were busy. They carry on.");
		expect(restartText(0, 1)).toBe("Restarted while an agent was busy. It waits for you.");
		expect(restartText(0, 2)).toBe("Restarted while 2 agents were busy. They wait for you.");
		expect(restartText(1, 1)).toBe("Restarted while 2 agents were busy. 1 waits for you.");
		expect(restartText(1, 2)).toBe("Restarted while 3 agents were busy. 2 wait for you.");
	});
});

describe("a restart's notice in the bell", () => {
	const notice: Notice = {
		id: 4,
		device: "dev-mac",
		agent: null,
		kind: "restart",
		title: "studio-mac",
		project: null,
		summary: "Restarted while 3 agents were busy. 2 wait for you.",
		at: NOW - 2 * MIN,
		read_at: null,
		restart: report,
	};

	it("reads in the interface's words and opens its own list", () => {
		const [row] = earlierRows(view, [notice], NOW, ["waiting"]);
		expect(row?.what).toBe("Restarted while 3 agents were busy. 2 wait for you.");
		expect(row?.kind).toBe("restart");
		expect(row?.agent).toBeNull();
		expect(row?.device).toBe("dev-mac");
		expect(
			restartOfNotice({ device: "dev-mac", kind: row?.kind, restart: row?.restart })
		).toEqual({ device: "dev-mac", restart: report });
	});

	it("opens nothing of its own for another kind", () => {
		expect(restartOfNotice({ ...notice, kind: "finished" })).toBeNull();
		expect(restartOfNotice({ ...notice, restart: null })).toBeNull();
	});
});
