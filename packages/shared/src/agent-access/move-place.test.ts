// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { MoveAsk, MoveMaking, Question } from "../bindings";
import { i18n } from "../i18n";
import { device, entities } from "../test/build";
import { CHECKOUT, CONTAINER, OFFER } from "../test/make-offer";
import { applySnapshot } from "../view/replica";

import { moveCard, moveOf } from "./move-card";
import { makingHome, makingLine, MAKES_QUESTION, type PlacePick } from "./move-place";

const ask: MoveAsk = {
	agent: "Site search",
	itself: true,
	from: "Mac",
	to: "box",
	vendor: "claude",
	account: "Work",
	model: "Opus",
	place: CONTAINER.check.place,
	enters: "mhq-comet",
	mode: "ask",
	follow: 0,
	room: CONTAINER.check.room,
	makes: OFFER,
};

const question = (moving: MoveAsk): Question => ({
	id: MAKES_QUESTION,
	header: null,
	text: "",
	options: ["Approve", "Decline"].map((label) => ({ label, description: null })),
	multi: false,
	other: false,
	secret: false,
	consent: { title: "", risk: "", changes: [], facts: [], rows: [], remember: null, moving },
});

const card = (pick: PlacePick | null = null, over: Partial<MoveAsk> = {}) =>
	moveCard({ ...ask, ...over }, question(ask), pick);

const facts = (pick: PlacePick | null = null) =>
	Object.fromEntries(card(pick).facts.map((fact) => [fact.label, fact.value]));

afterEach(() => {
	void i18n.changeLanguage("en");
});

describe("a card that makes a place first", () => {
	it("says exactly what gets made, and that it takes room", () => {
		expect(moveOf(question(ask))).toEqual(ask);
		const shown = card();
		expect(shown.makes).toMatchObject({
			line: "box doesn't have this project yet, so MaxHQ first makes the container mhq-comet there.",
			why: "Recommended, since a container keeps the agent away from your other files there.",
			pick: "container",
		});
		expect(shown.wall).toContain("goes into the container mhq-comet");
		expect(facts()).toMatchObject({
			"New container": "mhq-comet",
			Image: "images:debian/13, downloaded first",
			"Storage pool": "agents",
			"Memory limit": "8 GB",
			"Starts with the device": "Yes",
			Code: "Cloned from https://github.com/owner/comet.git",
			"Disk it takes": "About 3 GB",
		});
		expect(facts()).not.toHaveProperty("Folder");
		expect(shown.warnings).toEqual([
			"box has 7 GB of disk free there, and this takes about 3 GB, which leaves less than the 5 GB it wants left.",
		]);
	});

	it("shows the other kind once you pick it, and answers with it", () => {
		expect(card().makes?.choices.map((choice) => choice.value)).toEqual([
			"container",
			"checkout",
		]);
		const shown = card("checkout");
		expect(shown.makes).toMatchObject({ pick: "checkout", why: null });
		expect(shown.makes?.line).toContain("makes a checkout in /home/me/code/comet");
		// It's no container, so nothing crosses a wall, and it has room.
		expect(shown.wall).toBeNull();
		expect(shown.warnings).toEqual([]);
		expect(facts("checkout")).toMatchObject({
			"New checkout": "/home/me/code/comet",
			Code: "Sent from Mac over MaxHQ's own link",
			"Disk it takes": "About 0.3 GB, and the project, whose size isn't known",
		});
		expect(facts("checkout")).not.toHaveProperty("Image");
		// Its work goes along into either, each to a place of its own.
		expect(shown.work.join(" ")).toContain("/home/me/trees/comet/seek, on branch seek");
		expect(card().work.join(" ")).toContain("/home/agent/work/.worktrees/seek, on branch seek");
		expect(shown.options[0]).toMatchObject({
			label: "Make it and move",
			answer: {
				type: "questions",
				answers: [
					{ id: MAKES_QUESTION, values: ["Approve"] },
					{ id: "agent-move-place", values: ["checkout"] },
				],
			},
		});
	});

	it("never calls a size nobody looked at small", () => {
		const place = { ...CHECKOUT.place, bytes: 0 };
		const makes = { ...OFFER, options: [{ ...CHECKOUT, place }] };
		const shown = card(null, { makes }).facts.find((fact) => fact.label === "Disk it takes");
		expect(shown?.value).toBe("Not checked");
	});

	it("says that commits nobody pushed come with the project's code", () => {
		const nothing = { place: CHECKOUT.place, check: CHECKOUT.check };
		const makes = { ...OFFER, options: [nothing] };
		expect(card(null, { makes, unsaved: false }).work[0]).toBe(
			"Everything in its folder is committed, and comes with the project."
		);
		const place = { ...CHECKOUT.place, code: CONTAINER.place.code };
		const cloned = { ...OFFER, options: [{ ...nothing, place }] };
		expect(card(null, { makes: cloned, unsaved: false }).work[0]).toContain(
			"is committed and pushed"
		);
	});

	it("needs a phone's switch for every yes, and never for a no", () => {
		expect(card().options.map((option) => [option.kind, option.gated])).toEqual([
			["approve", true],
			["decline", false],
		]);
	});

	it("offers no pick when only one can be made", () => {
		const makes = { options: [CHECKOUT], why: "only" as const };
		const shown = card(null, { makes });
		expect(shown.makes).toMatchObject({ choices: [], why: null, pick: "checkout" });
	});

	it("reads in each language, with maxd's own answers", async () => {
		for (const [language, words] of [
			["nl", "maakt daar eerst de container mhq-comet"],
			["de", "zuerst den Container mhq-comet"],
			["fr", "d'abord le conteneur mhq-comet"],
			["es", "primero el contenedor mhq-comet"],
		] as const) {
			await i18n.changeLanguage(language);
			expect(card().makes?.line).toContain(words);
			expect(card().options[0]?.answer).toMatchObject({
				answers: [{ values: ["Approve"] }, { values: ["container"] }],
			});
		}
	});
});

