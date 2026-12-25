// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Changes } from "../bindings";
import { readMockChanges } from "../data/mock-changes";
import {
	commitForm,
	commitSteps,
	type NewPullOffer,
	type PullFacts,
	pullForm,
	pullSteps,
	stepsLeft,
	stuckText,
} from "./git-form";
import type { GitRunner } from "./git-state";
import { pullOffer } from "./pull-offer";

// A branch that follows its own, with nothing to push.
const changesOf = (over: Partial<Changes> = {}): Changes => {
	const read = readMockChanges({
		of: { kind: "uncommitted" },
		part: { kind: "files" },
		trusted: null,
	});
	if (read.kind !== "files") throw new Error("no files");
	return { ...read.changes, ahead: 0, unpushed: 0, ...over };
};
const RUNNER = { agent: "lead", shell: "sh" } as const;
const BLOCKED: GitRunner = { blocked: "No commands here." };
const NO_DRAFT = { message: "", pull: null, made: null };
const FACTS: PullFacts = { runner: RUNNER, block: null, uncommitted: null };
const STUCK: PullFacts = { ...FACTS, runner: BLOCKED };
const offerOf = (changes: Changes): NewPullOffer => {
	const offer = pullOffer(changes, undefined);
	if (offer.kind !== "offer") throw new Error("nothing to open");
	return offer;
};

