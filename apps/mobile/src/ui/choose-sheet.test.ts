// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import {
	ask,
	askCard,
	back,
	type Choice,
	closed,
	dismiss,
	pick,
	pickAt,
	press,
	screenChanged,
	type SheetPage,
	sheetState,
	showSheet,
	tellFront,
	tick,
	topPage,
} from "./choose-sheet";
import { agrees, answer, choose, confirm } from "./choose";

const state = () => sheetState.getState();
const page = () => topPage(state());
const titles = () => {
	const { showing } = state();
	return showing?.kind === "sheet" ? showing.pages.map((p) => p.title) : [];
};

// ChooseSheet calls `closed` once its slide out ends; the tests stand in for it.
afterEach(() => {
	dismiss();
	closed();
});

describe("the sheet", () => {
	it("shows a short list as one group, with its message under the title", () => {
		const choices = ["One", "Two", "Three", "Four"].map((label) => ({ label, pick: vi.fn() }));
		choose("Title", choices, "Message");
		expect(page()).toEqual({ title: "Title", subtitle: "Message", sections: [{ choices }] });
		expect(state().open).toBe(true);
	});

	it("runs a pick once, and only after the sheet has gone", () => {
		const run = vi.fn(() => expect(state().showing).toBeNull());
		ask("Title", [{ label: "One", pick: run }]);
		pickAt(0);
		// On its way out: still drawn, no longer open, nothing run yet.
		expect(state().open).toBe(false);
		expect(state().showing).not.toBeNull();
		expect(run).not.toHaveBeenCalled();
		pickAt(0);
		closed();
		closed();
		expect(run).toHaveBeenCalledOnce();
	});

	it("takes a newer first page while it's open, under a page opened on it", () => {
		const run = vi.fn();
		const first = (value: string): SheetPage => ({
			title: "More",
			sections: [{ choices: [{ label: "Changes", value, pick: run }] }],
		});
		const renew = showSheet(first("1 file"));
		renew(first("2 files"));
		expect(page()).toEqual(first("2 files"));
		pick({ label: "Deeper", page: () => ({ title: "Deeper", sections: [] }) });
		renew(first("3 files"));
		expect(titles()).toEqual(["More", "Deeper"]);
		back();
		expect(page()).toEqual(first("3 files"));
		// One on its way out, or another sheet in its place, stays as it is.
		dismiss();
		renew(first("4 files"));
		expect(page()).toEqual(first("3 files"));
		closed();
		ask("Other", []);
		renew(first("5 files"));
		expect(titles()).toEqual(["Other"]);
	});

	it("opens the next sheet when a pick asks again", () => {
		const next = [{ label: "Deeper", pick: vi.fn() }];
		ask("Title", [{ label: "More", pick: () => ask("Next", next) }]);
		pickAt(0);
		closed();
		expect(page()?.title).toBe("Next");
		expect(state().open).toBe(true);
	});

	it("runs what the old sheet picked when a new one takes its place on the way out", () => {
		const run = vi.fn();
		ask("Old", [{ label: "One", pick: run }]);
		pickAt(0);
		ask("New", []);
		expect(run).toHaveBeenCalledOnce();
		expect(page()?.title).toBe("New");
		closed();
		expect(run).toHaveBeenCalledOnce();
	});

	it("ignores a grayed-out choice", () => {
		const run = vi.fn();
		ask("Title", [{ label: "Picked", pick: run, disabled: true }]);
		pickAt(0);
		closed();
		expect(run).not.toHaveBeenCalled();
		expect(state().open).toBe(true);
	});

	it("picks nothing when dismissed", () => {
		const run = vi.fn();
		ask("Title", [{ label: "One", pick: run }]);
		dismiss();
		pickAt(0);
		closed();
		expect(run).not.toHaveBeenCalled();
		expect(state().showing).toBeNull();
	});

	it("counts a pick across the groups, and picks a tile by itself", () => {
		const runs: string[] = [];
		const choice = (label: string): Choice => ({ label, pick: () => runs.push(label) });
		showSheet({
			title: "Title",
			tiles: [choice("Tile")],
			sections: [{ choices: [choice("A")] }, { choices: [choice("B"), choice("C")] }],
		});
		pickAt(2);
		closed();
		showSheet({ title: "Title", tiles: [choice("Tile")], sections: [] });
		pick(page()!.tiles![0]!);
		closed();
		expect(runs).toEqual(["C", "Tile"]);
	});
});

