// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { Changes } from "@maxhq/shared/bindings";
import type { GitRun } from "@maxhq/shared/changes/git-work";
import { pullOffer } from "@maxhq/shared/changes/pull-offer";
import { readMockChanges } from "@maxhq/shared/data/mock-changes";
import { forgeTerms } from "@maxhq/shared/forge/terms";

import { barSteps, stepsSheet, type StepsFrom } from "./steps";

// The sample branch has one commit to push.
const changesOf = (over: Partial<Changes> = {}): Changes => {
	const read = readMockChanges({
		of: { kind: "uncommitted" },
		part: { kind: "files" },
		trusted: null,
	});
	if (read.kind !== "files") throw new Error("no files");
	return { ...read.changes, ...over };
};
const steps = (over: Partial<StepsFrom> = {}) => {
	const changes = over.changes ?? changesOf();
	return barSteps({
		changes,
		uncommitted: changes.files_total,
		offer: pullOffer(changes, undefined),
		runner: { agent: "a1", shell: "sh" },
		lets: true,
		terms: forgeTerms("github"),
		run: null,
		...over,
	});
};
const labels = (over?: Partial<StepsFrom>) => steps(over).map((step) => step.label);
const PUSHED = changesOf({ ahead: 0, unpushed: 0 });

describe("the steps under the list", () => {
	it("go from the commit to the push to the request, in the forge's words", () => {
		expect(labels()).toEqual(["Commit", "Push", "Open PR"]);
		expect(labels({ uncommitted: 0 })).toEqual(["Push", "Open PR"]);
		expect(labels({ uncommitted: 0, changes: PUSHED, terms: forgeTerms("gitlab") })).toEqual([
			"Open MR",
		]);
		expect(labels({ uncommitted: 0, terms: null })).toEqual(["Push"]);
		expect(steps()[1]!.hint).toBe("Push 1 commit to origin/usage-cache");
	});

	it("keep a commit and a push off without the switch, and not a request", () => {
		expect(steps({ lets: false }).map((step) => [step.label, step.gated])).toEqual([
			["Commit", true],
			["Push", true],
			["Open PR", false],
		]);
	});

	it("say why no command runs there, whatever the switch says", () => {
		const [commit, , pull] = steps({ runner: { blocked: "Not in a container." }, lets: false });
		expect(commit).toMatchObject({ stuck: "Not in a container.", gated: false });
		expect(pull).toMatchObject({ stuck: null, gated: false });
		const [push] = steps({ uncommitted: 0, changes: changesOf({ behind: 3 }) });
		expect(push!.stuck).toMatch(/^origin\/usage-cache has 3 commits this branch doesn't/);
	});

	it("don't offer the request you just opened again", () => {
		const opened = (head: string) =>
			({
				step: { kind: "open", pull: { head } },
				opened: { pull: { repo: "owner/repo", number: 146 } },
			}) as unknown as GitRun;
		const from = { uncommitted: 0, changes: PUSHED };
		expect(labels({ ...from, run: opened("usage-cache") })).toEqual([]);
		expect(labels({ ...from, run: opened("another") })).toEqual(["Open PR"]);
	});
});

describe("the sheet with the steps after it", () => {
	it("starts the one you pick", () => {
		const start = vi.fn();
		const later = steps().slice(1);
		const page = stepsSheet(changesOf(), later, start);
		expect(page).toMatchObject({
			title: "usage-cache",
			subtitle: "1 commit ahead of origin/usage-cache",
		});
		expect(page.footer).toBeUndefined();
		const [push, pull] = page.sections[0]!.choices;
		expect(push).toMatchObject({
			label: "Push",
			detail: "Push 1 commit to origin/usage-cache",
			disabled: false,
		});
		pull!.pick?.();
		expect(start).toHaveBeenCalledExactlyOnceWith(later[1]!.step);
	});

	it("grays out what the switch keeps off, and says where that is", () => {
		const page = stepsSheet(changesOf(), steps({ lets: false }).slice(1), () => {});
		expect(page.sections[0]!.choices).toMatchObject([
			{ label: "Push", note: "Needs the switch", disabled: true },
			{ label: "Open PR", disabled: false },
		]);
		expect(page.footer).toMatch(/turn on Let this phone do everything/);
	});
});
