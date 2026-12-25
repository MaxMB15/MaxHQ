// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The first tour: make a sample project, start a real agent in it, answer
// what it asks and look at what it changed. Then, if you like, the same by
// asking the dispatcher, in ask.ts. The agent is real, so it can take a
// minute, finish without asking, be signed out or fail, and each of those
// has words and a way on.

import type { Agent, ModelChoice } from "../bindings";
import { t } from "../i18n";
import { loggedOut } from "../settings/cli-sign-in";
import { ASK_STEPS } from "./ask";
import { askedButtons } from "./asked";
import { SAMPLE_NAME, sampleModel } from "./sample";
import { canStart } from "./setup";
import type { Tour, TourButton, TourFacts, TourLook, TourStep } from "./tour";

// How long the last step gives the app to read what changed.
const READ_MS = 5000;

const next = (label = t("Next")): TourButton => ({ act: "next", label, main: true });
const finish = (): TourButton => ({ act: "finish", label: t("Finish here") });

/** Where the agent's turn is, as the tour tells it. */
type Turn = "working" | "asks" | "ended" | "limit" | "stopped" | "gone";

const turnOf = (agent: Agent | null): Turn => {
	switch (agent?.activity.state) {
		case undefined:
			return "gone";
		case "needs_input":
			return "asks";
		case "waiting_for_limit_reset":
			return "limit";
		case "error":
		case "paused":
		case "not_accessible":
			return "stopped";
		case "done_unread":
		case "idle":
		case "idle_cache_warm":
			return "ended";
		case "starting":
		case "busy":
		case "busy_in_subagents":
		case "waiting":
			return "working";
	}
};

// Which model the task runs on, since that's what it costs. A login lists
// its models once its CLI ran an agent here, so on the first day none do.
const modelLine = (model: ModelChoice | null): string =>
	model
		? t("It runs on {{model}}, one of the small models.", { model: model.label })
		: t("Your login lists no small model yet, so it runs on the CLI's default one.");

const signedOut = ({ view, agent }: TourFacts): boolean => {
	const account = agent?.account ? view.tables.account.get(agent.account) : undefined;
	return account !== undefined && loggedOut(account);
};

const stoppedLook = (facts: TourFacts): TourLook => {
	const activity = facts.agent?.activity;
	if (signedOut(facts))
		return {
			title: t("It's signed out"),
			say: t("The agent couldn't use its login. Sign in, then try again."),
			buttons: [
				finish(),
				{ act: "try-again", label: t("Try again") },
				{ act: "sign-in", label: t("Sign in"), main: true },
			],
		};
	return {
		title: t("It stopped"),
		say:
			activity?.state === "error"
				? t("The agent stopped: {{reason}}.", { reason: activity.reason })
				: t("The agent stopped before it was done."),
		buttons: [finish(), { act: "try-again", label: t("Try again"), main: true }],
	};
};

const answerLook = (facts: TourFacts): TourLook => {
	switch (turnOf(facts.agent)) {
		case "asks": {
			const buttons = askedButtons(facts.view, facts.agent);
			return {
				title: t("Answer what it asks"),
				...(buttons
					? {
							say: t(
								"It stopped to ask you first. Read what it wants, then press {{yes}}.",
								buttons
							),
							note: t("{{no}} is fine too. It then leaves the file alone.", buttons),
						}
					: { say: t("It has a question first. Pick an answer, or type your own.") }),
				mark: "answer",
				key: "answer",
			};
		}
		case "working":
			return {
				title: t("It's working"),
				say: facts.asked
					? t("It goes on with your answer.")
					: t("It reads the page first, and asks before it changes it."),
				note: t("This can take a minute. The sidebar says when an agent needs you."),
				waits: true,
				buttons: [{ act: "finish", label: t("Go on without it") }],
			};
		case "limit":
			return {
				title: t("Its login is at its limit"),
				say: t(
					"The agent goes on once the limit resets. The usage meter at the top says when."
				),
				buttons: [finish()],
			};
		case "ended":
			return {
				title: t("It didn't ask this time"),
				say: t(
					"It finished on its own. When an agent does ask, the question shows here, and the sidebar lists it under Needs you."
				),
				buttons: [next()],
			};
		case "stopped":
		case "gone":
			return stoppedLook(facts);
	}
};

