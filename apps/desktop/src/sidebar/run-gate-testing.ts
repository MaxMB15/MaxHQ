// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Runs that wait for your review, for tests: a gate devbox found, and the
// mock source with gates and watches added to its snapshot.

import type { Entity, RunGate, RunGateWatch, RunReview } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { MIN, NOW } from "@maxhq/shared/test/build";

/** The run's page on GitHub. */
export const RUN_URL = "https://github.com/octo/app/actions/runs/42";

/** What the sample gate's card is called. */
export const GATE_TITLE = "app v0.1.12 waits for macos-signing";

/** A gate devbox found, waiting since 12 minutes ago. */
export const gate = (over: Partial<RunGate> = {}): RunGate => ({
	id: "0199a7c2-0000-7000-8000-0000000000e1",
	device: "dev-devbox",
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
		url: RUN_URL,
	},
	jobs: ["sign-macos", "sign-fleet", "sign-android", "sign-desktop"],
	job_count: 6,
	since: NOW - 12 * MIN,
	you_may_review: true,
	reviewers: ["octo"],
	url: RUN_URL,
	...over,
});

/** A device's watch, watching octo/app. */
export const watch = (over: Partial<RunGateWatch> & { device: string }): RunGateWatch => ({
	state: "watching",
	login: "octo",
	repos: [
		{
			forge: "github",
			host: "github.com",
			repo: "octo/app",
			environments: ["macos-signing"],
			muted: false,
		},
	],
	not_granted: [],
	checked_at: NOW - 5 * MIN,
	problem: null,
	...over,
});

/** The mock source with `extra` in its snapshot, such as gates and watches. */
export const withEntities = (source: DataSource, extra: Entity[]): DataSource => ({
	...source,
	snapshot: async () => {
		const snapshot = await source.snapshot();
		return { ...snapshot, entities: [...snapshot.entities, ...extra] };
	},
});

/** The mock source with `gates` waiting. */
export const withGates = (source: DataSource, gates: RunGate[]): DataSource =>
	withEntities(
		source,
		gates.map((each): Entity => ({ entity: "run_gate", ...each }))
	);

/** Your GitHub sign-in on devbox, which answers as you. */
export const SIGNED_IN: Entity = {
	entity: "credential",
	id: "cred-github-user",
	device: "dev-devbox",
	kind: { type: "github_user", login: "octo" },
	stored_at: NOW - 60 * MIN,
	problem: null,
};

/** The review devbox published once you approved the sample gate from the app, a minute ago. */
export const review = (over: Partial<RunReview> = {}): RunReview => ({
	id: gate().id,
	device: "dev-devbox",
	gate: gate(),
	answer: "approve",
	by: "octo",
	phone: null,
	at: NOW - MIN,
	progress: {
		state: "running",
		jobs: [
			{ name: "sign-macos", state: "succeeded" },
			{ name: "sign-fleet", state: "running" },
			{ name: "publish", state: "queued" },
		],
		job_count: 3,
		ended_at: null,
	},
	...over,
});
