// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Runs that wait on your review, such as a release held at its signing
// step: which are open, and what each one's card says. The device that
// watches publishes one gate for each environment a run waits on, and
// drops it once the run moves on, so a gate here is open. The card's link
// opens the run on the forge; Approve and Reject, in `answer`, answer it
// from MaxHQ where the device can.

import { t } from "../i18n";

import type { Project, RunGate, RunGateId, Timestamp } from "../bindings";
import { repoOf, sameRepo } from "../forge/forges";
import { formatDuration, listInWords } from "../status/format";
import { all, type ViewState } from "../view/replica";
import { deviceName } from "../view/select";

/** How long a gate may wait before its card says the run's builds may be gone: a week. */
export const BUILDS_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** How many jobs a card names before it counts the rest. */
export const JOBS_SHOWN = 3;

/** What tells two devices' gates apart from the same gate: the run's environment. */
const gateKey = (gate: RunGate): string =>
	[
		gate.host.toLowerCase(),
		gate.repo.toLowerCase(),
		gate.run.id,
		gate.run.attempt,
		gate.environment,
	].join("\u0000");

/**
 * The gates that wait, oldest first. Two devices that both watch find the
 * same gates, so each shows once.
 */
export const openRunGates = (view: ViewState): RunGate[] => {
	const seen = new Set<string>();
	return all(view, "run_gate")
		.sort((a, b) => a.since - b.since || a.id.localeCompare(b.id))
		.filter((gate) => {
			const key = gateKey(gate);
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
};

/** The open gate with this ID, if it's still open. */
export const openRunGate = (view: ViewState, id: RunGateId | string): RunGate | undefined =>
	view.tables.run_gate.get(id);

/** The project whose repository a gate's run is in, if one is. */
export const gateProject = (view: ViewState, gate: RunGate): Project | undefined =>
	all(view, "project").find((project) => {
		const repo = repoOf(project.repo);
		return (
			repo !== null &&
			repo.host.toLowerCase() === gate.host.toLowerCase() &&
			sameRepo(repo.path, gate.repo)
		);
	});

/** What a card says, laid out. */
export type RunGateCard = {
	readonly id: RunGateId;
	/** The device that watches, which found it. */
	readonly device: string;
	readonly deviceName: string;
	/** Such as "MaxHQ v0.1.12 waits for macos-signing". */
	readonly title: string;
	/** What waits, such as "MaxHQ v0.1.12": the project or repo, and the branch or tag. */
	readonly what: string;
	/** The repository, as "owner/name". */
	readonly repo: string;
	/** The project the repository belongs to, if one does. */
	readonly project: string | null;
	/** The workflow's name, such as "Release". */
	readonly workflow: string;
	/** The workflow's file name, such as "release.yml", when the forge says. */
	readonly file: string | null;
	/** Such as "Run #58", or "Run #58, attempt 2". */
	readonly run: string;
	/** Such as "Started by octo", when the forge says who. */
	readonly startedBy: string | null;
	/** The branch or tag, such as "v0.1.12". */
	readonly ref: string | null;
	/** The commit, short. */
	readonly sha: string;
	/** The run's title, often its commit's first line. */
	readonly commitTitle: string;
	/** The environment it waits on. */
	readonly environment: string;
	/** Who may review it, in words, such as "octo" or "octo and release". */
	readonly reviewers: string;
	/** The jobs it names, at most JOBS_SHOWN. */
	readonly jobs: readonly string[];
	/** How many jobs wait past those it names. */
	readonly moreJobs: number;
	/** How many jobs wait in all. */
	readonly jobCount: number;
	/** The jobs in words, such as "6 jobs", for a row. */
	readonly jobsText: string;
	/** How long it has waited, such as "6 h 12 min". */
	readonly waited: string;
	readonly since: Timestamp;
	/** Where you review it on the forge. */
	readonly url: string;
	/** Why you can't review it, or that its builds may be gone, if either. */
	readonly note: string | null;
};

/** The last part of a path, such as "release.yml". */
const fileName = (path: string | null): string | null =>
	path ? (path.split("/").pop() ?? path) : null;

/** A gate's card, as it reads at `now`. */
export const runGateCard = (view: ViewState, gate: RunGate, now: Timestamp): RunGateCard => {
	const project = gateProject(view, gate)?.name ?? null;
	const name = project ?? gate.repo.split("/").pop() ?? gate.repo;
	const ref = gate.run.ref_name?.trim() || null;
	const what = ref ? t("{{name}} {{ref}}", { name, ref }) : name;
	const actor = gate.run.actor?.trim() || null;
	const reviewers = listInWords(gate.reviewers);
	const waitedMs = Math.max(0, now - gate.since);
	const jobs = gate.jobs.slice(0, JOBS_SHOWN);
	const note = !gate.you_may_review
		? reviewers
			? t("GitHub doesn't let you review this run, so someone else has to: {{reviewers}}.", {
					reviewers,
				})
			: t("GitHub doesn't let you review this run, so someone else has to.")
		: waitedMs > BUILDS_KEPT_MS
			? t(
					"It has waited over a week, so its builds may be gone. Check the run before you approve it."
				)
			: null;
	return {
		id: gate.id,
		device: gate.device,
		deviceName: deviceName(view, gate.device),
		title: t("{{what}} waits for {{environment}}", { what, environment: gate.environment }),
		what,
		repo: gate.repo,
		project,
		workflow: gate.run.workflow || t("Workflow"),
		file: fileName(gate.run.path),
		run:
			gate.run.attempt > 1
				? t("Run #{{number}}, attempt {{attempt}}", {
						number: gate.run.number,
						attempt: gate.run.attempt,
					})
				: t("Run #{{number}}", { number: gate.run.number }),
		startedBy: actor ? t("Started by {{actor}}", { actor }) : null,
		ref,
		sha: gate.run.sha.slice(0, 7),
		commitTitle: gate.run.title,
		environment: gate.environment,
		reviewers,
		jobs,
		moreJobs: Math.max(0, gate.job_count - jobs.length),
		jobCount: gate.job_count,
		jobsText: t("{{count, number}} job", { count: gate.job_count }),
		waited: formatDuration(waitedMs),
		since: gate.since,
		url: gate.url,
		note,
	};
};

/** The button that opens the run on GitHub, where you review it. */
export const reviewOnForgeLabel = (): string => t("Review on GitHub");
