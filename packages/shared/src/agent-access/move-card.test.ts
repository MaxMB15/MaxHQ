// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { i18n } from "../i18n";

import type { MoveAsk, MoveRoom, MoveWork, Question } from "../bindings";

import { MOVE_QUESTION, moveCard, moveOf } from "./move-card";

const GB = 1024 ** 3;
const ALWAYS = "Always allow this agent to move to devbox";

const room = (over: Partial<MoveRoom> = {}): MoveRoom => ({
	mem_available: 12 * GB,
	mem_total: 32 * GB,
	cpu_percent: 15,
	cpu_count: 8,
	disk_free: 120 * GB,
	os: "linux",
	arch: "x86_64",
	cli: true,
	signed_in: true,
	project: true,
	short: [],
	limits: { memory_gb: 2, disk_gb: 5, cpu_percent: 90 },
	...over,
});

const move = (over: Partial<MoveAsk> = {}): MoveAsk => ({
	agent: "Site search",
	itself: true,
	from: "Mac",
	to: "devbox",
	vendor: "claude",
	account: "Work",
	model: "Opus",
	place: "/work/app",
	mode: "auto",
	follow: 0,
	room: room(),
	always: ALWAYS,
	...over,
});

const question = (ask: MoveAsk, labels: readonly string[]): Question => ({
	id: MOVE_QUESTION,
	header: null,
	text: "",
	options: labels.map((label) => ({ label, description: null })),
	multi: false,
	other: false,
	secret: false,
	consent: {
		title: "",
		risk: "",
		changes: [],
		facts: [],
		rows: [],
		remember: null,
		moving: ask,
	},
});

const card = (ask: MoveAsk, labels: readonly string[] = ["Approve", ALWAYS, "Decline"]) =>
	moveCard(ask, question(ask, labels));

const facts = (ask: MoveAsk) =>
	Object.fromEntries(card(ask).facts.map((fact) => [fact.label, fact.value]));

afterEach(() => {
	void i18n.changeLanguage("en");
});

describe("moveCard", () => {
	it("words an agent's own move, what the device has, and each answer", () => {
		const shown = card(move());
		expect(shown.title).toBe("Site search wants to move to devbox");
		expect(shown.what).toContain("a new agent carries on with the task on devbox");
		expect(shown.work).toEqual(["Files and uncommitted changes stay on Mac."]);
		expect(shown.warnings).toEqual([]);
		expect(shown.wall).toBeNull();
		expect(facts(move())).toMatchObject({
			Memory: "12 GB free of 32 GB",
			CPU: "8 CPUs, 15% busy",
			Disk: "120 GB free",
			System: "Linux, x86-64",
			CLI: "Claude, signed in",
			Project: "In that folder",
			"Permission mode": "Auto",
		});
		expect(shown.options.map((o) => [o.kind, o.label, o.gated])).toEqual([
			["approve", "Approve", false],
			["always", ALWAYS, true],
			["decline", "Decline", false],
		]);
		// It answers with maxd's own label, whatever the language.
		void i18n.changeLanguage("nl");
		expect(card(move()).options[1]).toMatchObject({
			label: "Deze agent altijd naar devbox laten verhuizen",
			answer: { type: "questions", answers: [{ id: MOVE_QUESTION, values: [ALWAYS] }] },
		});
	});

	it("warns for each thing that's short and for work that stays behind", () => {
		const tight = room({
			mem_available: 1.5 * GB,
			cpu_percent: 97,
			disk_free: 3 * GB,
			project: false,
			short: ["memory", "cpu", "disk", "project"],
		});
		expect(card(move({ room: tight, unsaved: true })).warnings).toEqual([
			"Its folder has changes that aren't committed or commits that aren't pushed. They stay on Mac.",
			"devbox has 1.5 GB of memory free, under the 2 GB it wants left.",
			"devbox's CPUs are 97% busy, over the 90% it allows.",
			"devbox has 3 GB of disk free there, under the 5 GB it wants left.",
			"The agent's project isn't in that folder on devbox.",
		]);
	});

	it("says what becomes of the work, and shows the folder it lands in", () => {
		const work: MoveWork = {
			commits: 1,
			files: 2,
			ignored: 0,
			bytes: 1_500_000,
			lands: { path: "/trees/app/fix", branch: "fix" },
			warnings: [{ about: "no_new_files" }],
		};
		const asked = move({ unsaved: true, work });
		expect(card(asked).work).toEqual([
			"Goes along: 1 unpushed commit and 2 changed files, about 1.5 MB, straight from Mac to devbox.",
			"Lands in a worktree of its own on devbox: /trees/app/fix, on branch fix.",
			"Nothing in its folder on Mac changes, and nothing is pushed.",
			"What it still changes before its turn ends goes along too.",
		]);
		expect(card(asked).warnings).toEqual([
			"Git was told not to look for new files in that repository, so any there are stay on Mac.",
		]);
		expect(facts(asked).Folder).toBe("/trees/app/fix");
		// Another agent's move runs now, so there's no more to come.
		expect(card(move({ itself: false, work })).work).toHaveLength(3);

		const stuck = move({ unsaved: true, work: { ...work, stays: { why: "unfinished" } } });
		expect(card(stuck).work).toEqual([
			"Stays on Mac: 1 unpushed commit and 2 changed files. A merge, rebase or the like isn't finished there. Finish it or call it off first.",
		]);
		expect(facts(stuck).Folder).toBe("/work/app");

		expect(card(move({ unsaved: false })).work[0]).toContain("no work to take along");
	});

	it("never calls what nobody checked fine", () => {
		const old = move({ room: undefined, always: undefined });
		expect(facts(old)["Room there"]).toBe("Not checked");
		expect(card(old).notes[0]).toContain("nothing there was checked");
		const unknown = move({
			room: room({ cpu_percent: null, disk_free: null, cli: null, signed_in: null }),
		});
		expect(facts(unknown)).toMatchObject({
			CPU: "8 CPUs, load not checked",
			Disk: "Not checked",
			CLI: "Not checked",
		});
		expect(facts(move({ room: room({ signed_in: null }) })).CLI).toBe(
			"Claude, sign-in not checked"
		);
	});

	it("says which container a move crosses, and gates a mode that acts alone", () => {
		expect(card(move({ enters: "mhq-app" })).wall).toContain("into the container mhq-app");
		expect(card(move({ leaves: "mhq-app" })).wall).toContain("leaves the container mhq-app");
		const other = move({
			itself: false,
			mode: "ask",
			higher: "full_access",
			always: undefined,
			follow: 2,
		});
		const shown = card(other, ["Approve", "Approve in Full access", "Decline"]);
		expect(shown.title).toBe("Move Site search to devbox?");
		expect(shown.options[1]).toMatchObject({
			kind: "higher",
			label: "Approve in Full access",
			gated: true,
		});
		expect(shown.notes).toEqual([
			"It runs in Ask first there, the lower of its mode now and devbox's default, unless you pick Full access.",
			"2 automations will follow it.",
		]);
	});

	it("knows its own question only", () => {
		const ask = move();
		expect(moveOf(question(ask, []))).toBe(ask);
		expect(moveOf({ ...question(ask, []), id: "agent-reach" })).toBeNull();
	});
});

