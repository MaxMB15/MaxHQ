// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Every tour, for the lists that offer them: Settings, the command palette,
// and the links a guide section or the dispatcher's answer ends with. The
// ones after the first show one job each, on your own agents and devices,
// and make nothing up.

import { isAction } from "../actions/actions";
import type { AttentionId } from "../bindings";
import { t } from "../i18n";
import { deviceTasks } from "../tasks/place";
import { all, type ViewState } from "../view/replica";
import { needsYou } from "../view/select";

import { DISPATCHER_STEPS } from "./ask";
import { askedButtons } from "./asked";
import { firstTour } from "./first";
import type { Tour, TourFacts, TourId } from "./tour";

// The prompts that wait for an answer, not the actions you're asked to do.
const prompts = (view: ViewState): readonly AttentionId[] =>
	needsYou(view).flatMap(({ attention }) =>
		attention && !isAction(attention) ? [attention.id] : []
	);

const answered = ({ view, before }: TourFacts): boolean => {
	const waits = new Set(prompts(view));
	return prompts(before).some((id) => !waits.has(id));
};

const taskCount = (view: ViewState): number =>
	deviceTasks(view).reduce((sum, { tasks }) => sum + tasks.length, 0);

const dispatcher = (): Tour => ({
	id: "dispatcher",
	detail: t("Ask questions, run agents and plan tasks in plain words, from the box at the top."),
	terms: [t("Chat"), t("Question"), t("Request")],
	blocked: (facts) => facts.dispatcher.off,
	steps: DISPATCHER_STEPS,
	end: t("It's always at the top of the window, and its Chats keep what you asked."),
});

const startAgent = (): Tour => ({
	id: "start-agent",
	detail: t("Pick where it works and give it a task."),
	terms: [t("New agent"), t("Project")],
	blocked: () => null,
	steps: [
		{
			id: "open",
			look: () => ({
				title: t("Open New agent"),
				say: t("Every agent starts from this button."),
				mark: "new-agent",
				key: "new-agent",
			}),
			done: ({ shows }) => shows("start-agent"),
			at: "projects",
		},
		{
			id: "task",
			look: () => ({
				title: t("Give it a task"),
				say: t(
					"Pick the project and the agent above, write what it should do, then press Start agent."
				),
				note: t("Mode says what it may do without asking you."),
				mark: "start-agent",
				press: "start",
				key: "start-agent",
			}),
			done: ({ view, before }) =>
				all(view, "agent").some(
					(agent) =>
						agent.parent === null &&
						agent.control === "held" &&
						!agent.origin &&
						!before.tables.agent.has(agent.id)
				),
			at: "new-agent",
		},
	],
	end: t("The agent's conversation is open. You can close it and it goes on working."),
});

const answer = (): Tour => ({
	id: "answer",
	detail: t("Find the agents that wait on you, and allow or deny what they ask."),
	terms: [t("Approve"), t("Allow"), t("Permission"), t("Needs you")],
	blocked: ({ view }) =>
		prompts(view).length === 0
			? t("No agent waits for an answer now. Come back when one does.")
			: null,
	steps: [
		{
			id: "find",
			look: () => ({
				title: t("Open the one that waits"),
				say: t("The sidebar lists the agents that wait on you, the longest waiting first."),
				mark: "needs-you",
				key: "next-waiting",
			}),
			done: ({ shows }) => shows("answer"),
			at: "projects",
		},
		{
			id: "answer",
			look: ({ view, agent }) => {
				const buttons = askedButtons(view, agent);
				return {
					title: t("Read it, then answer"),
					say: buttons
						? t(
								"{{yes}} lets it do just this. {{no}} can say why, or what to do instead.",
								buttons
							)
						: t("Pick an answer, or type your own."),
					mark: "answer",
					key: "answer",
				};
			},
			done: answered,
			at: "waiting",
		},
	],
	end: t("The agent goes on with your answer."),
});

const commit = (): Tour => ({
	id: "commit",
	detail: t("Read what an agent changed, then commit the files you want."),
	terms: [t("Diff"), t("Changes"), t("Git")],
	blocked: ({ agent, shows }) =>
		agent && (shows("changes") || shows("changes-pane"))
			? null
			: t("Open an agent that changed files first. Its header then shows how many."),
	steps: [
		{
			id: "open",
			look: () => ({
				title: t("Open its changes"),
				say: t("The agent's header counts the files it changed."),
				mark: "changes",
				key: "changes",
			}),
			done: ({ shows }) => shows("changes-pane"),
			at: "agent",
		},
		{
			id: "read",
			look: () => ({
				title: t("Read them, then press Commit"),
				say: t("Click a line to write a comment for the agent."),
				mark: "commit",
			}),
			done: ({ shows }) => shows("commit-form"),
			at: "changes",
		},
		{
			id: "commit",
			look: () => ({
				title: t("Pick the files and say what changed"),
				say: t("Untick a file to leave it out, write the message, then commit."),
				mark: "commit-form",
			}),
			done: ({ shows }) => !shows("commit-form"),
			at: "changes",
		},
	],
	end: t("Push and Open PR sit beside Commit once there's something to push."),
});

