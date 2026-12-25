// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A tour under way: which steps it takes, which one is up, and what moves
// it on. `follow` looks at the facts each time they change and goes to the
// first step you haven't done. A step you went back to stays until you
// press Next, since you did it already. None of this draws or acts.

import type { Agent, AgentId, Timestamp } from "../bindings";
import { actsDirectly } from "../dispatch/action";
import { dispatcherReach } from "../dispatch/reach";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

import { sampleEnd } from "./first";
import type { TourMark } from "./marks";
import { sampleAgents, type SampleProject, sampleTasks } from "./sample";
import type { TourButton, TourFacts, TourId, TourLook, TourStep } from "./tour";
import { tourOf } from "./tours";

/** A tour under way. */
export type TourRun = {
	readonly tour: TourId;
	/** The steps it takes, by their IDs. Those you didn't need are left out. */
	readonly steps: readonly string[];
	/** The step that's up. Past the last one it shows the tour's last card. */
	readonly at: number;
	/** Set on a step you went back to, which waits for Next. */
	readonly stays: boolean;
	/** Whether the first tour's agent asked you something. */
	readonly asked: boolean;
	/** The view and the time as the step came up. */
	readonly before: ViewState;
	readonly since: Timestamp;
	/** Why the last button didn't work, for the card to say. */
	readonly problem: string | null;
	/** Set while a button does its work. */
	readonly busy: boolean;
};

/** What the app knows, which `factsOf` fits to a run. */
export type TourWorld = {
	readonly view: ViewState;
	readonly now: Timestamp;
	readonly shows: (mark: TourMark) => boolean;
	readonly device: TourFacts["device"];
	/** The agent you're looking at. */
	readonly chosen: AgentId | null;
	readonly sample: SampleProject | null;
	readonly box: TourFacts["box"];
};

/** The agent the first tour started in the sample project, once it did. */
export const firstAgent = ({ view, device, sample }: TourWorld): Agent | undefined =>
	device !== null && sample ? sampleAgents(view, device, sample.path)[0] : undefined;

/** The facts a run's steps read. */
export const factsOf = (
	run: Pick<TourRun, "tour" | "asked" | "before" | "since"> | null,
	world: TourWorld,
	tour: TourId = run?.tour ?? "first"
): TourFacts => {
	const { view, now, shows, device, chosen, sample } = world;
	const agent = tour === "first" ? firstAgent(world) : chosen && view.tables.agent.get(chosen);
	return {
		view,
		before: run?.before ?? view,
		waited: run ? now - run.since : 0,
		shows,
		device,
		agent: agent || null,
		asked: run?.asked ?? false,
		sample,
		dispatcher: dispatcherOf(view),
		box: world.box,
	};
};

const dispatcherOf = (view: ViewState): TourFacts["dispatcher"] => {
	// Which login it runs as is the box's to say. Whether one can is enough here.
	const { device, dispatcher, off } = dispatcherReach(view, null);
	const agent = dispatcher?.agent ? view.tables.agent.get(dispatcher.agent) : undefined;
	return {
		agent: agent ?? null,
		plan: dispatcher?.plan ?? null,
		off,
		acts: device === null ? null : actsDirectly(view, device),
	};
};

const stepOf = (run: Pick<TourRun, "tour" | "steps" | "at">): TourStep | null => {
	const id = run.steps[run.at];
	return tourOf(run.tour).steps.find((step) => step.id === id) ?? null;
};

/** The step that's up, or null at the last card. */
export const currentStep = stepOf;

/**
 * Where the step is in its chapter: how many the chapter has, and how many
 * of them came before. A card between chapters is in none, so of 0.
 */
export const placeOf = (run: TourRun): { readonly at: number; readonly of: number } => {
	const step = stepOf(run);
	const chapter = step?.chapter ?? 1;
	if (!step || chapter === 0) return { at: 0, of: 0 };
	const { steps } = tourOf(run.tour);
	const own = run.steps.filter(
		(id) => (steps.find((one) => one.id === id)?.chapter ?? 1) === chapter
	);
	return { at: own.indexOf(step.id), of: own.length };
};

/** Why `tour` has nothing to show now, or null when it can start. */
export const tourBlocked = (tour: TourId, world: TourWorld): string | null =>
	tourOf(tour).blocked(factsOf(null, world, tour));

/** Starts a tour, without the steps it has no need of. */
export const beginTour = (tour: TourId, world: TourWorld): TourRun => {
	const start = {
		tour,
		at: 0,
		stays: false,
		asked: false,
		before: world.view,
		since: world.now,
		problem: null,
		busy: false,
	};
	const facts = factsOf(start, world);
	const steps = tourOf(tour)
		.steps.filter((step) => step.needed?.(facts) ?? true)
		.map((step) => step.id);
	return { ...start, steps };
};

/** The run at step `at`, with what the new step counts from. */
export const goTo = (run: TourRun, at: number, world: TourWorld, stays = false): TourRun => ({
	...run,
	at: Math.max(0, Math.min(at, run.steps.length)),
	stays,
	before: world.view,
	since: world.now,
	problem: null,
	busy: false,
});

/** The run once it took in what changed, which is the same run when nothing did. */
export const follow = (run: TourRun, world: TourWorld): TourRun => {
	let next = run;
	if (run.tour === "first" && !run.asked && firstAgent(world)?.activity.state === "needs_input")
		next = { ...next, asked: true };
	for (;;) {
		const step = stepOf(next);
		if (!step || next.stays || !step.done(factsOf(next, world))) return next;
		next = goTo(next, next.at + 1, world);
	}
};

/** One step back, which stays up until you go on. */
export const goBack = (run: TourRun, world: TourWorld): TourRun =>
	goTo(run, run.at - 1, world, true);

const close = (): TourButton => ({ act: "close", label: t("Done"), main: true });

/** What the card shows now: the step's, or the tour's last one. */
export const lookOf = (run: TourRun, world: TourWorld): TourLook => {
	const step = stepOf(run);
	if (!step) {
		if (run.tour === "first" && world.sample) {
			const { path } = world.sample;
			const { device, view } = world;
			const tasks = device !== null && sampleTasks(view, device, path).length > 0;
			return sampleEnd(path, tasks);
		}
		return { title: t("That's it"), say: tourOf(run.tour).end, buttons: [close()] };
	}
	const look = step.look(factsOf(run, world));
	if (!run.stays || look.buttons?.some(({ act }) => act === "next")) return look;
	return {
		...look,
		buttons: [...(look.buttons ?? []), { act: "next", label: t("Next") }],
	};
};
