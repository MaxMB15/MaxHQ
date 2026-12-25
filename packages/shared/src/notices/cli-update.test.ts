// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Notice } from "../bindings";
import { MOCK_CLI_NOTICES } from "../data/mock-clis";
import { link, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";
import { cliUpdateOfPush, cliUpdateText } from "./cli-update";
import { earlierRows } from "./inbox";

const [brought, failed] = MOCK_CLI_NOTICES;

describe("an agent CLI's update in the bell", () => {
	it("names the models it brought, or why it failed", () => {
		expect(cliUpdateText(brought.cli_update)).toBe(
			"Updated to 2.1.358, with Opus 5.6 and Sonnet 5.6"
		);
		expect(cliUpdateText(failed.cli_update)).toBe(
			"Couldn't update to 0.180.0: the download didn't match its checksum"
		);
		expect(cliUpdateText({ tool: "codex", version: "0.180.0" })).toBe("Updated to 0.180.0");
	});

	it("shows the CLI, its device and what happened, and opens no agent", () => {
		const view = applySnapshot({
			seq: 1,
			entities: [{ entity: "device_link", ...link({ id: "mac", name: "Mac" }) }],
		});
		const notice: Notice = {
			...brought,
			id: 1,
			device: "dev-mac",
			agent: null,
			kind: "cli_update",
			project: null,
			at: NOW,
			read_at: null,
		};
		expect(earlierRows(view, [notice], NOW, [])).toMatchObject([
			{
				agent: null,
				title: "Claude",
				place: "Mac",
				what: "Updated to 2.1.358, with Opus 5.6 and Sonnet 5.6",
				gone: false,
				kind: "cli_update",
				device: "dev-mac",
			},
		]);
	});

	it("is what a push names by its device", () => {
		expect(cliUpdateOfPush("cli-update:dev-mac")).toBe("dev-mac");
		expect(cliUpdateOfPush("cli-update:")).toBeNull();
		expect(cliUpdateOfPush("agent-1")).toBeNull();
	});
});
