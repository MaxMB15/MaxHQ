// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { CLI_UPDATES_SINCE } from "../bindings";
import { device, link } from "../test/build";
import { applySnapshot } from "../view/replica";
import {
	cliModeOptions,
	filledCliUpdates,
	restartIdleOptions,
	sameCliUpdates,
	skipsVersion,
	updatesClis,
} from "./cli-updates";

const viewAt = (protocol: number | null) =>
	applySnapshot({
		seq: 1,
		entities: [
			{ entity: "device_link", ...link({ id: "a" }), protocol },
			{ entity: "device", ...device({ id: "dev-a" }) },
		],
	});

describe("how a device keeps its CLIs current", () => {
	it("updates by itself, and moves idle agents after 10 minutes, unless it says otherwise", () => {
		expect(filledCliUpdates(undefined)).toEqual({
			claude: "automatic",
			codex: "automatic",
			restart_idle_minutes: 10,
			skipped: [],
		});
		expect(filledCliUpdates({ codex: "off" })).toMatchObject({
			claude: "automatic",
			codex: "off",
		});
	});

	it("offers Automatic only where maxd updates by itself", () => {
		const modes = (protocol: number | null) =>
			cliModeOptions(viewAt(protocol), "dev-a").map((o) => o.value);
		expect(modes(CLI_UPDATES_SINCE)).toEqual(["automatic", "ask", "off"]);
		expect(modes(CLI_UPDATES_SINCE - 1)).toEqual(["ask", "off"]);
		expect(updatesClis(viewAt(null), "dev-a")).toBe(false);
	});

	it("compares settings whatever order the skipped versions come in", () => {
		const claude = { tool: "claude", version: "2.1.358" } as const;
		const codex = { tool: "codex", version: "0.180.0" } as const;
		expect(sameCliUpdates({}, filledCliUpdates(undefined))).toBe(true);
		expect(sameCliUpdates({ skipped: [claude, codex] }, { skipped: [codex, claude] })).toBe(
			true
		);
		expect(sameCliUpdates({ skipped: [claude] }, { skipped: [codex] })).toBe(false);
		expect(sameCliUpdates({ claude: "ask" }, {})).toBe(false);
		expect(sameCliUpdates({ restart_idle_minutes: 0 }, {})).toBe(false);
		expect(skipsVersion({ skipped: [claude] }, "claude", "2.1.358")).toBe(true);
		expect(skipsVersion({ skipped: [claude] }, "codex", "2.1.358")).toBe(false);
		expect(skipsVersion(undefined, "claude", "2.1.358")).toBe(false);
	});

	it("offers never and 5 minutes to 4 hours, and one set elsewhere", () => {
		expect(restartIdleOptions(10).map((o) => o.label)).toEqual([
			"Never",
			"5 minutes",
			"10 minutes",
			"30 minutes",
			"1 hour",
			"4 hours",
		]);
		expect(restartIdleOptions(45).map((o) => o.value)).toContain("45");
	});
});
