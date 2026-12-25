// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The steps in which you ask the dispatcher: the first tour's second
// chapter, on the same sample project, and the tour that shows it alone.
// Each fills in what to send. The dispatcher is an agent too, so it can
// act at once or show a plan first, ask back, say no or be at its limit,
// and whichever it does the card says so and has Next.

import type { Agent } from "../bindings";
import { t } from "../i18n";
import { isWorking } from "../dispatch/conversation";
import { triggerLine } from "../tasks/format";
import { all } from "../view/replica";

import { SAMPLE_PAGE, sampleName, sampleTasks } from "./sample";
import type { TourButton, TourFacts, TourLook, TourStep } from "./tour";

/** Where a request to the dispatcher is, since the step came up. */
type Asked = "unsent" | "working" | "plan" | "asks" | "limit" | "stopped" | "answered";

// Whether an agent did anything since the step came up.
const moved = (agent: Agent | null, { before }: TourFacts): boolean =>
	agent !== null &&
	agent.last_activity_at !== before.tables.agent.get(agent.id)?.last_activity_at;

const askedOf = (facts: TourFacts): Asked => {
	const { box, before, device } = facts;
	const { agent, plan } = facts.dispatcher;
	if (box === "sending") return "working";
	if (box === "draft") return "unsent";
	const old = device === null ? null : before.tables.dispatcher.get(device)?.plan;
	if (plan && plan.id !== old?.id) return "plan";
	if (!agent || !moved(agent, facts)) return "unsent";
	if (isWorking(agent)) return "working";
	switch (agent.activity.state) {
		case "needs_input":
			return "asks";
		case "waiting_for_limit_reset":
			return "limit";
		case "error":
		case "paused":
		case "not_accessible":
			return "stopped";
		default:
			return "answered";
	}
};

const next = (main: boolean): TourButton => ({ act: "next", label: t("Next"), main });

/** What a step says while it isn't clear yet what came of it, or null once it is. */
const underWay = (facts: TourFacts, unsent: TourLook): TourLook | null => {
	switch (askedOf(facts)) {
		case "unsent":
			return { mark: "dispatcher", ...unsent, buttons: [next(false)] };
		case "working":
			return {
				title: t("It's working on it"),
				say: t("The dispatcher looks things up first. This can take a minute."),
				waits: true,
				buttons: [next(false)],
			};
		case "plan":
			return {
				title: t("It shows its plan first"),
				say: t("Nothing happens until you confirm it. Read it, then press Confirm."),
				mark: "plan",
				press: "confirm",
				buttons: [next(false)],
			};
		case "asks":
			return {
				title: t("It asks you something first"),
				say: t("Answer it under the box, or go on without it."),
				mark: "dispatcher",
				buttons: [next(false)],
			};
		case "limit":
			return {
				title: t("The dispatcher is at its limit"),
				say: t(
					"It runs on your Claude or Codex plan, and answers again once the limit resets."
				),
				buttons: [next(true)],
			};
		case "stopped":
			return {
				title: t("It couldn't answer"),
				say: t("Its chat says why. You can send it again, or go on."),
				mark: "dispatcher",
				buttons: [next(true)],
			};
		case "answered":
			return null;
	}
};

// Why it did something without a plan, for when it did.
const atOnce = ({ dispatcher }: TourFacts): string | undefined =>
	dispatcher.acts === true
		? t(
				"It did this at once, as you asked for exactly this. With Act directly off, in Settings, it shows a plan first."
			)
		: undefined;

const askLook = (facts: TourFacts): TourLook =>
	underWay(facts, {
		title: t("Ask it something"),
		say: t("Your question is in the box. Press Enter to send it."),
		note: t("It reads your agents and answers in a chat of its own."),
	}) ?? {
		title: t("That's a small chat"),
		say: t(
			"Ask it anything about your agents, your projects or MaxHQ. Chats, over the answer, keeps every one."
		),
		mark: "dispatcher",
		buttons: [next(true)],
	};

const tellLook = (facts: TourFacts): TourLook => {
	const { agent } = facts;
	// Once the message is there, what your agent does is what counts.
	if (moved(agent, facts) && facts.dispatcher.plan === null) {
		const asks = agent?.activity.state === "needs_input";
		return {
			title: t("Your agent has it"),
			say: asks
				? t("It asks before it edits, as before. Allow it, or go on.")
				: t("The dispatcher passed it on, and your agent works on it in its own pane."),
			note: atOnce(facts),
			...(asks ? ({ mark: "answer", at: "agent" } as const) : {}),
			buttons: [next(true)],
		};
	}
	return (
		underWay(facts, {
			title: t("Have it run your agent"),
			say: t("It can start, message and stop agents for you. Press Enter to send this one."),
		}) ?? {
			title: t("It didn't pass it on"),
			say: t("Its answer says why. Ask again in your own words, or go on."),
			mark: "dispatcher",
			buttons: [next(true)],
		}
	);
};

