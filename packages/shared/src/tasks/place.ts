// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where tasks live: which devices run them, the device a new task's home
// defaults to, the repos a GitHub events task can watch and the projects a
// GitLab events task can, what a GitLab task's home can do there, the agents a task
// can send its prompt to, whether its runs can start one on a fresh
// session, and the tasks that reach one agent, which keep it from
// auto-settling while one is enabled. A device whose `maxd` predates
// scheduled tasks shows none of it.

import { t } from "../i18n";

import {
	type AgentId,
	type DeviceId,
	type DeviceTasks,
	FRESH_SESSIONS_SINCE,
	GITLAB_EVENTS_SINCE,
	type Task,
	TASK_ONCE_SINCE,
} from "../bindings";
import { gitlabSignIns, projectRepoRef } from "../forge/sign-ins";
import { type Option, resolve } from "../new-agent/spec";
import { all, type ViewState } from "../view/replica";
import { deviceName, dispatcherHomes, isConnected, linkForDevice } from "../view/select";
import {
	gitlabProjectOf,
	gitlabProjectValue,
	takesRequests,
	type TaskDraft,
	targetFrom,
	type TriggerKind,
} from "./draft";

/** Whether a device's `maxd` runs scheduled tasks. */
export const runsTasks = (view: ViewState, device: DeviceId): boolean =>
	linkForDevice(view, device)?.capabilities?.scheduled_tasks === true;

const byName = (view: ViewState) => (a: DeviceId, b: DeviceId) =>
	deviceName(view, a).localeCompare(deviceName(view, b));

/** The devices that run scheduled tasks, by name. */
export const taskDevices = (view: ViewState): DeviceId[] =>
	all(view, "device")
		.map((d) => d.id)
		.filter((d) => runsTasks(view, d))
		.sort(byName(view));

/** Each device's tasks and Funnel, for the devices that run tasks, by name. */
export const deviceTasks = (view: ViewState): DeviceTasks[] =>
	taskDevices(view).map(
		(device) =>
			view.tables.device_tasks.get(device) ?? {
				device,
				tasks: [],
				address: { kind: "local" },
				port: null,
				funnel: { state: "off" },
				problems: [],
			}
	);

/**
 * The device the Scheduled tasks view shows: the one you picked while it
 * runs tasks, else this Mac, else the first by name. Null when none does.
 */
export const shownTaskDevice = (view: ViewState, picked: DeviceId | null): DeviceId | null => {
	const devices = taskDevices(view);
	if (picked !== null && devices.includes(picked)) return picked;
	return (
		devices.find((device) => linkForDevice(view, device)?.route.type === "local") ??
		devices[0] ??
		null
	);
};

/**
 * The device that stays on, for a webhook to reach: the first connected
 * one that runs tasks and isn't a Mac, since a laptop sleeps.
 */
export const alwaysOn = (view: ViewState): DeviceId | null =>
	taskDevices(view).find(
		(d) => isConnected(view, d) && view.tables.device.get(d)?.os !== "macos"
	) ?? null;

/** The repos each device's GitHub App reaches. */
export const githubRepos = (view: ViewState): { repo: string; device: DeviceId }[] =>
	all(view, "credential")
		.flatMap((c) =>
			c.kind.type === "github_app" && runsTasks(view, c.device)
				? c.kind.repos.map((repo) => ({ repo, device: c.device }))
				: []
		)
		.sort((a, b) => a.repo.localeCompare(b.repo) || byName(view)(a.device, b.device));

/** A GitLab project a task can watch. */
export type GitlabProjectChoice = {
	/** Its host and path, as the draft keeps it. */
	readonly value: string;
	readonly host: string;
	readonly path: string;
};

/**
 * The GitLab projects MaxHQ knows on hosts some device that runs tasks is
 * signed in to, or reads through glab, by host and path.
 */
export const gitlabProjects = (view: ViewState): GitlabProjectChoice[] => {
	const hosts = new Set(
		gitlabSignIns(view)
			.filter((signIn) => runsTasks(view, signIn.device))
			.map((signIn) => signIn.host)
	);
	const found = new Map<string, GitlabProjectChoice>();
	for (const project of all(view, "project")) {
		const repo = projectRepoRef(view, project);
		if (repo?.forge !== "gitlab" || !hosts.has(repo.host)) continue;
		const value = gitlabProjectValue(repo.host, repo.path);
		if (!found.has(value.toLowerCase()))
			found.set(value.toLowerCase(), { value, host: repo.host, path: repo.path });
	}
	return [...found.values()].sort((a, b) => a.value.localeCompare(b.value));
};

/** The device of `devices` to pick: the one that stays on, else the first. */
const preferOn = (devices: readonly DeviceId[], on: DeviceId | null): DeviceId | null =>
	on && devices.includes(on) ? on : (devices[0] ?? null);

/**
 * Where a new task lives: the target's device for a timer, the device that
 * stays on for a webhook, for GitHub events a device whose App reaches the
 * repo, and for GitLab events a device signed in to the project's host,
 * one that may make a webhook first, each time the one that stays on
 * first. `repo` is the repo or the project.
 */
