// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent } from "@maxhq/shared/bindings";
import { agent, entities, link, MIN, NOW, workspace } from "@maxhq/shared/test/build";
import { DEFAULT_INBOX } from "@maxhq/shared/view/inbox";
import { applySnapshot } from "@maxhq/shared/view/replica";
import type { RunChip } from "@maxhq/shared/workflow/select";

import { loudRow, phoneRowMeta, rowStatus, rowSubtitle, spokenRow, spokenRowActions } from "./rows";

describe("rowSubtitle", () => {
	it("names the agent and its device, and a state its dot alone shows", () => {
		expect(rowSubtitle("claude", "devbox", "busy")).toBe("Claude on devbox");
		expect(rowSubtitle("codex", "devbox", "idle_cache_warm")).toBe(
			"Codex on devbox, cache warm"
		);
	});

	it("puts first what a waiting agent waits on, what a done one serves, or its update", () => {
		const subtitle = (over: Partial<Agent>) => {
			const shown = agent({ id: "a", ...over });
			return rowSubtitle("claude", "devbox", "idle", rowStatus(shown, NOW));
		};
		expect(subtitle({ activity: { state: "waiting", on: { kind: "agents", count: 2 } } })).toBe(
			"Waiting on 2 agents · Claude on devbox"
		);
		expect(
			subtitle({ activity: { state: "waiting", on: { kind: "task", name: "pnpm test" } } })
		).toBe("Waiting on pnpm test · Claude on devbox");
		expect(
			subtitle({
				activity: { state: "idle" },
				running: { count: 1, names: ["npm run dev"], ports: [5173] },
			})
		).toBe("Done · serving :5173 · Claude on devbox");
		expect(
			subtitle({
				activity: { state: "busy" },
				update: { message: "iOS passes", at: NOW },
			})
		).toBe("Working · Update: iOS passes · Claude on devbox");
		expect(subtitle({ activity: { state: "busy" } })).toBe("Claude on devbox");
	});
});

describe("loudRow", () => {
	it("brightens rows with news", () => {
		expect(loudRow("needs_input")).toBe(true);
		expect(loudRow("update")).toBe(true);
		expect(loudRow("busy")).toBe(false);
		expect(loudRow("waiting")).toBe(false);
	});
});

describe("phoneRowMeta", () => {
	const metaOf = (over: Partial<Agent>) => {
		const shown = agent({ id: "a", workspace: "w", last_activity_at: NOW - 4 * MIN, ...over });
		const devbox = link({ id: "devbox" });
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				agents: [shown],
				links: [devbox],
				workspaces: [workspace({ id: "w", device: "dev-devbox" })],
			}),
		});
		return phoneRowMeta(view, shown, NOW);
	};

	it("marks a quiet agent asleep once its idle CLI stopped", () => {
		expect(metaOf({ asleep: true })).toEqual({ kind: "asleep", text: "Asleep" });
		expect(metaOf({})).toEqual({ kind: "text", text: "4m" });
	});

	it("says Update for an update you haven't seen", () => {
		expect(
			metaOf({ activity: { state: "busy" }, update: { message: "iOS passes", at: NOW } })
		).toEqual({ kind: "update", text: "Update", message: "iOS passes" });
	});

	it("says when a snoozed agent wakes before anything else", () => {
		const inbox = { ...DEFAULT_INBOX, snoozed_until: NOW + 60 * MIN };
		expect(metaOf({ asleep: true, inbox })).toEqual({ kind: "text", text: "Wakes 1h" });
	});
});

describe("spokenRow", () => {
	const spokenOf = (over: Partial<Agent>, mac: string | null = null) => {
		const shown = agent({
			id: "a",
			title: "Fix the flaky test",
			workspace: "w",
			last_activity_at: NOW - 4 * MIN,
			...over,
		});
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				agents: [shown],
				links: [link({ id: "devbox" })],
				workspaces: [workspace({ id: "w", device: "dev-devbox" })],
			}),
		});
		return spokenRow(view, shown, NOW, "devbox", mac);
	};

	it("says how the agent is, where it runs and how long ago, not just its title", () => {
		expect(spokenOf({ activity: { state: "busy" } })).toBe(
			"Fix the flaky test. Busy. Claude on devbox. 4 minutes ago"
		);
		expect(
			spokenOf({ activity: { state: "done_unread" }, last_activity_at: NOW - 60 * MIN })
		).toBe("Fix the flaky test. Done, unread. Claude on devbox. 1 hour ago");
		expect(
			spokenOf({ activity: { state: "waiting", on: { kind: "agents", count: 2 } } }, "Home")
		).toBe("Fix the flaky test. Waiting on 2 agents. Claude on devbox. On Home. 4 minutes ago");
	});

	it("says that it sleeps, or when it wakes", () => {
		expect(spokenOf({ asleep: true })).toContain(". Asleep. 4 minutes ago");
		const inbox = { ...DEFAULT_INBOX, snoozed_until: NOW + 60 * MIN };
		expect(spokenOf({ inbox })).toContain(". Wakes 1h. ");
	});
});

describe("spokenRowActions", () => {
	const chip = { run: { device: "dev-devbox", run: "run-1" } } as unknown as RunChip;

	it("offers Open run, which opens the row's run, only when the row shows a chip", () => {
		const opened: RunChip[] = [];
		const actions = spokenRowActions(chip, (run) => opened.push(run));
		expect(actions.map((a) => a.label)).toEqual(["Open run"]);
		actions[0]?.onPress();
		expect(opened).toEqual([chip]);
		expect(spokenRowActions(null, () => undefined)).toEqual([]);
	});
});
