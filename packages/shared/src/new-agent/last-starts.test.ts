// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { account, device, entities, link, project, workspace } from "../test/build";
import { applySnapshot, type ViewState } from "../view/replica";

import {
	filledChoices,
	type LastStarts,
	lastStartsIn,
	NO_STARTS,
	readLastStarts,
	withStart,
} from "./last-starts";
import { type Choices, emptyChoices, resolve } from "./spec";

const viewOf = ({ nodeUp = true } = {}): ViewState =>
	applySnapshot({
		seq: 1,
		entities: entities({
			devices: [
				device({ id: "dev-mac", name: "studio", os: "macos" }),
				device({ id: "dev-node" }),
			],
			links: [
				link({ id: "mac", name: "Mac", device: "dev-mac", route: { type: "local" } }),
				link({
					id: "node",
					name: "devbox",
					device: "dev-node",
					...(nodeUp
						? {}
						: { state: { state: "unreachable", reason: "off", last_seen: null } }),
				}),
			],
			accounts: [
				account({ id: "mac-claude" }),
				account({ id: "mac-codex", vendor: "codex", label: "Codex" }),
				account({ id: "node-claude", device: "dev-node" }),
				account({ id: "node-codex", device: "dev-node", vendor: "codex", label: "Codex" }),
			],
			projects: [project("p1", "MaxHQ"), project("p2", "Comet")],
			workspaces: [
				workspace({ id: "p1-mac", project: "p1" }),
				workspace({ id: "p1-node", project: "p1", device: "dev-node" }),
				workspace({ id: "p2-mac", project: "p2" }),
			],
		}),
	});

const choose = (over: Partial<Choices>, project: string | null = "p1"): Choices => ({
	...emptyChoices(project),
	...over,
});

/** The starts after one with `choices`, as the form records it. */
const after = (view: ViewState, choices: Choices, starts: LastStarts = NO_STARTS): LastStarts => {
	const filled = filledChoices(view, choices, starts, null);
	return withStart(starts, filled, resolve(view, filled));
};

const PICKED = {
	workspace: "p1-node",
	account: "node-codex",
	model: "gpt",
	effort: "high",
	mode: "full_access",
	worktree: true,
} as const;

describe("the next form in a project", () => {
	it("starts from everything you picked there last time", () => {
		const view = viewOf();
		const starts = after(view, choose(PICKED));
		expect(filledChoices(view, choose({}), starts, null)).toMatchObject(PICKED);
	});

	it("leaves a default you left alone to the device", () => {
		const view = viewOf();
		const starts = after(view, choose({ workspace: "p1-mac" }));
		expect(filledChoices(view, choose({}), starts, null)).toEqual(
			choose({ workspace: "p1-mac" })
		);
	});

	it("opens in the last project when none is asked for", () => {
		const view = viewOf();
		const starts = after(view, choose({}, "p2"));
		expect(filledChoices(view, choose({}, null), starts, null).project).toBe("p2");
		expect(filledChoices(view, choose({}, "p1"), starts, null).project).toBe("p1");
	});

	it("keeps what you pick now over the last time, with another login's model left out", () => {
		const view = viewOf();
		const starts = after(view, choose(PICKED));
		const now = filledChoices(
			view,
			choose({ account: "node-claude", mode: "ask", worktree: false }),
			starts,
			null
		);
		expect(now).toMatchObject({
			workspace: "p1-node",
			account: "node-claude",
			model: null,
			effort: null,
			mode: "ask",
			worktree: false,
		});
	});

	it("keeps a mode to the very place you picked it for", () => {
		const view = viewOf();
		const starts = after(view, choose(PICKED));
		const elsewhere = filledChoices(view, choose({ workspace: "p1-mac" }), starts, null);
		expect(elsewhere.mode).toBeNull();
		const other = filledChoices(view, choose({}, "p2"), starts, null);
		expect(other.mode).toBeNull();
		// The same vendor's login on the other device goes on.
		expect(resolve(view, elsewhere).account?.id).toBe("mac-codex");
	});

	it("leaves the place open when the last one can't be reached", () => {
		const starts = after(viewOf(), choose(PICKED));
		const away = viewOf({ nodeUp: false });
		const now = filledChoices(away, choose({}), starts, null);
		expect(now.workspace).toBeNull();
		expect(resolve(away, now).workspace?.id).toBe("p1-mac");
	});
});

describe("a place with no start of its own", () => {
	it("takes the agent you last picked on its device, but not its mode", () => {
		const view = viewOf();
		const starts = after(
			view,
			choose({
				workspace: "p1-mac",
				account: "mac-codex",
				effort: "low",
				mode: "full_access",
			})
		);
		const other = filledChoices(view, choose({}, "p2"), starts, null);
		expect(other).toMatchObject({ account: "mac-codex", effort: "low", mode: null });
		const folder = filledChoices(
			view,
			choose({ place: "folder", device: "dev-mac" }, null),
			starts,
			null
		);
		expect(folder).toMatchObject({ account: "mac-codex", effort: "low", mode: null });
	});
});

describe("the kept starts", () => {
	const place = () => {
		const at: { text: string | null } = { text: null };
		return {
			at,
			storage: {
				read: () => at.text,
				write: (text: string) => {
					at.text = text;
				},
				clear: () => {
					at.text = null;
				},
			},
		};
	};

	it("come back as they were saved", () => {
		const { storage } = place();
		const starts = after(viewOf(), choose(PICKED));
		lastStartsIn(storage).save(starts);
		expect(lastStartsIn(storage).load()).toEqual(starts);
	});

	it("read as none when the text is anything else, and leave out a part that isn't right", () => {
		const { at, storage } = place();
		for (const text of [null, "", "{not json", "[]", '{"version":9,"project":"p1"}']) {
			at.text = text;
			expect(lastStartsIn(storage).load()).toEqual(NO_STARTS);
		}
		expect(
			readLastStarts(
				'{"version":1,"project":"p1","projects":{"p1":{"mode":"root","model":3}}}'
			)
		).toEqual({
			project: "p1",
			projects: {
				p1: {
					account: null,
					model: null,
					effort: null,
					workspace: null,
					worktree: null,
					mode: null,
					modeIn: null,
				},
			},
			devices: {},
		});
	});

	it("keep the hundred newest projects", () => {
		const view = viewOf();
		let starts = NO_STARTS;
		const at = { workspace: undefined, device: "dev-mac" };
		for (let i = 0; i <= 100; i++)
			starts = withStart(starts, choose({}), { ...at, project: `p${i}` });
		starts = withStart(starts, choose({}), { ...at, project: "p1" });
		expect(Object.keys(starts.projects)).toHaveLength(100);
		expect(starts.projects.p0).toBeUndefined();
		expect(Object.keys(starts.projects).at(-1)).toBe("p1");
		expect(filledChoices(view, choose({}, null), starts, null).project).toBe("p1");
	});
});