export const defaultHome = (
	view: ViewState,
	kind: TriggerKind,
	target: DeviceId | null,
	repo = ""
): DeviceId | null => {
	const devices = taskDevices(view);
	const own = target && devices.includes(target) ? target : null;
	const on = alwaysOn(view);
	if (!takesRequests(kind)) return own ?? on ?? devices[0] ?? null;
	if (kind === "github_events") {
		const reach = githubRepos(view)
			.filter((r) => r.repo === repo)
			.map((r) => r.device);
		if (reach.length > 0) return on && reach.includes(on) ? on : reach[0]!;
	}
	if (kind === "gitlab_events") {
		const host = gitlabProjectOf(repo)?.host;
		const signedIn = gitlabSignIns(view).filter(
			(signIn) => signIn.host === host && devices.includes(signIn.device)
		);
		const home =
			preferOn(
				signedIn.filter((signIn) => !signIn.readOnly).map((signIn) => signIn.device),
				on
			) ??
			preferOn(
				signedIn.map((signIn) => signIn.device),
				on
			);
		if (home) return home;
	}
	return on ?? own ?? devices[0] ?? null;
};

/**
 * Why a GitLab events task on `home` can't do all it could on the project
 * `project` names, or null when it can: a device not signed in to the
 * host can't read the project, and a sign-in that only reads, or glab's
 * login, can't make the webhook, so the task checks every `minutes`, and
 * an older maxd runs none.
 */
export const gitlabHomeNote = (
	view: ViewState,
	home: DeviceId | null,
	project: string,
	minutes: number
): string | null => {
	const host = gitlabProjectOf(project)?.host;
	if (!home || !host) return null;
	const signIn = gitlabSignIns(view).find(
		(signIn) => signIn.device === home && signIn.host === host
	);
	const device = deviceName(view, home);
	const protocol = linkForDevice(view, home)?.protocol ?? null;
	if (protocol !== null && protocol < GITLAB_EVENTS_SINCE)
		return t(
			"{{device}} runs an older maxd that can't run GitLab events tasks. Update it to make one there.",
			{ device }
		);
	if (!signIn)
		return t(
			"{{device}} isn't signed in to {{host}}, so it can't read this project. Sign in to it in Settings, or pick another device.",
			{ device, host }
		);
	if (signIn.readOnly)
		return t(
			"{{device}} only reads {{host}}, so it can't make a webhook there and checks GitLab every {{count}} minutes instead. Sign in there again without Read only for events at once.",
			{ device, host, count: minutes }
		);
	return null;
};

/** Where the draft's task lives until you pick: the default home for its trigger and target. */
export const draftHome = (view: ViewState, draft: TaskDraft): DeviceId | null => {
	const target = targetFrom(view, draft);
	// A new agent's device counts before the rest of its choices are right.
	const unfinished = draft.target === "new" ? resolve(view, draft.choices).device : null;
	return defaultHome(
		view,
		draft.kind,
		typeof target === "string" ? unfinished : target.device,
		draft.kind === "gitlab_events" ? draft.project : draft.repo
	);
};

/** The choices for a task's home. */
export const homeOptions = (view: ViewState): Option[] =>
	taskDevices(view).map((d) => ({
		value: d,
		label: deviceName(view, d),
		disabled: !isConnected(view, d),
		detail: isConnected(view, d) ? undefined : t("Not connected"),
	}));

/**
 * The agents MaxHQ holds, which a task can send its prompt to, and `kept`,
 * the one a task reaches already, which an agent's task may name.
 */
export const agentOptions = (view: ViewState, kept: AgentId | null = null): Option[] =>
	all(view, "agent")
		.filter((a) => a.id === kept || (a.control === "held" && a.parent === null))
		.map((a) => {
			const device = view.tables.workspace.get(a.workspace)?.device;
			return {
				value: a.id,
				label: a.title,
				detail: device ? deviceName(view, device) : undefined,
			};
		})
		.sort((a, b) => a.label.localeCompare(b.label));

/** The target picker's entry for a new agent, which no agent ID can match. */
export const NEW_AGENT = "*new";

/** Where a task can send its prompt: a new agent each run, or one from `agentOptions`. */
export const targetOptions = (view: ViewState, kept: AgentId | null = null): Option[] => [
	{ value: NEW_AGENT, label: t("A new agent"), detail: t("Started for each run") },
	...agentOptions(view, kept),
];

/** The target picker's value for the draft. */
export const targetValue = (draft: Pick<TaskDraft, "target" | "agent">): string =>
	draft.target === "new" ? NEW_AGENT : (draft.agent ?? "");

/** The change to the draft that picking `value` from `targetOptions` makes. */
export const targetPatch = (value: string): Partial<TaskDraft> =>
	value === NEW_AGENT ? { target: "new" } : { target: "agent", agent: value };

/**
 * Why a task's runs can't start `agent` on a fresh session, or null when
 * they can: the dispatcher keeps its session, and the task's home and the
 * agent's device both need a `maxd` that knows the switch. An older one
 * queues each run as a message instead.
 */
