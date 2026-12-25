// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { type Entity, FRESH_SESSIONS_SINCE, TASK_ONCE_SINCE } from "../bindings";
import { mockTasks } from "../data/mock-tasks";
import { DEVBOX, MAC, mockEntities } from "../data/mock-view";
import { NOW } from "../test/build";
import { applySnapshot } from "../view/replica";
import { emptyDraft, taskToDraft } from "./draft";
import {
	agentOptions,
	alwaysOn,
	checkFolder,
	defaultHome,
	deviceTasks,
	draftHome,
	freshBlock,
	githubRepos,
	gitlabHomeNote,
	gitlabProjects,
	homeOf,
	keptByAutomation,
	NEW_AGENT,
	shownTaskDevice,
	sleepWarning,
	targetOptions,
	targetPatch,
	targetValue,
	taskById,
	taskDevices,
	tasksTargeting,
	timerBlock,
} from "./place";

const tasks = mockTasks({ now: () => NOW }).entities();

/** The sample view, with each link changed by `edit`. */
const viewWith = (edit: (e: Entity) => Entity = (e) => e) =>
	applySnapshot({ seq: 1, entities: [...mockEntities(NOW), ...tasks].map(edit) });

const view = viewWith();

/** The sample view where one device's `maxd` predates scheduled tasks. */
const older = (device: string) =>
	viewWith((e): Entity =>
		e.entity === "device_link" && e.device === device
			? {
					...e,
					capabilities: e.capabilities && { ...e.capabilities, scheduled_tasks: false },
				}
			: e
	);

describe("the devices that run tasks", () => {
	it("lists each with its tasks and Funnel", () => {
		expect(taskDevices(view)).toEqual([DEVBOX, MAC]);
		const byDevice = Object.fromEntries(deviceTasks(view).map((d) => [d.device, d]));
		expect(byDevice[MAC]!.tasks.map((t) => t.id)).toEqual([
			"task-morning",
			"task-beta",
			"task-notes",
			"task-checklist",
			"task-deploy",
		]);
		expect(byDevice[MAC]!.funnel.state).toBe("needs_setup");
		expect(byDevice[DEVBOX]!.funnel.state).toBe("on");
	});

	it("shows the device you picked, else this Mac, else the first", () => {
		expect(shownTaskDevice(view, null)).toBe(MAC);
		expect(shownTaskDevice(view, DEVBOX)).toBe(DEVBOX);
		expect(shownTaskDevice(older(DEVBOX), DEVBOX)).toBe(MAC);
		expect(shownTaskDevice(older(MAC), null)).toBe(DEVBOX);
	});

	it("hides a device whose maxd is older", () => {
		const view = older(DEVBOX);
		expect(taskDevices(view)).toEqual([MAC]);
		expect(homeOf(view, "task-triage")).toBeUndefined();
		expect(githubRepos(view)).toEqual([]);
	});

	it("finds a task by its ID, with its home", () => {
		expect(taskById(view, "task-deploy")).toEqual({
			task: expect.objectContaining({ id: "task-deploy" }),
			home: MAC,
		});
		expect(homeOf(view, "task-triage")).toBe(DEVBOX);
		expect(taskById(view, "task-nobody")).toBeUndefined();
	});
});