const changesLook = (facts: TourFacts): TourLook => {
	const title = t("See what it changed");
	if (facts.shows("changes"))
		return {
			title,
			say: t("One file changed. Click it to see the lines."),
			mark: "changes",
			key: "changes",
		};
	if (facts.sample?.git === false)
		return {
			title,
			say: t(
				"The edit shows in the conversation, line by line. The Changes view needs git, which this computer doesn't have."
			),
			buttons: [next()],
		};
	if (facts.waited < READ_MS)
		return { title, say: t("Looking at what it changed."), waits: true, buttons: [next()] };
	return {
		title: t("It changed nothing"),
		say: t("The page is as it was. The agent's answer says why."),
		buttons: [next()],
	};
};

const STEPS: readonly TourStep[] = [
	{
		id: "ready",
		needed: ({ view, device }) => !canStart(view, device),
		look: () => ({
			title: t("Get one agent ready"),
			say: t("Install Claude Code, Codex or Cursor here, or sign in to one."),
			note: t("One is enough. You need a plan with that vendor."),
			mark: "agent-setup",
		}),
		done: ({ view, device }) => canStart(view, device),
		// Where the first screen doesn't show, Settings has the same sign-ins.
		at: { link: "maxhq://settings/accounts" },
	},
	{
		id: "project",
		needed: ({ sample }) => sample === null,
		look: () => ({
			title: t("Make a sample project"),
			say: t("MaxHQ makes the folder {{folder}} with one small web page in it.", {
				folder: `~/${SAMPLE_NAME}`,
			}),
			note: t("You can take it away again at the end."),
			near: "agent-setup",
			buttons: [{ act: "make-sample", label: t("Make it"), main: true }],
		}),
		done: ({ sample }) => sample !== null,
		at: "projects",
	},
	{
		id: "open",
		look: () => ({
			title: t("Open New agent"),
			say: t("Every agent starts from this button."),
			mark: "new-agent",
			key: "new-agent",
		}),
		done: ({ shows, agent }) => agent !== null || shows("start-agent"),
		at: "projects",
	},
	{
		id: "task",
		look: ({ view, device }) => ({
			title: t("Give it the task"),
			say: t("The message is filled in. Read it, then press Start agent."),
			note: [
				t("It starts in Ask first, so it asks you before it changes a file."),
				modelLine(device === null ? null : sampleModel(view, device)),
			].join(" "),
			mark: "start-agent",
			press: "start",
			key: "start-agent",
		}),
		done: ({ agent }) => agent !== null,
		at: "new-agent",
	},
	{
		id: "answer",
		look: answerLook,
		// One that finished without asking stays up until you read that.
		done: ({ agent, asked }) => asked && turnOf(agent) === "ended",
		at: "agent",
	},
	{
		id: "changes",
		look: changesLook,
		done: ({ shows }) => shows("changes-pane"),
		at: "agent",
	},
	...ASK_STEPS,
];

/** The first tour. */
export const firstTour = (): Tour => ({
	id: "first",
	detail: t(
		"Starts a real agent in a small sample project. It takes about two minutes and uses a little of your plan."
	),
	terms: [t("Tour"), t("Tutorial"), t("Getting started"), t("Help")],
	blocked: () => null,
	steps: STEPS,
	end: t(
		"Do it by hand or ask the dispatcher. Your agents work, ask when they have to, and you look at what changed."
	),
});

/**
 * What the first tour's last card shows while there's a sample project to
 * decide about, and whether a scheduled task goes with it.
 */
export const sampleEnd = (path: string, tasks: boolean): TourLook => ({
	title: t("That's the whole loop"),
	say: firstTour().end,
	note: tasks
		? t(
				"Take the sample project {{path}}, its agent and its scheduled task away, or keep them? Either way MaxHQ stops the agent and the task won't run.",
				{ path }
			)
		: t(
				"Take the sample project {{path}} and its agent away, or keep them? MaxHQ stops the agent either way.",
				{ path }
			),
	buttons: [
		{ act: "keep-sample", label: t("Keep them") },
		{ act: "remove-sample", label: t("Move to Trash"), main: true },
	],
});