describe("the sheet's pages", () => {
	const deeper: SheetPage = {
		title: "Deeper",
		sections: [{ choices: [{ label: "Pick me", pick: vi.fn() }] }],
	};
	const top = (run = vi.fn()): SheetPage => ({
		title: "Top",
		sections: [
			{
				choices: [
					{ label: "Opens a page", page: () => deeper },
					{ label: "Runs", pick: run },
				],
			},
		],
	});

	it("opens a page in place, with no pick run and the sheet still open", () => {
		showSheet(top());
		pickAt(0);
		expect(titles()).toEqual(["Top", "Deeper"]);
		expect(state().open).toBe(true);
		expect(state().after).toBeNull();
	});

	it("goes back a page, then closes from the first", () => {
		showSheet(top());
		pickAt(0);
		back();
		expect(titles()).toEqual(["Top"]);
		expect(state().open).toBe(true);
		back();
		expect(state().open).toBe(false);
	});

	it("closes the whole stack from a page, with nothing run", () => {
		const run = vi.fn();
		showSheet(top(run));
		pickAt(0);
		dismiss();
		closed();
		expect(state().showing).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	it("runs a pick on a deeper page once the sheet has gone", () => {
		const run = vi.fn();
		showSheet({
			title: "Top",
			sections: [
				{
					choices: [
						{
							label: "Opens",
							page: () => ({
								title: "Deeper",
								sections: [{ choices: [{ label: "Go", pick: run }] }],
							}),
						},
					],
				},
			],
		});
		pickAt(0);
		pickAt(0);
		expect(run).not.toHaveBeenCalled();
		closed();
		expect(run).toHaveBeenCalledOnce();
	});

	it("doesn't open a page from a sheet on its way out", () => {
		showSheet(top());
		dismiss();
		pickAt(0);
		expect(titles()).toEqual(["Top"]);
	});
});

describe("the confirm card", () => {
	it("runs the action once the card has gone, and nothing on Cancel", () => {
		const run = vi.fn();
		confirm({ title: "Stop?", detail: "Ends it.", icon: "stop" }, "Stop", run);
		const { showing } = state();
		expect(showing?.kind === "confirm" && showing.card).toMatchObject({
			icon: "stop",
			title: "Stop?",
			detail: "Ends it.",
			action: "Stop",
		});
		press("action");
		expect(run).not.toHaveBeenCalled();
		closed();
		expect(run).toHaveBeenCalledOnce();

		confirm({ title: "Stop?", detail: "" }, "Stop", run);
		expect(state().showing?.kind === "confirm" && state().showing).toMatchObject({
			card: { icon: "alert" },
		});
		dismiss();
		closed();
		expect(run).toHaveBeenCalledOnce();
	});

	it("gives the answer tapped, and null when closed another way", async () => {
		const asked = { title: "Use Auto?", detail: "", action: "Use Auto", other: "Ask first" };
		const first = answer(asked);
		press("other");
		closed();
		expect(await first).toBe("other");

		const second = answer(asked);
		press("action");
		closed();
		expect(await second).toBe("action");

		const third = answer(asked);
		dismiss();
		closed();
		expect(await third).toBeNull();
	});

	it("answers once, though tapped twice", () => {
		const answered = vi.fn();
		askCard({ icon: "alert", title: "Sure?", detail: "", action: "Yes", answered });
		press("action");
		press("action");
		dismiss();
		closed();
		closed();
		expect(answered).toHaveBeenCalledTimes(1);
		expect(answered).toHaveBeenCalledWith("action", false);
	});

	it("says whether its box was ticked, which starts off on each card", () => {
		const run = vi.fn();
		const box = { label: "Take it along", detail: "It goes too." };
		confirm({ title: "Delete?", detail: "", box }, "Delete", run);
		tick();
		tick();
		tick();
		press("action");
		// Too late: the card is on its way out with what you said.
		tick();
		closed();
		expect(run).toHaveBeenLastCalledWith(true);
		confirm({ title: "Delete?", detail: "", box }, "Delete", run);
		press("action");
		closed();
		expect(run).toHaveBeenLastCalledWith(false);
	});

	it("shows the lines it's about, and gives a yes or a no", async () => {
		const lines = { label: "Git settings", items: ["filter.a = ./b.sh"], note: "Asks again." };
		const asked = { title: "Run them?", detail: "As you.", lines, action: "Start anyway" };
		const yes = agrees(asked);
		const { showing } = state();
		expect(showing?.kind === "confirm" && showing.card.lines).toEqual(lines);
		press("action");
		closed();
		expect(await yes).toBe(true);
		const no = agrees(asked);
		dismiss();
		closed();
		expect(await no).toBe(false);
	});

	it("answers null for the card a new sheet takes the place of", async () => {
		const asked = answer({ title: "Sure?", detail: "", action: "Yes", other: "No" });
		ask("Something else", []);
		expect(page()?.title).toBe("Something else");
		expect(await asked).toBeNull();
	});

	it("closes once another screen came in front, and stays when asked since", async () => {
		let screen = "Agent-1";
		tellFront(() => screen);
		ask("More", []);
		// The same screen says something changed, as with another prompt in it.
		screenChanged();
		expect(state().open).toBe(true);
		screen = "Agent-2";
		screenChanged();
		expect(state().open).toBe(false);
		closed();
		// One on a screen that goes away answers as Cancel does.
		const asked = answer({ title: "Delete?", detail: "", action: "Yes", other: "No" });
		screen = "Inbox";
		screenChanged();
		closed();
		expect(await asked).toBeNull();
		// Asked on the way: the screen it's about is in front already.
		screen = "Usage";
		ask("More", []);
		screenChanged();
		expect(state().open).toBe(true);
		tellFront(() => undefined);
		dismiss();
		closed();
	});
});
