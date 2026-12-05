// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ToolInfo } from "../bindings";
import { mockSource } from "../data/mock-source";
import { DEVBOX, MAC } from "../data/mock-view";
import { NOW } from "../test/build";
import { applySnapshot } from "../view/replica";
import {
	installProgress,
	installRows,
	missingHelpers,
	missingText,
	pendingLicenses,
	sameKind,
	samePlace,
	toolName,
} from "./tools";

const load = async () =>
	applySnapshot(await mockSource({ now: () => NOW, tick: false }).snapshot());

describe("tool installs", () => {
	it("shows each helper and ACP agent with how its install stands", async () => {
		const view = await load();
		const rows = installRows(view, MAC, new Map([["goose", "Goose"]]));
		const byName = new Map(rows.map((r) => [r.name, r]));
		expect(rows.every((r) => r.tool.kind.type !== "agent")).toBe(true);
		expect(byName.get("Java")?.status).toBe("Installing");
		expect(byName.get("Java")?.progress?.text).toMatch(/^Downloading .* of /);
		expect(byName.get("Java")?.progress?.fraction).toBeCloseTo(120 / 190);
		expect(byName.get("Android SDK")?.status).toBe("Waiting for you to accept its licenses");
		expect(byName.get("Goose")).toBeDefined();
		const devbox = new Map(installRows(view, DEVBOX).map((r) => [r.name, r]));
		expect(devbox.get("uv")?.status).toMatch(/^Failed: /);
		expect(devbox.get("Node.js")?.progress?.text).toBe("Checking the download");
	});

	it("gathers the licenses installs wait on", async () => {
		const asks = pendingLicenses(await load());
		expect(asks.length).toBeGreaterThan(0);
		expect(asks.every((a) => a.device === MAC)).toBe(true);
	});

	it("tells tools and places apart", () => {
		expect(sameKind({ type: "acp", id: "a" }, { type: "acp", id: "a" })).toBe(true);
		expect(sameKind({ type: "acp", id: "a" }, { type: "helper", tool: "node" })).toBe(false);
		expect(sameKind({ type: "helper", tool: "node" }, { type: "helper", tool: "uv" })).toBe(
			false
		);
		expect(samePlace({ type: "host" }, { type: "workspace", workspace: "ws-alpha" })).toBe(
			false
		);
		expect(
			samePlace(
				{ type: "workspace", workspace: "ws-alpha" },
				{ type: "workspace", workspace: "ws-alpha" }
			)
		).toBe(true);
		expect(toolName({ type: "acp", id: "kiro" })).toBe("kiro");
	});

	it("says nothing of progress for a tool at rest, and sizes without a total", () => {
		const tool = { state: { type: "idle" } } as ToolInfo;
		expect(installProgress(tool)).toBeNull();
		const unsized = {
			state: { type: "running", message: "Fetching", phase: "downloading", bytes_done: 2048 },
		} as ToolInfo;
		expect(installProgress(unsized)?.fraction).toBeNull();
		const bare = { state: { type: "running", message: "Fetching" } } as ToolInfo;
		expect(installProgress(bare)).toEqual({ text: "Fetching", fraction: null });
	});

	it("offers the helpers a device doesn't list, and Git Bash only on Windows", async () => {
		const view = await load();
		expect(missingHelpers(view, MAC)).toEqual(["uv", "gh", "agent_device"]);
		expect(missingHelpers(view, DEVBOX)).toEqual([
			"node",
			"agent_device",
			"jdk",
			"android_sdk",
		]);
		const devbox = view.tables.device.get(DEVBOX);
		if (!devbox) throw new Error("devbox is in the sample view");
		const on = (os: string) => ({
			...view,
			tables: { ...view.tables, device: new Map([[DEVBOX, { ...devbox, os }]]) },
		});
		expect(missingHelpers(on("windows"), DEVBOX)).toEqual([
			"node",
			"agent_device",
			"jdk",
			"android_sdk",
			"git_bash",
		]);
		expect(missingHelpers(on("freebsd"), DEVBOX)).toEqual(["node", "agent_device", "jdk"]);
	});

	it("says why Git Bash matters while it's missing", () => {
		expect(missingText("git_bash")).toBe("Not installed. Bash skills run in Git Bash.");
		expect(missingText("node")).toBe("Not installed");
		expect(toolName({ type: "helper", tool: "git_bash" })).toBe("Git Bash");
	});
});
