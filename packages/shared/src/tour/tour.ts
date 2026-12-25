// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a tour is made of. A tour is a list of steps, and each step is one
// thing you do in the app itself: it says what, names the control to light
// up, and is over once the app shows you did it. Steps only read facts, so
// a real agent that takes a minute, doesn't ask or fails gives a step other
// words, not a dead end. Each app fills in the facts, draws the step and
// runs its buttons.

import type { Agent, DeviceId, Plan } from "../bindings";
import type { ViewState } from "../view/replica";

import type { TourMark } from "./marks";
import type { SampleProject } from "./sample";

/** Every tour: the first one, then the ones that show one job each. */
export const TOUR_IDS = [
	"first",
	"dispatcher",
	"start-agent",
	"answer",
	"commit",
	"model",
	"device",
	"phone",
	"task",
] as const;

export type TourId = (typeof TOUR_IDS)[number];

/** What each is called, in English, as its key. The guide's map names their links by it. */
export const TOUR_TITLE: Readonly<Record<TourId, string>> = {
	first: "Your first agent",
	dispatcher: "Ask the dispatcher",
	"start-agent": "Start an agent",
	answer: "Answer an approval",
	commit: "Review and commit",
	model: "Change an agent's model",
	device: "Connect a device",
	phone: "Pair a phone",
	task: "Schedule a task",
};

/** What the steps read. */
export type TourFacts = {
	readonly view: ViewState;
	/** The view as the step began, to tell what you did since. */
	readonly before: ViewState;
	/** How long the step has been up, in milliseconds. */
	readonly waited: number;
	/** Whether a control is on screen now. */
	readonly shows: (mark: TourMark) => boolean;
	/** The device the app runs on, once it's known. */
	readonly device: DeviceId | null;
	/** The agent it's about: the one the first tour started, or the one you look at. */
	readonly agent: Agent | null;
	/** Whether that agent asked you something since the tour began. */
	readonly asked: boolean;
	/** The sample project, once it's made. */
	readonly sample: SampleProject | null;
	readonly dispatcher: {
		/** The agent of its conversation now. */
		readonly agent: Agent | null;
		/** The plan it waits for your yes on. */
		readonly plan: Plan | null;
		/** Why it can't take a request, or null when it can. */
		readonly off: string | null;
		/** Whether it does what you asked at once, or null on a device too old to. */
		readonly acts: boolean | null;
	};
	/** What's in the dispatcher's box: words you haven't sent, some on their way, or neither. */
	readonly box: "draft" | "sending" | "empty";
};

/** What a step's button does. Each app runs them. */
export type TourAct =
	/** Goes to the next step. */
	| "next"
	/** Ends the tour here, at its last card. */
	| "finish"
	/** Makes the sample project. */
	| "make-sample"
	/** Signs the agent's login in again. */
	| "sign-in"
	/** Starts the sample project's agent over. */
	| "try-again"
	/** Deletes the sample project and its agent. */
	| "remove-sample"
	/** Keeps the sample project, and stops its agent. */
	| "keep-sample"
	/** Closes the last card. */
	| "close";

export type TourButton = {
	readonly act: TourAct;
	readonly label: string;
	/** The one to press, when there is one. */
	readonly main?: boolean;
};

/** A key that does the step too, which the app names in its own words. */
export type TourKey = "new-agent" | "start-agent" | "answer" | "changes" | "next-waiting";

/** What a step's card shows now. */
export type TourLook = {
	readonly title: string;
	readonly say: string;
	/** A quieter line under it. */
	readonly note?: string;
	/** The control to light up. None while there's nothing to press. */
	readonly mark?: TourMark;
	/** The button in it to press, when the lit part holds more than that. */
	readonly press?: TourMark;
	/** What the card sits beside while nothing is lit. */
	readonly near?: TourMark;
	/** Where that control is, when it isn't where the step's own is. */
	readonly at?: TourPlace;
	readonly key?: TourKey;
	/** Whether it waits for the agent and not for you. */
	readonly waits?: boolean;
	readonly buttons?: readonly TourButton[];
	/** Requests to pick from, which go in the dispatcher's box. */
	readonly examples?: readonly string[];
};

/** Where a step's control is, for when it isn't on screen. */
export type TourPlace =
	/** The first screen, or the sidebar under Projects. */
	| "projects"
	| "new-agent"
	/** The agent the tour is about. */
	| "agent"
	/** Its message box, with what's in and under it. */
	| "composer"
	/** The next agent that waits on you. */
	| "waiting"
	/** The changes of the agent the tour is about. */
	| "changes"
	/** The dispatcher's box, ready to type in. */
	| "dispatcher"
	/** A view one of the app's own links opens. */
	| { readonly link: string };

export type TourStep = {
	readonly id: string;
	/**
	 * The chapter it's in, 1 when left out. Each counts its own steps. 0 is
	 * for a card between chapters, which counts in none.
	 */
	readonly chapter?: number;
	/** What to bring into view as the step comes up, behind the control it's about. */
	readonly behind?: TourPlace;
	/** What the dispatcher's box holds as the step comes up, in a chat of its own when `fresh`. */
	readonly fill?: (facts: TourFacts) => { readonly text: string; readonly fresh?: boolean };
	/** Says no when the tour can leave it out, as it begins. */
	readonly needed?: (facts: TourFacts) => boolean;
	readonly look: (facts: TourFacts) => TourLook;
	/** Whether you did it. */
	readonly done: (facts: TourFacts) => boolean;
	readonly at: TourPlace;
};

export type Tour = {
	readonly id: TourId;
	/** One sentence on what it shows. */
	readonly detail: string;
	/** Other words to find it by. */
	readonly terms: readonly string[];
	/** Why there's nothing to show it on now, or null when there is. */
	readonly blocked: (facts: TourFacts) => string | null;
	readonly steps: readonly TourStep[];
	/** What its last card says. */
	readonly end: string;
};