export const freshBlock = (
	view: ViewState,
	agent: AgentId | null,
	home: DeviceId | null
): string | null => {
	const held = agent ? view.tables.agent.get(agent) : undefined;
	if (!held) return null;
	if (dispatcherHomes(view).has(held.workspace) && !held.origin)
		return t("The dispatcher keeps its session, so it can't start a fresh one.");
	const device = view.tables.workspace.get(held.workspace)?.device;
	const old = [home, device].find((d): d is DeviceId => {
		if (!d) return false;
		const protocol = linkForDevice(view, d)?.protocol ?? null;
		return protocol !== null && protocol < FRESH_SESSIONS_SINCE;
	});
	return old
		? t(
				"{{device}} runs an older maxd that can't start a fresh session. Update it to turn this on.",
				{ device: deviceName(view, old) }
			)
		: null;
};

/** Where a draft's agent works, once that's known. */
type AgentPlace = {
	readonly device: DeviceId;
	/** Whether that's in a container. */
	readonly boxed: boolean;
	/** The folder a new agent starts in. One that's there may work in another. */
	readonly folder: string | null;
};

const agentPlace = (view: ViewState, draft: TaskDraft): AgentPlace | null => {
	const target = targetFrom(view, draft);
	if (typeof target === "string") return null;
	const { device } = target;
	const place = target.type === "new" ? target.spec.place : null;
	if (place?.type === "folder") return { device, boxed: false, folder: place.path };
	const id =
		target.type === "agent" ? view.tables.agent.get(target.agent)?.workspace : place?.workspace;
	const location = id ? view.tables.workspace.get(id)?.location : undefined;
	return {
		device,
		boxed: location?.type === "container",
		folder: place && location?.type === "folder" ? location.path : null,
	};
};

/**
 * Why a draft that runs once or checks first can't be saved on `home`, or
 * null when it can: an older maxd runs neither, and a check runs in the
 * folder its agent works in, on the task's own device and outside
 * containers.
 */
export const timerBlock = (
	view: ViewState,
	draft: TaskDraft,
	home: DeviceId | null
): string | null => {
	const checks = draft.checks && !takesRequests(draft.kind);
	if (!home || (draft.kind !== "once" && !checks)) return null;
	const protocol = linkForDevice(view, home)?.protocol ?? null;
	const device = deviceName(view, home);
	if (protocol !== null && protocol < TASK_ONCE_SINCE)
		return draft.kind === "once"
			? t(
					"{{device}} runs an older maxd that can't run a task once. Update it to make one there.",
					{ device }
				)
			: t(
					"{{device}} runs an older maxd that can't check for work first. Update it to turn this on.",
					{ device }
				);
	const place = checks ? agentPlace(view, draft) : null;
	if (!place) return null;
	if (place.device !== home)
		return t(
			"The check runs in the folder the agent works in, so the task must live on {{device}}, where its agent is.",
			{ device: deviceName(view, place.device) }
		);
	return place.boxed ? t("A check can't run in a container yet.") : null;
};

/** The folder a draft's check runs in, when its new agent's place says so. */
export const checkFolder = (view: ViewState, draft: TaskDraft): string | null =>
	agentPlace(view, draft)?.folder ?? null;

/** A task with the device it lives on. */
export type HomedTask = { readonly task: Task; readonly home: DeviceId };

/** The tasks whose runs reach an agent. */
export const tasksTargeting = (view: ViewState, agent: AgentId): HomedTask[] =>
	deviceTasks(view).flatMap(({ device, tasks }) =>
		tasks
			.filter((t) => t.target.type === "agent" && t.target.agent === agent)
			.map((task) => ({ task, home: device }))
	);

/**
 * Whether an enabled task sends its runs to the agent, which keeps it
 * from auto-settling: its device leaves it be, whatever its switch says.
 */
export const keptByAutomation = (view: ViewState, agent: AgentId): boolean =>
	tasksTargeting(view, agent).some(({ task }) => task.enabled);

/** A task with the device it lives on, if a device that runs tasks holds it. */
export const taskById = (view: ViewState, task: string): HomedTask | undefined => {
	for (const { device, tasks } of deviceTasks(view)) {
		const found = tasks.find((t) => t.id === task);
		if (found) return { task: found, home: device };
	}
	return undefined;
};

/** The device a task lives on, if a device that runs tasks holds it. */
export const homeOf = (view: ViewState, task: string): DeviceId | undefined =>
	taskById(view, task)?.home;

/**
 * The warning for a timed task on a Mac: it doesn't wake to run one, so a
 * time it sleeps through is missed. One that runs once runs late instead,
 * unless it's far too late.
 */
export const sleepWarning = (
	view: ViewState,
	kind: TriggerKind,
	home: DeviceId | null
): string | null => {
	if (takesRequests(kind) || !home || view.tables.device.get(home)?.os !== "macos") return null;
	return kind === "once"
		? t(
				"{{device}} doesn't wake up to run it. If it's asleep then, the task runs late, or counts as missed after 12 hours.",
				{ device: deviceName(view, home) }
			)
		: t(
				"{{deviceName_view__home}} doesn't wake up to run it. A run it sleeps through is missed.",
				{ deviceName_view__home: deviceName(view, home) }
			);
};