describe("a new task's home", () => {
	it("is the target's device for a timer", () => {
		expect(defaultHome(view, "every", MAC)).toBe(MAC);
		expect(defaultHome(view, "at", null)).toBe(DEVBOX);
	});

	it("is the device that stays on for a webhook", () => {
		expect(alwaysOn(view)).toBe(DEVBOX);
		expect(defaultHome(view, "hook", MAC)).toBe(DEVBOX);
		expect(defaultHome(older(DEVBOX), "hook", MAC)).toBe(MAC);
	});

	it("is a device whose App reaches the repo for GitHub events", () => {
		expect(githubRepos(view)).toEqual([{ repo: "Example-User/MaxHQ", device: DEVBOX }]);
		expect(defaultHome(view, "github_events", MAC, "Example-User/MaxHQ")).toBe(DEVBOX);
	});

	it("follows the draft's trigger and target until you pick one", () => {
		const draft = {
			...emptyDraft("Europe/Amsterdam"),
			target: "agent",
			agent: "agent-release",
		} as const;
		expect(draftHome(view, { ...draft, kind: "every" })).toBe(MAC);
		expect(draftHome(view, { ...draft, kind: "every", agent: "agent-gone" })).toBe(DEVBOX);
		expect(draftHome(view, { ...draft, kind: "hook" })).toBe(DEVBOX);
		expect(
			draftHome(view, { ...draft, kind: "github_events", repo: "Example-User/MaxHQ" })
		).toBe(DEVBOX);
	});

	it("says why a device can't run a task once or check first", () => {
		const outdated = viewWith((e) =>
			e.entity === "device_link" && e.device === MAC
				? { ...e, protocol: TASK_ONCE_SINCE - 1 }
				: e
		);
		const draft = {
			...emptyDraft("Europe/Amsterdam"),
			target: "agent",
			agent: "agent-release",
		} as const;
		const once = { ...draft, kind: "once" } as const;
		const checks = { ...draft, checks: true, check: "true" };
		expect(timerBlock(view, once, MAC)).toBeNull();
		expect(timerBlock(outdated, once, MAC)).toBe(
			"Mac runs an older maxd that can't run a task once. Update it to make one there."
		);
		expect(timerBlock(outdated, checks, MAC)).toBe(
			"Mac runs an older maxd that can't check for work first. Update it to turn this on."
		);
		expect(timerBlock(outdated, draft, MAC)).toBeNull();
		// A webhook's task keeps the box as it was, and takes no check.
		expect(timerBlock(outdated, { ...checks, kind: "hook" }, MAC)).toBeNull();

		expect(timerBlock(view, checks, MAC)).toBeNull();
		// An agent that's there may work in a worktree of its own.
		expect(checkFolder(view, checks)).toBeNull();
		const requests = taskById(view, "task-requests")!.task;
		expect(checkFolder(view, taskToDraft(view, requests))).toBe("/home/me/code/example-app");
		expect(timerBlock(view, checks, DEVBOX)).toBe(
			"The check runs in the folder the agent works in, so the task must live on Mac, where its agent is."
		);
		const boxed = viewWith((e) =>
			e.entity === "workspace" && e.device === MAC
				? { ...e, location: { type: "container", instance: "box", path: "/work" } }
				: e
		);
		expect(timerBlock(boxed, checks, MAC)).toBe("A check can't run in a container yet.");
	});

	it("says one that runs once runs late after a sleep", () => {
		expect(sleepWarning(view, "once", MAC)).toMatch(/runs late, or counts as missed after 12/);
		expect(sleepWarning(view, "once", DEVBOX)).toBeNull();
	});

	it("warns when a timed task lives on a Mac", () => {
		expect(sleepWarning(view, "at", MAC)).toMatch(/doesn't wake up to run it/);
		expect(sleepWarning(view, "at", DEVBOX)).toBeNull();
		expect(sleepWarning(view, "hook", MAC)).toBeNull();
	});
});

describe("the agents a task reaches", () => {
	it("offers the agents MaxHQ holds", () => {
		const values = agentOptions(view).map((o) => o.value);
		expect(values).toContain("agent-release");
		expect(values.every((v) => view.tables.agent.get(v)?.control === "held")).toBe(true);
	});

	it("keeps the agent a task reaches already, though MaxHQ doesn't hold it", () => {
		expect(agentOptions(view).map((o) => o.value)).not.toContain("agent-gtfs");
		const kept = agentOptions(view, "agent-gtfs").find((o) => o.value === "agent-gtfs");
		expect(kept).toMatchObject({ label: "GTFS feed refresh", detail: "devbox" });
	});

	it("offers a new agent first, and maps a pick to the draft", () => {
		const options = targetOptions(view);
		expect(options[0]).toMatchObject({ value: NEW_AGENT, label: "A new agent" });
		expect(options.slice(1)).toEqual(agentOptions(view));
		expect(targetValue({ target: "new", agent: "agent-release" })).toBe(NEW_AGENT);
		expect(targetValue({ target: "agent", agent: "agent-release" })).toBe("agent-release");
		expect(targetPatch(NEW_AGENT)).toEqual({ target: "new" });
		expect(targetPatch("agent-release")).toEqual({ target: "agent", agent: "agent-release" });
	});

	it("finds the tasks that target an agent, with their home", () => {
		expect(tasksTargeting(view, "agent-release")).toEqual([
			{ task: expect.objectContaining({ id: "task-checklist" }), home: MAC },
			{ task: expect.objectContaining({ id: "task-deploy" }), home: MAC },
		]);
		expect(tasksTargeting(view, "agent-nobody")).toEqual([]);
	});

	it("starts an agent fresh only where both maxds can", () => {
		// The release checklist runs on the Mac.
		expect(freshBlock(view, "agent-release", DEVBOX)).toBeNull();
		expect(freshBlock(view, null, DEVBOX)).toBeNull();
		const atOld = (device: string) =>
			viewWith((e): Entity =>
				e.entity === "device_link" && e.device === device
					? { ...e, protocol: FRESH_SESSIONS_SINCE - 1 }
					: e
			);
		expect(freshBlock(atOld(MAC), "agent-release", DEVBOX)).toMatch(/older maxd/);
		expect(freshBlock(atOld(DEVBOX), "agent-release", DEVBOX)).toMatch(/older maxd/);
		expect(freshBlock(atOld(DEVBOX), "agent-release", MAC)).toBeNull();
	});

	it("leaves the dispatcher's session alone", () => {
		const workspace = view.tables.agent.get("agent-release")?.workspace ?? "";
		const dispatcher: Entity = {
			entity: "dispatcher",
			device: MAC,
			workspace,
			agent: null,
			plan: null,
		};
		const withDispatcher = applySnapshot({
			seq: 1,
			entities: [...mockEntities(NOW), ...tasks, dispatcher],
		});
		expect(freshBlock(withDispatcher, "agent-release", MAC)).toMatch(/dispatcher/);
	});

	it("keeps an agent active while one of its tasks is enabled", () => {
		expect(keptByAutomation(view, "agent-release")).toBe(true);
		expect(keptByAutomation(view, "agent-nobody")).toBe(false);
		const paused = viewWith((e): Entity =>
			e.entity === "device_tasks"
				? { ...e, tasks: e.tasks.map((task) => ({ ...task, enabled: false })) }
				: e
		);
		expect(keptByAutomation(paused, "agent-release")).toBe(false);
	});
});

describe("the GitLab projects a task can watch", () => {
	const HOST = "code.example.test";
	const signIn = (device: string, readOnly: boolean): Entity => ({
		entity: "credential",
		id: `gitlab-${device}`,
		device,
		kind: {
			type: "gitlab_user",
			host: HOST,
			url: `https://${HOST}`,
			login: "octo",
			method: readOnly ? "glab" : "token",
			read_only: readOnly,
			client_id: null,
			custom_ca: false,
			version: null,
			expires_at: null,
		},
		stored_at: NOW,
		problem: null,
	});
	const project = (id: string, repo: string): Entity => ({
		entity: "project",
		id,
		name: id,
		repo,
		default_vendor: null,
		default_account: null,
		default_workspace: null,
	});
	const withGitlab = (...more: Entity[]) =>
		applySnapshot({
			seq: 1,
			entities: [
				...mockEntities(NOW),
				...tasks,
				project("app", `https://${HOST}/group/app.git`),
				project("elsewhere", "https://unknown.example.test/group/other.git"),
				...more,
			],
		});
	const value = `${HOST}/group/app`;

	it("lists projects on hosts a device that runs tasks reads", () => {
		expect(gitlabProjects(withGitlab())).toEqual([]);
		expect(gitlabProjects(withGitlab(signIn(DEVBOX, true)))).toEqual([
			{ value, host: HOST, path: "group/app" },
		]);
	});

	it("lives where it may make a webhook, else where it can read", () => {
		const reads = withGitlab(signIn(DEVBOX, true));
		expect(defaultHome(reads, "gitlab_events", null, value)).toBe(DEVBOX);
		const both = withGitlab(signIn(DEVBOX, true), signIn(MAC, false));
		expect(defaultHome(both, "gitlab_events", null, value)).toBe(MAC);
		expect(
			draftHome(both, { ...emptyDraft(), kind: "gitlab_events", project: value, agent: null })
		).toBe(MAC);
	});

	it("says when its device can't read the project or make a webhook", () => {
		const both = withGitlab(signIn(DEVBOX, true), signIn(MAC, false));
		expect(gitlabHomeNote(both, MAC, value, 2)).toBeNull();
		expect(gitlabHomeNote(both, DEVBOX, value, 2)).toMatch(/only reads code.example.test/);
		expect(gitlabHomeNote(withGitlab(signIn(DEVBOX, true)), MAC, value, 2)).toMatch(
			/isn't signed in to code.example.test/
		);
		expect(gitlabHomeNote(both, null, value, 2)).toBeNull();
	});
});