const planLook = (facts: TourFacts): TourLook => {
	const { view, before, device, sample } = facts;
	const old = new Set(
		device && sample ? sampleTasks(before, device, sample.path).map(({ id }) => id) : []
	);
	const task =
		device && sample
			? sampleTasks(view, device, sample.path).find(({ id }) => !old.has(id))
			: undefined;
	if (task)
		return {
			title: t("It's scheduled"),
			say: t("{{task}}, {{when}}. It's under Scheduled tasks in Settings.", {
				task: task.name,
				when: triggerLine(task.trigger),
			}),
			note: atOnce(facts),
			buttons: [next(true)],
		};
	return (
		underWay(facts, {
			title: t("Have it plan ahead"),
			say: t("This makes a scheduled task. Press Enter to send it."),
			note: t("At the end you can take the task away again."),
		}) ?? {
			title: t("It made no task"),
			say: t("Its answer says why. Ask again in your own words, or go on."),
			mark: "dispatcher",
			buttons: [next(true)],
		}
	);
};

// Without a dispatcher, as with a Cursor plan alone, the chapter is left out.
const off = ({ dispatcher }: TourFacts): boolean => dispatcher.off !== null;

/** The first tour's second chapter, which starts with whether you want it. */
export const ASK_STEPS: readonly TourStep[] = [
	{
		id: "quick",
		chapter: 0,
		look: () => ({
			title: t("Now the quick way"),
			say: t(
				"You did all of that by hand. You can also just ask the dispatcher, the box at the top: it answers questions, runs your agents and plans tasks."
			),
			note: t("About one more minute, and a little more of your plan."),
			mark: "dispatcher",
			buttons: [
				{ act: "finish", label: t("Finish here") },
				{ act: "next", label: t("Show me"), main: true },
			],
		}),
		done: off,
		at: "dispatcher",
	},
	{
		id: "ask",
		chapter: 2,
		// Its conversation, so you see it work once the dispatcher writes to it.
		behind: "agent",
		fill: ({ sample }) => ({
			text: t("What did my agent in {{project}} just change?", {
				project: sampleName(sample),
			}),
			fresh: true,
		}),
		look: askLook,
		done: off,
		at: "dispatcher",
	},
	{
		id: "tell",
		chapter: 2,
		fill: ({ sample }) => ({
			text: t(
				'Tell my agent in {{project}} to add a footer to {{page}} that says "Made with MaxHQ".',
				{ project: sampleName(sample), page: SAMPLE_PAGE }
			),
		}),
		look: tellLook,
		done: off,
		at: "dispatcher",
	},
	{
		id: "schedule",
		chapter: 2,
		fill: ({ sample }) => ({
			text: t(
				"Every Monday at 9:00, have my agent in {{project}} check {{page}} for typos.",
				{ project: sampleName(sample), page: SAMPLE_PAGE }
			),
		}),
		look: planLook,
		done: off,
		at: "dispatcher",
	},
];

// A project to name in an example: the one you're in, else the first.
const someProject = ({ view, agent }: TourFacts): string | null => {
	const own = agent && view.tables.workspace.get(agent.workspace)?.project;
	const projects = all(view, "project");
	return (projects.find(({ id }) => id === own) ?? projects[0])?.name ?? null;
};

const examples = (facts: TourFacts): string[] => {
	const project = someProject(facts);
	return [
		t("Which of my agents need me?"),
		...(project === null
			? [t("What can you do for me?")]
			: [
					t("Start an agent in {{project}} to look for failing tests.", { project }),
					t("Every weekday at 9:00, sum up what changed in {{project}}.", { project }),
				]),
	];
};

/** The steps that show the dispatcher alone, on whatever you ask it. */
export const DISPATCHER_STEPS: readonly TourStep[] = [
	{
		id: "write",
		look: (facts) => ({
			title: t("Say what you want"),
			say: t(
				"Write it in plain words and press Enter. Or take one of these, and change it as you like:"
			),
			examples: examples(facts),
			mark: "dispatcher",
		}),
		done: (facts) => askedOf(facts) !== "unsent",
		at: "dispatcher",
	},
	{
		id: "read",
		look: (facts) =>
			// An empty box here means the request went, even if the answer came
			// before this step did.
			(facts.box === "empty" && askedOf(facts) === "unsent"
				? null
				: underWay(facts, {
						title: t("Send it when you're ready"),
						say: t("Press Enter in the box."),
					})) ?? {
				title: t("Read its answer"),
				say: t(
					"What it did shows as a card, with Undo where it can. Write again to go on, or start a new conversation."
				),
				mark: "dispatcher",
				buttons: [next(true)],
			},
		done: () => false,
		at: "dispatcher",
	},
];