const model = (): Tour => ({
	id: "model",
	detail: t("Pick another model, also while the agent works."),
	terms: [t("Model"), t("Queue"), t("Switch")],
	// The composer folds away its list while the agent waits for you in a low pane.
	blocked: ({ agent, shows }) =>
		agent?.control === "held" && (shows("model") || agent.activity.state === "needs_input")
			? null
			: t("Open an agent MaxHQ runs first."),
	steps: [
		{
			id: "open",
			look: () => ({
				title: t("Open the list of models"),
				say: t("The model it runs is under the message box."),
				mark: "model",
			}),
			done: ({ shows }) => shows("model-menu"),
			at: "composer",
		},
		{
			id: "pick",
			look: () => ({
				title: t("Pick one"),
				say: t("An agent that works finishes its turn on the model it has now."),
				mark: "model-menu",
			}),
			done: ({ shows }) => !shows("model-menu"),
			at: "composer",
		},
	],
	end: t("The agent's next message runs on the model you picked."),
});

const connectDevice = (): Tour => ({
	id: "device",
	detail: t("Run agents on another computer or a server, over SSH."),
	terms: [t("Server"), t("SSH"), t("Add device")],
	blocked: () => null,
	steps: [
		{
			id: "open",
			look: () => ({
				title: t("Press Add device"),
				say: t("Your devices are listed here, each with its connection."),
				mark: "add-device",
			}),
			done: ({ shows }) => shows("add-device-form"),
			at: { link: "maxhq://view/devices" },
		},
		{
			id: "add",
			look: () => ({
				title: t("Pick the device"),
				say: t(
					"Pick one from the list or type its SSH address. MaxHQ shows its key before it installs anything there."
				),
				mark: "add-device-form",
			}),
			done: ({ view, before }) =>
				all(view, "device_link").some(({ id }) => !before.tables.device_link.has(id)),
			at: { link: "maxhq://view/devices" },
		},
	],
	end: t("New agent can start agents on it now."),
});

const pairPhone = (): Tour => ({
	id: "phone",
	detail: t("Answer agents and start them from an iPhone or an Android phone."),
	terms: [t("iPhone"), t("Android"), t("QR code")],
	blocked: () => null,
	steps: [
		{
			id: "code",
			look: () => ({
				title: t("Show the code"),
				say: t("Install MaxHQ on the phone first. Then have this computer show a code."),
				mark: "pair-phone",
			}),
			done: ({ shows }) => shows("pair-code"),
			at: { link: "maxhq://settings/phones" },
		},
		{
			id: "scan",
			look: () => ({
				title: t("Scan it with the phone"),
				say: t("Open MaxHQ on the phone and point it at the code."),
				mark: "pair-code",
			}),
			done: ({ view, before }) => view.tables.phone.size > before.tables.phone.size,
			at: { link: "maxhq://settings/phones" },
		},
	],
	end: t("The phone gets a push when an agent needs you."),
});

const scheduleTask = (): Tour => ({
	id: "task",
	detail: t("Have a prompt sent on a timer, such as every weekday at nine."),
	terms: [t("Automation"), t("Timer"), t("Cron")],
	blocked: ({ view }) =>
		deviceTasks(view).length === 0 ? t("No connected device runs scheduled tasks.") : null,
	steps: [
		{
			id: "open",
			look: () => ({
				title: t("Press New task"),
				say: t("Each device keeps its own tasks and runs them while it's on."),
				mark: "new-task",
			}),
			done: ({ shows }) => shows("task-form"),
			at: { link: "maxhq://settings/scheduled-tasks" },
		},
		{
			id: "write",
			look: () => ({
				title: t("Say what and when"),
				say: t("Write the prompt, pick when it runs and which agent gets it, then save."),
				mark: "task-form",
			}),
			done: ({ view, before }) => taskCount(view) > taskCount(before),
			at: { link: "maxhq://settings/scheduled-tasks" },
		},
	],
	end: t("Run now, in the task's row, tries it right away."),
});

const MAKE: Readonly<Record<TourId, () => Tour>> = {
	first: firstTour,
	dispatcher,
	"start-agent": startAgent,
	answer,
	commit,
	model,
	device: connectDevice,
	phone: pairPhone,
	task: scheduleTask,
};

/** A tour, in the app's language. */
export const tourOf = (id: TourId): Tour => MAKE[id]();