describe("what's left to do", () => {
	const kinds = (changes: Changes, uncommitted: number | null) =>
		stepsLeft(changes, uncommitted, pullOffer(changes, undefined)).map((step) => step.kind);

	it("goes from the commit to the push to the request", () => {
		expect(kinds(changesOf({ ahead: 1 }), 5)).toEqual(["commit", "push", "pull"]);
		expect(kinds(changesOf({ ahead: 1 }), 0)).toEqual(["push", "pull"]);
		expect(kinds(changesOf(), 0)).toEqual(["pull"]);
		expect(kinds(changesOf({ branch: "main", upstream: "origin/main" }), 0)).toEqual([]);
	});

	it("offers a commit while it isn't known whether there's one to make", () => {
		expect(kinds(changesOf(), null)).toEqual(["commit", "pull"]);
	});

	it("says why a command can't run, and lets a request say its own", () => {
		const [commit, push, pull] = stepsLeft(
			changesOf({ ahead: 1, behind: 2 }),
			5,
			pullOffer(changesOf({ ahead: 1 }), undefined)
		);
		expect(stuckText(commit!, RUNNER)).toBeNull();
		expect(stuckText(commit!, BLOCKED)).toBe("No commands here.");
		expect(stuckText(push!, RUNNER)).toMatch(/has 2 commits this branch doesn't/);
		expect(stuckText(pull!, BLOCKED)).toBeNull();
	});
});

describe("the commit form", () => {
	it("ticks every file but the ones in conflict and the ones you left out", () => {
		const changes = changesOf();
		const [first, second, ...rest] = changes.files;
		const files = [{ ...first!, conflict: true }, second!, ...rest];
		const form = commitForm({ ...changes, files }, new Set([second!.path]), "Keep it");
		expect([...form.picked]).toEqual(rest.map((file) => file.path));
		expect(form).toMatchObject({ conflicts: 1, ready: true });
		expect(form.able).toHaveLength(files.length - 1);
	});

	it("waits for words and a file", () => {
		const changes = changesOf();
		const all = new Set(changes.files.map((file) => file.path));
		expect(commitForm(changes, new Set(), " \n").ready).toBe(false);
		expect(commitForm(changes, all, "Keep it").ready).toBe(false);
	});

	it("commits, and pushes too when asked", () => {
		const changes = changesOf({ upstream: null });
		const form = commitForm(changes, new Set(), " Keep it ");
		const kinds = (push: boolean) =>
			commitSteps(RUNNER, changes, form, " Keep it ", push).steps?.map((step) => step.kind);
		expect(kinds(false)).toEqual(["commit"]);
		expect(kinds(true)).toEqual(["commit", "push"]);
		expect(commitSteps(RUNNER, changes, form, " Keep it ", false).steps).toMatchObject([
			{ message: "Keep it", branch: "usage-cache", first: true },
		]);
	});

	it("says when the files are too many for one command", () => {
		const changes = changesOf();
		const files = Array.from({ length: 3_000 }, (_, i) => ({
			...changes.files[0]!,
			path: `src/a-folder-with-a-long-name/and-a-file-with-one-too-${i}.ts`,
		}));
		const many = { ...changes, files, files_total: files.length };
		const form = commitForm(many, new Set([files[0]!.path]), "Keep it");
		const made = commitSteps(RUNNER, many, form, "Keep it", true);
		expect(made.steps).toBeUndefined();
		expect(made.failure).toMatch(/too many files/);
	});
});

describe("the request's form", () => {
	it("starts from the branch, and keeps what you typed for it", () => {
		const changes = changesOf();
		const offer = offerOf(changes);
		const form = pullForm(changes, offer, NO_DRAFT, { ...FACTS, uncommitted: 5 });
		expect(form).toMatchObject({ base: "main", stuck: null, signIn: null, ready: true });
		expect(form.draft).toMatchObject({ title: "Usage cache", body: "", draft: false });
		expect(form.note).toBe("5 files aren't committed, so they won't be in it.");
		const pull = { ...form.draft, title: " ", base: "dev", draft: true };
		const typed = pullForm(changes, offer, { ...NO_DRAFT, pull }, FACTS);
		expect(typed).toMatchObject({ base: "dev", ready: false });
		const other = { ...NO_DRAFT, pull: { ...pull, branch: "another" } };
		expect(pullForm(changes, offer, other, FACTS).draft.title).toBe("Usage cache");
		const gone = { ...NO_DRAFT, pull: { ...pull, base: "gone" } };
		expect(pullForm(changes, offer, gone, FACTS).base).toBe("main");
	});

	it("needs no command when everything is pushed", () => {
		const changes = changesOf();
		const offer = offerOf(changes);
		const form = pullForm(changes, offer, NO_DRAFT, STUCK);
		expect(form.ready).toBe(true);
		expect(pullSteps("sub", BLOCKED, changes, offer, form)).toEqual({
			runner: "sub",
			steps: [
				{
					kind: "open",
					pull: {
						head: "usage-cache",
						base: "main",
						title: "Usage cache",
						body: "",
						draft: false,
					},
				},
			],
		});
	});

	it("pushes first when commits wait, and says when it can't", () => {
		const changes = changesOf({ ahead: 1 });
		const offer = offerOf(changes);
		const form = pullForm(changes, offer, NO_DRAFT, FACTS);
		const { runner, steps } = pullSteps("sub", RUNNER, changes, offer, form);
		expect(runner).toBe("lead");
		expect(steps.map((step) => step.kind)).toEqual(["push", "open"]);
		expect(pullForm(changes, offer, NO_DRAFT, STUCK)).toMatchObject({
			stuck: "No commands here.",
			ready: false,
		});
		const behind = changesOf({ ahead: 1, behind: 1 });
		expect(pullForm(behind, offer, NO_DRAFT, FACTS).stuck).toMatch(/has 1 commit this/);
	});

	it("waits for a sign-in that can open it, before a push goes out for nothing", () => {
		const changes = changesOf({ ahead: 1 });
		const offer = offerOf(changes);
		const block = { why: "Sign in first.", signIn: "github" } as const;
		expect(pullForm(changes, offer, NO_DRAFT, { ...STUCK, block })).toMatchObject({
			stuck: "Sign in first.",
			signIn: "github",
			ready: false,
		});
		const offline = { why: "Mac is offline.", signIn: null };
		expect(pullForm(changes, offer, NO_DRAFT, { ...FACTS, block: offline })).toMatchObject({
			stuck: "Mac is offline.",
			signIn: null,
			ready: false,
		});
	});
});