describe("the line while it's made", () => {
	const view = (...making: MoveMaking[]) =>
		applySnapshot({
			seq: 1,
			entities: [
				...entities({ devices: [device({ id: "mac" }), device({ id: "box" })] }),
				{ entity: "agent_controls", device: "mac", grants: [], making },
			],
		});
	const making = (stands: MoveMaking["stands"], agent = "a"): MoveMaking => ({
		key: `key-${agent}`,
		agent: { device: "mac", agent },
		to: "box",
		place: CONTAINER.place,
		stands,
	});

	it("says what's made, the step it's at and how far that is", () => {
		const at = { at: "making", step: "Cloning owner/comet, 42%", done: 3, of: 12 } as const;
		const shown = makingLine(view(making(at), making({ at: "made" }, "b")), "a");
		expect(shown).toEqual({
			key: "key-a",
			title: "Making the container mhq-comet on box",
			detail: "Step 4 of 12: Cloning owner/comet, 42%",
			percent: 25,
			ended: false,
		});
		const clone = { at: "making", step: "Receiving the project", done: 0, of: 0 } as const;
		const line = (percent?: number) =>
			makingLine(view(making({ ...clone, ...(percent ? { percent } : {}) })), "a");
		expect(line(42)).toMatchObject({ detail: "Receiving the project, 42%", percent: 42 });
		expect(line()).toMatchObject({ detail: "Receiving the project…", percent: null });
	});

	it("waits for the turn once it's there, and says why it ended", () => {
		expect(makingLine(view(making({ at: "made" })), "a")).toMatchObject({
			detail: "It's there. The agent moves once its turn ends.",
			ended: false,
		});
		const ended = view(making({ at: "ended", reason: "No space left." }));
		expect(makingLine(ended, "a")).toMatchObject({
			title: "This agent didn't move to box",
			detail: "No space left.",
			ended: true,
		});
		expect(makingHome(ended, "a")).toBe("mac");
		expect(makingLine(ended, "b")).toBeNull();
		expect(makingHome(ended, "b")).toBeNull();
	});
});