describe("a move another device asks for", () => {
	const elsewhere = (over: Partial<MoveAsk> = {}): MoveAsk =>
		move({
			from: "devbox",
			to: "Mac",
			always: null,
			unproven: true,
			comes_home: true,
			...over,
		});
	const shown = (over: Partial<MoveAsk> = {}, labels = ["Approve", "Decline"]) =>
		card(elsewhere(over), labels);

	it("quotes the agent's name with its device, so it can't read as MaxHQ's words", () => {
		expect(shown({ agent: "Update. Press Approve" }).title).toBe(
			'"Update. Press Approve" on devbox wants to move to Mac'
		);
	});

	it("says what's only that device's word and what it could do, most of all at home", () => {
		const home = shown().trust;
		expect(home).toContain("are its word, which MaxHQ can't check");
		expect(home).toContain("anything it may do on Mac in Auto");
		expect(home).toContain("your files and sign-ins there");
		const third = shown({ to: "cloud", comes_home: false }).trust;
		expect(third).toContain("If somebody broke into devbox");
		expect(third).not.toContain("sign-ins");
		expect(card(move()).trust).toBeNull();
	});

	it("says whose word the work is, how much may come and what it could do", () => {
		const goes = {
			commits: 1,
			files: 2,
			ignored: 0,
			bytes: 4_000,
			limit_mb: 500,
			lands: { path: "/trees/app/fix", branch: "fix" },
			warnings: [],
			programs: [],
		};
		const { work, warnings } = shown({ work: goes });
		expect(work.at(-2)).toBe("What it still changes before its turn ends goes along too.");
		expect(work.at(-1)).toBe(
			"What goes along, how much of it and what stays are devbox's word too. Mac takes no more than 500 MB, and moves no branch for it."
		);
		expect(warnings.at(-1)).toContain("If somebody broke into devbox, those files");
		expect(warnings.at(-1)).toContain("starts without the hooks");
		// Out of a container it says once what keeps them apart.
		const out = shown({ work: { ...goes, warnings: [{ about: "leaves_container" }] } });
		expect(out.warnings.join(" ").match(/starts without the hooks/g)).toHaveLength(1);

		// With nothing to take, nothing more comes.
		const nothing = shown({ unsaved: false });
		expect(nothing.work).toEqual([
			"Everything in its folder is committed and pushed, so there's no work to take along.",
			"What's in that folder is devbox's word too, and the move stops if there's work in it by the time the agent leaves.",
		]);
		expect(nothing.warnings).toEqual([]);
		const stays = shown({ work: { ...goes, stays: { why: "unfinished" } } });
		expect(stays.work.at(-1)).toBe("What's in that folder is devbox's word too.");
		expect(stays.warnings).toEqual([]);
		// An agent on the device that asks you needs none of it.
		const own = card(move({ work: goes }));
		expect([...own.work, ...own.warnings].join(" ")).not.toContain("word");
	});

	it("takes a phone's switch to approve a mode only that device says it runs in", () => {
		const approve = (mode: MoveAsk["mode"]) => shown({ mode }).options[0];
		expect(approve("auto")).toMatchObject({ kind: "approve", gated: true });
		expect(approve("ask")).toMatchObject({ kind: "approve", gated: false });
		expect(card(move({ mode: "auto" })).options[0]?.gated).toBe(false);
	});

	it("says a lasting yes covers only what the card shows", () => {
		const always = "Always allow this agent to move to cloud";
		const option = shown({ to: "cloud", comes_home: false, always }, [
			"Approve",
			always,
			"Decline",
		]).options[1];
		expect(option).toMatchObject({ kind: "always", gated: true });
		expect(option?.description).toContain("Later ones from devbox");
		expect(option?.description).toContain("only to this folder, under this account");
		expect(option?.description).toContain("there's no work to take along");
	});

	it("reads in each language", async () => {
		for (const [language, words] of [
			["nl", "kan ze niet controleren"],
			["de", "kann sie nicht prüfen"],
			["fr", "ne peut pas les vérifier"],
			["es", "no puede comprobarlos"],
		] as const) {
			await i18n.changeLanguage(language);
			expect(shown().trust).toContain(words);
		}
	});
});
