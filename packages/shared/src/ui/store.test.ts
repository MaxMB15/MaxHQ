// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { SETTLED_PAGE, SETTLED_SHOWN, createUiStore, shownPullOf } from "./store";

const ORDER = ["a", "b", "c", "d", "e"];

describe("picking agents", () => {
	it("toggles one with Command and picks a range with Shift from the last one picked", () => {
		const ui = createUiStore();
		const { togglePicked, pickTo } = ui.getState();
		togglePicked("b");
		pickTo("d", ORDER);
		expect([...ui.getState().picked]).toEqual(["b", "c", "d"]);
		togglePicked("c");
		expect([...ui.getState().picked].sort()).toEqual(["b", "d"]);
		expect(ui.getState().anchor).toBe("b");
	});

	it("picks from the agent you opened", () => {
		const ui = createUiStore();
		ui.getState().selectAgent("d", false);
		ui.getState().pickTo("b", ORDER);
		expect([...ui.getState().picked].sort()).toEqual(["b", "c", "d"]);
	});

	it("picks one alone when the anchor isn't shown", () => {
		const ui = createUiStore({ anchor: "gone" });
		ui.getState().pickTo("c", ORDER);
		expect([...ui.getState().picked]).toEqual(["c"]);
		expect(ui.getState().anchor).toBe("c");
	});

	it("ends when you open an agent or clear it", () => {
		const ui = createUiStore();
		ui.getState().togglePicked("a");
		ui.getState().selectAgent("e", false);
		expect(ui.getState().picked.size).toBe(0);
		ui.getState().togglePicked("a");
		ui.getState().clearPicked();
		expect(ui.getState().picked.size).toBe(0);
		expect(ui.getState().anchor).toBe("a");
	});

	it("drops the agents a delete took, and any gone from the view, with their anchor", () => {
		const ui = createUiStore();
		for (const agent of ["a", "b", "c", "d"]) ui.getState().togglePicked(agent);
		ui.getState().unpickDeleted(new Set(["b", "d"]), (agent) => agent !== "c");
		expect([...ui.getState().picked]).toEqual(["a"]);
		expect(ui.getState().anchor).toBeNull();

		const before = ui.getState();
		ui.getState().unpickDeleted(new Set(["e"]), () => true);
		expect(ui.getState()).toBe(before);
	});
});

describe("the shelves", () => {
	it("start closed and show settled agents a page at a time", () => {
		const ui = createUiStore();
		expect(ui.getState().openShelves.size).toBe(0);
		ui.getState().toggleShelf("settled");
		expect(ui.getState().openShelves.has("settled")).toBe(true);
		ui.getState().showMoreSettled();
		expect(ui.getState().settledShown).toBe(SETTLED_SHOWN + SETTLED_PAGE);
	});
});

describe("the Pulls page and its PR", () => {
	const pullOf = (number: number) => ({
		key: { repo: "owner/repo", number },
		device: "dev-a",
	});

	it("opens a project's page, which opening an agent leaves with its PR", () => {
		const ui = createUiStore({ mode: "devices" });
		ui.getState().openPulls("proj-a");
		expect(ui.getState()).toMatchObject({ pullsOf: "proj-a", mode: "projects" });
		ui.getState().openPull(pullOf(7));
		expect(shownPullOf(ui.getState())).toEqual(pullOf(7));
		ui.getState().selectAgent("a", false);
		expect(ui.getState().pullsOf).toBeNull();
		expect(shownPullOf(ui.getState())).toBeNull();
		ui.getState().openPulls("proj-a");
		expect(shownPullOf(ui.getState())).toEqual(pullOf(7));
		ui.getState().closePull();
		expect(shownPullOf(ui.getState())).toBeNull();
	});

	it("keeps each agent's PR beside that agent", () => {
		const ui = createUiStore({ selectedAgent: "a" });
		ui.getState().openPull(pullOf(7));
		ui.getState().selectAgent("b", false);
		expect(shownPullOf(ui.getState())).toBeNull();
		ui.getState().openPull(pullOf(8));
		ui.getState().selectAgent("a", false);
		expect(shownPullOf(ui.getState())).toEqual(pullOf(7));
		ui.getState().setMode("devices");
		expect(shownPullOf(ui.getState())).toBeNull();
	});
});
