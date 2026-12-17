// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity, RunGate } from "@maxhq/shared/bindings";
import { runGateCard } from "@maxhq/shared/run-gates/gates";
import { device, entities, link, MIN, NOW, project } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { gateFacts, gateWhere, jobsLine } from "./run-gate";
import { FOCUS_MS, focusIndex, gateKey, isFocused } from "./run-gate-focus";

/** A release waiting at its signing step on the server. */
const gate = (over: Partial<RunGate> = {}): RunGate => ({
	id: "gate-1",
	device: "dev-srv",
	forge: "github",
	host: "github.com",
	repo: "octo/app",
	kind: "environment_review",
	environment: "macos-signing",
	run: {
		id: 42,
		attempt: 1,
		number: 58,
		workflow: "Release",
		path: ".github/workflows/release.yml",
		title: "chore(release): v0.1.12",
		sha: "4f1c2a9e0d",
		ref_name: "v0.1.12",
		event: "push",
		actor: "octo",
		url: "https://github.com/octo/app/actions/runs/42",
	},
	jobs: ["sign-macos", "sign-fleet", "sign-android", "sign-desktop"],
	job_count: 6,
	since: NOW - 12 * MIN,
	you_may_review: true,
	reviewers: ["octo"],
	url: "https://github.com/octo/app/actions/runs/42",
	...over,
});

const viewOf = (extra: Entity[] = []) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [device({ id: "dev-srv", name: "server" })],
				links: [link({ id: "srv", name: "server", device: "dev-srv" })],
			}),
			...extra,
		],
	});

describe("a run gate's card", () => {
	it("lays out the run, its commit, the environment, the jobs and the wait in order", () => {
		const card = runGateCard(viewOf(), gate(), NOW);
		expect(gateFacts(card)).toEqual([
			{ label: "Workflow", value: "Release · release.yml · Run #58" },
			{ label: "Tag or branch", value: "v0.1.12" },
			{ label: "Commit", value: "4f1c2a9 chore(release): v0.1.12" },
			{ label: "Environment", value: "macos-signing" },
			{ label: "Reviewers", value: "octo" },
			{ label: "Jobs", value: "sign-macos, sign-fleet, sign-android +3 more" },
			{ label: "Waiting for", value: "12 min" },
		]);
		expect(gateWhere(card)).toBe("octo/app · Started by octo");
	});

	it("names the project, and leaves out what the forge didn't say", () => {
		const view = viewOf([
			{
				entity: "project",
				...project("p-app", "MaxHQ"),
				repo: "git@github.com:octo/app.git",
			},
		]);
		const bare = gate({
			run: { ...gate().run, ref_name: null, actor: null, path: null },
			reviewers: [],
			jobs: ["sign"],
			job_count: 1,
		});
		const card = runGateCard(view, bare, NOW);
		const labels = gateFacts(card).map((fact) => fact.label);
		expect(labels).not.toContain("Tag or branch");
		expect(labels).not.toContain("Reviewers");
		expect(gateFacts(card)[0]?.value).toBe("Release · Run #58");
		expect(jobsLine(card)).toBe("sign");
		expect(gateWhere(card)).toBe("MaxHQ · octo/app");
	});

	it("lays out a GitLab manual job in GitLab's words", () => {
		const manual = gate({
			forge: "gitlab",
			host: "gitlab.com",
			repo: "group/app",
			kind: "manual_job",
			environment: "deploy-staging",
			run: { ...gate().run, workflow: "", path: null, number: 12 },
			jobs: ["deploy-staging"],
			job_count: 1,
			reviewers: [],
		});
		const card = runGateCard(viewOf(), manual, NOW);
		expect(card.title).toBe("app v0.1.12 waits for you to run deploy-staging");
		expect(card.forgeLink).toBe("Open on GitLab");
		expect(gateFacts(card).slice(0, 1)).toEqual([{ label: "Pipeline", value: "Pipeline #12" }]);
		expect(gateFacts(card).map((fact) => fact.label)).toContain("Job");
	});

	it("counts the jobs when it names none", () => {
		const card = runGateCard(viewOf(), gate({ jobs: [], job_count: 2 }), NOW);
		expect(jobsLine(card)).toBe("+2 more");
		const none = runGateCard(viewOf(), gate({ jobs: [], job_count: 0 }), NOW);
		expect(jobsLine(none)).toBe("0 jobs");
	});
});

describe("the card a push opens", () => {
	it("is marked while the focus names it, and the focus lasts a few seconds", () => {
		const focus = { gate: "gate-1", at: NOW };
		expect(isFocused(focus, "gate-1")).toBe(true);
		expect(isFocused(focus, "gate-2")).toBe(false);
		expect(isFocused(null, "gate-1")).toBe(false);
		expect(FOCUS_MS).toBeGreaterThanOrEqual(2_000);
	});

	it("is found in the list by its key, or not when its run moved on", () => {
		const keys = ["a:card", gateKey("gate-1"), "needs"];
		expect(focusIndex({ gate: "gate-1", at: NOW }, keys)).toBe(1);
		expect(focusIndex({ gate: "gate-9", at: NOW }, keys)).toBeNull();
		expect(focusIndex(null, keys)).toBeNull();
	});
});
