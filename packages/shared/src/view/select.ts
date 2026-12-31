// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Read-only questions over the view: which agents sit under which project,
// in what order, which are folded away, which sit pinned, snoozed or
// settled, and how devices group under their networks (N-5). Nothing here
// changes the view.

import { formatNumber, t } from "../i18n";

import type {
	Account,
	Actor,
	Agent,
	AgentId,
	AttentionEvent,
	DeviceId,
	DeviceLink,
	ModelChoice,
	Network,
	Project,
	Timestamp,
	Vendor,
	Workspace,
} from "../bindings";
import { isAction, isPutOff, toDoText } from "../actions/actions";
import {
	agentConnection,
	deviceConnection,
	type ConnectionLook,
	type LinkContext,
	worstLook,
} from "../status/connection";
import { entryOf, LOCAL_ENTRY, serverModelChoices } from "../local-models/models";
import { AGENT_KINDS, accountKind, agentKind, isLocalAccount } from "../status/agent-kind";
import { atLimit } from "../status/usage";
import { wslMachine } from "../status/wsl";
import { claimNames } from "../ui/link-claim";
import { liveRunAgents } from "../workflow/select";

import { inboxOf, isDismissed, isSnoozed } from "./inbox";
import { projectsWithNotes } from "./note-heads";
import { elsewhereCheck, ownProjects } from "./own-projects";
import { byPin } from "./pin-order";
import { all, type EntityOf, type ViewState } from "./replica";

import { nameOf } from "../folders/path";
/** Idle agents older than this fold into the "older" row (U-8). */
export const FOLD_AFTER_MS = 24 * 60 * 60 * 1000;

const WORKING = new Set(["busy", "busy_in_subagents", "waiting", "starting"]);

/**
 * Where an activity sorts within its project: needs input first, then
 * working, then the agents that came back to you, done and unread or woken
 * from a snooze, then everything that waits, with idle last. An agent that
 * stops running so drops below the ones still at it.
 */
export const sortRank = (agent: Agent): number => {
	if (agent.activity.state === "needs_input") return 0;
	if (WORKING.has(agent.activity.state)) return 1;
	if (inboxOf(agent).woke_at !== null) return 2;
	switch (agent.activity.state) {
		case "done_unread":
			return 2;
		case "waiting_for_limit_reset":
			return 3;
		case "error":
			return 4;
		case "paused":
			return 5;
		case "not_accessible":
			return 6;
		default:
			return 7;
	}
};

/**
 * What agents of one rank sort by. Running agents keep the order they
 * started in, since each command they run would otherwise swap them.
 */
const sortTime = (agent: Agent): Timestamp =>
	WORKING.has(agent.activity.state) ? agent.started_at : agent.last_activity_at;

/** Sorts agents by rank, then the latest first. */
export const byRank = (a: Agent, b: Agent): number =>
	sortRank(a) - sortRank(b) || sortTime(b) - sortTime(a) || a.id.localeCompare(b.id);

/**
 * Whether the agent folds into the "older" row. Only idle agents fold, and
 * only once they've been idle for a day. A done-unread agent never folds
 * before you open it, nor does one just woken from a snooze, nor anything
 * that's working or waiting on you.
 */
export const isFolded = (agent: Agent, now: Timestamp): boolean =>
	(agent.activity.state === "idle" || agent.activity.state === "idle_cache_warm") &&
	inboxOf(agent).woke_at === null &&
	now - agent.last_activity_at > FOLD_AFTER_MS;

/** Where a top-level agent sits in the projects view. */
export type InboxPlace = "pinned" | "active" | "working" | "snoozed" | "settled";

/** What the projects view lists, as the app's own settings say. */
export type SectionOptions = {
	/** Whether busy agents move to the Working shelf at the bottom. */
	readonly workingShelf: boolean;
};

/**
 * Where an agent sits. A snooze outranks a settle, a settle outranks a pin,
 * and a pin outranks the Working shelf, so each agent shows once.
 */
export const placeOf = (agent: Agent, now: Timestamp, options: SectionOptions): InboxPlace => {
	const inbox = inboxOf(agent);
	if (isSnoozed(inbox, now)) return "snoozed";
	if (inbox.settled !== null) return "settled";
	if (inbox.pin !== null) return "pinned";
	if (options.workingShelf && WORKING.has(agent.activity.state)) return "working";
	return "active";
};

const NO_SHELF: SectionOptions = { workingShelf: false };

/**
 * The view's link to the device with this ID, if the client has one: a
 * connected one first. A link that waits for your answer about which device
 * it is never counts.
 */
export const linkForDevice = (view: ViewState, device: string): DeviceLink | undefined => {
	const links = all(view, "device_link").filter((l) => l.device === device && !l.claim);
	return links.find((l) => l.state.state === "connected") ?? links[0];
};

/** Whether `device` answers now, over any of its links. */
export const isConnected = (view: ViewState, device: DeviceId): boolean =>
	linkForDevice(view, device)?.state.state === "connected";

/** The name a device goes by in the sidebar: your name for its link, or its own. */
export const deviceName = (view: ViewState, device: string): string =>
	linkForDevice(view, device)?.name ??
	view.tables.device.get(device)?.name ??
	t("Unknown device");

/** The name of the device an agent runs on, or "the device" when the view lost track of it. */
export const agentDeviceName = (view: ViewState, agent: AgentId): string => {
	const workspace = view.tables.agent.get(agent)?.workspace;
	const device = workspace && view.tables.workspace.get(workspace)?.device;
	return device ? deviceName(view, device) : t("the device");
};

/** Everything the connection helpers need for one link. */
export const linkContext = (view: ViewState, link: DeviceLink): LinkContext => {
	const links = all(view, "device_link");
	const jumpHosts = link.via
		.map((host) =>
			links.find((l) => l.name === host || (l.route.type === "ssh" && l.route.host === host))
		)
		.filter((l): l is EntityOf<"device_link"> => l !== undefined && l.id !== link.id);
	const deviceId = link.device;
	const agents =
		deviceId === null
			? []
			: all(view, "agent").filter(
					(a) => view.tables.workspace.get(a.workspace)?.device === deviceId
				);
	return {
		link,
		device: deviceId === null ? undefined : view.tables.device.get(deviceId),
		network: link.network === null ? undefined : view.tables.network.get(link.network),
		jumpHosts,
		agents,
		claimed: claimNames(view, link) ?? undefined,
		machine: (link.route.type === "wsl" ? wslMachine(links, link.route) : null) ?? undefined,
	};
};

/** The link context for the device an agent runs on. */
export const agentLinkContext = (view: ViewState, agent: Agent): LinkContext | undefined => {
	const workspace = view.tables.workspace.get(agent.workspace);
	if (!workspace) return undefined;
	const link = linkForDevice(view, workspace.device);
	return link ? linkContext(view, link) : undefined;
};

/** The link an inbox change for the agent waits to go out through, if one waits. */
export const waitingFor = (view: ViewState, agent: string): DeviceLink | undefined =>
	all(view, "device_link").find((l) => l.waiting.includes(agent));

/** The agent's sub-agents, oldest first. */
export const childrenOf = (view: ViewState, agent: string): Agent[] =>
	all(view, "agent")
		.filter((a) => a.parent === agent)
		.sort((a, b) => a.started_at - b.started_at || a.id.localeCompare(b.id));

/**
 * Whether the sidebar shows the agent as a row the agents it started can
 * sit under: it's in the active list or pinned, and not a dispatcher's or
 * bound to a live workflow run, which the sidebar leaves out.
 */
const holdsStarted = (view: ViewState, caller: Agent, now: Timestamp): boolean => {
	const place = placeOf(caller, now, NO_SHELF);
	if (place !== "active" && place !== "pinned") return false;
	if (isDispatcher(dispatcherHomes(view), caller)) return false;
	return place === "pinned" || !liveRunAgents(view).has(caller.id);
};

/**
 * Whether the agent settled along with its caller: both sit among the
 * settled, by the same settle. `maxd` gives each started agent that goes
 * along its caller's own record, so the two match exactly.
 */
export const settledWith = (agent: Agent, caller: Agent, now: Timestamp): boolean => {
	const own = inboxOf(agent).settled;
	const theirs = inboxOf(caller).settled;
	return (
		own !== null &&
		theirs !== null &&
		placeOf(agent, now, NO_SHELF) === "settled" &&
		placeOf(caller, now, NO_SHELF) === "settled" &&
		own.at === theirs.at &&
		JSON.stringify(own.by) === JSON.stringify(theirs.by)
	);
};

/**
 * The agent that started this one through the agent tools, when the
 * sidebar shows it under that agent. While you haven't pinned, snoozed or
 * settled the started one, it sits under a caller that's a row in the
 * active list or the pins. One that settled along with its caller sits
 * under it among the settled. Otherwise it stays in the lists at the top
 * level, so it's never out of reach: a settled or snoozed caller doesn't
 * hide a started agent that's still active.
 */
export const callerOf = (view: ViewState, agent: Agent, now: Timestamp): Agent | undefined => {
	const by = agent.origin?.by;
	if (by?.kind !== "agent" || agent.parent !== null) return undefined;
	const caller = view.tables.agent.get(by.agent);
	if (caller === undefined || caller.parent !== null || caller.id === agent.id) return undefined;
	const place = placeOf(agent, now, NO_SHELF);
	if (place === "settled") return settledWith(agent, caller, now) ? caller : undefined;
	return place === "active" && holdsStarted(view, caller, now) ? caller : undefined;
};

/** The agents shown under this one because it started them, oldest first. */
export const startedBy = (view: ViewState, agent: string, now: Timestamp): Agent[] =>
	all(view, "agent")
		.filter((a) => a.origin?.by.kind === "agent" && a.origin.by.agent === agent)
		.filter((a) => callerOf(view, a, now)?.id === agent)
		.sort((a, b) => a.started_at - b.started_at || a.id.localeCompare(b.id));

/** One row under a caller, and how many levels below it the row sits. */
export type StartedRow = { readonly agent: Agent; readonly level: number };

/**
 * Every agent shown under this one, in the order the rows run: each agent
 * it started, then the ones that agent started, and so on down.
 */
export const startedRows = (view: ViewState, agent: string, now: Timestamp): StartedRow[] => {
	const rows: StartedRow[] = [];
	const seen = new Set([agent]);
	const walk = (caller: string, level: number) => {
		for (const child of startedBy(view, caller, now)) {
			if (seen.has(child.id)) continue;
			seen.add(child.id);
			rows.push({ agent: child, level });
			walk(child.id, level + 1);
		}
	};
	walk(agent, 1);
	return rows;
};

/** Above this many rows under a caller, at every level, they collapse into one. */
export const STARTED_FOLD_ABOVE = 2;

/**
 * The key in the window's folds that says a caller's started rows are
 * open. They're collapsed by default, so only an open one is kept.
 */
export const startedOpenKey = (caller: string): string => `started-open:${caller}`;

/**
 * Whether a started agent keeps its own row while the rest are collapsed,
 * as it needs you: it needs input or has failed.
 */
export const keepsRow = (agent: Agent): boolean =>
	agent.activity.state === "needs_input" || agent.activity.state === "error";

/** The one row a caller's started rows collapse into. */
export type StartedSummary = {
	/** How many started agents it stands for, at every level. */
	readonly count: number;
	/** How many of them are working. */
	readonly working: number;
	/** What it says, such as "6 started, 1 working". */
	readonly text: string;
};

/** The rows under a caller as the sidebar shows them. */
export type StartedFold = {
	/** The summary row, which comes first, when there are enough to collapse. */
	readonly summary: StartedSummary | undefined;
	/** The rows that show: every one while open, or else those kept out of the fold. */
	readonly rows: readonly StartedRow[];
};

const summaryOf = (rows: readonly StartedRow[]): StartedSummary => {
	const count = rows.length;
	const working = rows.filter((row) => WORKING.has(row.agent.activity.state)).length;
	const text =
		working > 0
			? t("{{started}} started, {{working}} working", {
					started: formatNumber(count),
					working: formatNumber(working),
				})
			: t("{{started}} started", { started: formatNumber(count) });
	return { count, working, text };
};

/**
 * How a caller's started rows show. Up to two show as they are. More
 * collapse into one summary row, and `open` shows every row below it.
 * While collapsed, a started agent that needs input or has failed still
 * shows, as do those `keep` names, such as the one you're looking at or
 * the ones you picked. A kept row sits one level in for each kept row
 * above it in the tree, so it shows under the kept agent that started it.
 */
export const foldStarted = (
	rows: readonly StartedRow[],
	open: boolean,
	keep: (agent: Agent) => boolean = () => false
): StartedFold => {
	if (rows.length <= STARTED_FOLD_ABOVE) return { summary: undefined, rows };
	const summary = summaryOf(rows);
	if (open) return { summary, rows };
	const kept: StartedRow[] = [];
	// Whether each row on the way down to this one is kept, from level 1.
	const path: boolean[] = [];
	for (const row of rows) {
		path.length = row.level - 1;
		const keeps = keepsRow(row.agent) || keep(row.agent);
		if (keeps) kept.push({ agent: row.agent, level: 1 + path.filter(Boolean).length });
		path.push(keeps);
	}
	return { summary, rows: kept };
};

/** Whether two actors are the same agent, key or task. */
export const sameActor = (a: Actor, b: Actor): boolean =>
	(a.kind === "agent" && b.kind === "agent" && a.agent === b.agent) ||
	(a.kind === "key" && b.kind === "key" && a.key === b.key) ||
	(a.kind === "task" && b.kind === "task" && a.task === b.task);

/** Who acted, in words: an agent's title, "an access key" or "the task Nightly". */
export const actorName = (view: ViewState, actor: Actor): string => {
	if (actor.kind === "agent") return view.tables.agent.get(actor.agent)?.title ?? t("an agent");
	if (actor.kind === "key") return t("an access key");
	const task = all(view, "device_tasks")
		.flatMap((d) => d.tasks)
		.find((t) => t.id === actor.task);
	return task ? t("the task {{task_name}}", { task_name: task.name }) : t("a scheduled task");
};

/** "Started by Release checklist on Mac", for an agent the agent tools started. */
export const startedByLine = (view: ViewState, agent: Agent): string | undefined => {
	const origin = agent.origin;
	if (!origin) return undefined;
	return t("Started by {{actorName_view__origin_by}} on {{deviceName_view__origin_device}}", {
		actorName_view__origin_by: actorName(view, origin.by),
		deviceName_view__origin_device: deviceName(view, origin.device),
	});
};

/** The agent's open prompt, while it needs input. */
export const attentionOf = (view: ViewState, agent: Agent): AttentionEvent | undefined =>
	agent.activity.state === "needs_input"
		? view.tables.attention.get(agent.activity.attention)
		: undefined;

/** The projects hidden from the sidebar: each one any device's list names. */
export const hiddenProjects = (view: ViewState): ReadonlySet<string> =>
	new Set(all(view, "hidden_projects").flatMap((list) => list.projects));

/** Whether a device's `maxd` keeps hidden projects, so a project can be hidden. */
export const canHideProjects = (view: ViewState): boolean => view.tables.hidden_projects.size > 0;

/** The hidden projects the view has, by name, for the Hidden projects entry. */
export const hiddenProjectList = (view: ViewState): Project[] =>
	[...hiddenProjects(view)]
		.flatMap((id) => {
			const project = view.tables.project.get(id);
			return project ? [project] : [];
		})
		.sort(
			(a, b) =>
				a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
				a.id.localeCompare(b.id)
		);

const CALLS_BACK = new Set<Agent["activity"]["state"]>([
	"starting",
	"busy",
	"busy_in_subagents",
	"waiting",
	"waiting_for_limit_reset",
	"needs_input",
	"done_unread",
	"error",
]);

/**
 * Whether the agent brings its hidden project back: it's working or waiting
 * for its limit, needs you, is done and unread, woke from a snooze or hit
 * an error.
 */
export const callsBack = (agent: Agent): boolean =>
	CALLS_BACK.has(agent.activity.state) || inboxOf(agent).woke_at !== null;

/**
 * The workspaces the devices' dispatchers run in. Their agents live in the
 * header, so the sidebar leaves them out, but Needs you keeps them.
 */
export const dispatcherHomes = (view: ViewState): ReadonlySet<string> =>
	new Set(all(view, "dispatcher").map((d) => d.workspace));

/**
 * Whether the agent is a dispatcher's: it runs in a dispatcher's home and
 * no agent started it. One an agent started there is an ordinary agent,
 * so the sidebar lists it, and what it starts, as an agent's.
 */
export const isDispatcher = (homes: ReadonlySet<string>, agent: Agent): boolean =>
	homes.has(agent.workspace) && !agent.origin;

/** One project in the sidebar. */
export type ProjectGroup = {
	/** The project's ID, or "none" for agents in workspaces without one. */
	readonly key: string;
	/** The project, unless this is the group for agents without one. */
	readonly project?: Project;
	/** Whether you hid the project, so it shows only while an agent calls it back. */
	readonly hidden: boolean;
	/** The header text. */
	readonly name: string;
	/** The devices the shown agents run on, for the header's right side. */
	readonly devices: readonly string[];
	/** Top-level agents shown as rows, sorted. */
	readonly agents: readonly Agent[];
	/** Idle agents folded into the "older" row, most recent first. */
	readonly older: readonly Agent[];
};

const NO_PROJECT = "none";
/** The key of the other place that gathers the folders in no project. */
export const NO_PLACE = "elsewhere";

/** The names of the devices the agents run on, each once, in the agents' order. */
export const devicesOf = (view: ViewState, agents: readonly Agent[]): string[] => [
	...new Set(
		agents.map((a) => {
			const ws = view.tables.workspace.get(a.workspace);
			return ws ? deviceName(view, ws.device) : t("Unknown device");
		})
	),
];

/** The project groups, and the ones under Other places. */
export type SidebarGroups = {
	/** Your projects, by name. */
	readonly groups: readonly ProjectGroup[];
	/** The other places an agent ran in, by name, the folders in no project last. */
	readonly others: readonly ProjectGroup[];
};

/**
 * Top-level agents in the active list, grouped by project, each group
 * sorted, with idle agents over a day old folded away. Pinned, snoozed and
 * settled agents sit in their own sections, and busy ones too while the
 * Working shelf is on, apart from those in other places. A project with
 * live notes or a live workflow run
 * gets a group even with no active agent, so its Notes or Workflows entry
 * shows. The agents a live run's nodes are bound to stay out, since the
 * Workflows entry shows the run. A hidden project shows only while
 * one of its agents, or one shown under them, calls it back, and one that
 * isn't yours not even then. Projects sort
 * by name, and agents without one come last. A dispatcher's agents aren't
 * listed.
 */
export const sidebarGroups = (
	view: ViewState,
	now: Timestamp,
	options: SectionOptions = NO_SHELF
): SidebarGroups => {
	const buckets = new Map<string, Agent[]>();
	const homes = dispatcherHomes(view);
	const inRuns = liveRunAgents(view);
	const elsewhere = elsewhereCheck(view);
	for (const agent of all(view, "agent")) {
		const apart = elsewhere(agent);
		if (agent.parent !== null) continue;
		if (placeOf(agent, now, apart ? NO_SHELF : options) !== "active") continue;
		if (callerOf(view, agent, now) || isDispatcher(homes, agent)) continue;
		if (inRuns.has(agent.id)) continue;
		const workspace = view.tables.workspace.get(agent.workspace);
		const key = workspace?.project ?? (apart ? NO_PLACE : NO_PROJECT);
		const bucket = buckets.get(key) ?? [];
		bucket.push(agent);
		buckets.set(key, bucket);
	}
	const kept = [
		...projectsWithNotes(view),
		...all(view, "workflow_run").flatMap((run) => (run.done ? [] : [run.key.project])),
	];
	for (const project of kept) {
		if (!buckets.has(project) && view.tables.project.has(project)) buckets.set(project, []);
	}

	const own = ownProjects(view);
	const isOther = (key: string) =>
		key === NO_PLACE || (key !== NO_PROJECT && view.tables.project.has(key) && !own.has(key));
	const hidden = hiddenProjects(view);
	const shown = (agent: Agent) =>
		callsBack(agent) || startedRows(view, agent.id, now).some((row) => callsBack(row.agent));
	// A caller folds only along with every agent under it, so the older row
	// never hides one that's working or waiting on you.
	const folds = (agent: Agent) =>
		isFolded(agent, now) &&
		startedRows(view, agent.id, now).every((row) => isFolded(row.agent, now));
	const groups = [...buckets].flatMap(([key, agents]): ProjectGroup[] => {
		if (hidden.has(key) && (isOther(key) || !agents.some(shown))) return [];
		const project = view.tables.project.get(key);
		const sorted = agents.sort(byRank);
		const older = new Set(sorted.filter(folds));
		return [
			{
				key,
				project,
				hidden: hidden.has(key),
				name:
					project?.name ?? (key === NO_PLACE ? t("Temporary folders") : t("No project")),
				devices: devicesOf(view, sorted),
				agents: sorted.filter((a) => !older.has(a)),
				older: sorted.filter((a) => older.has(a)),
			},
		];
	});

	groups.sort(
		(a, b) =>
			Number(!a.project) - Number(!b.project) ||
			a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
	);
	return {
		groups: groups.filter((group) => !isOther(group.key)),
		others: groups.filter((group) => isOther(group.key)),
	};
};

/** The groups of your projects, as {@link sidebarGroups} has them. */
export const projectGroups = (
	view: ViewState,
	now: Timestamp,
	options: SectionOptions = NO_SHELF
): readonly ProjectGroup[] => sidebarGroups(view, now, options).groups;

/** How many agents in the other places work, for the row they fold into. */
export const workingIn = (groups: readonly ProjectGroup[]): number =>
	groups
		.flatMap((group) => group.agents)
		.filter((agent) => WORKING.has(agent.activity.state) || keepsRow(agent)).length;

/** A project group's agents on one device. */
export type DeviceAgents = {
	/** The device's ID, or "none" when the workspace is unknown. */
	readonly key: string;
	/** The device's name. */
	readonly name: string;
	/** The agents, in the order they came. */
	readonly agents: readonly Agent[];
};

const NO_DEVICE = "none";

/** Agents split by the device they run on, devices by name. */
export const byDevice = (view: ViewState, agents: readonly Agent[]): DeviceAgents[] => {
	const buckets = new Map<string, Agent[]>();
	for (const agent of agents) {
		const key = view.tables.workspace.get(agent.workspace)?.device ?? NO_DEVICE;
		const bucket = buckets.get(key) ?? [];
		bucket.push(agent);
		buckets.set(key, bucket);
	}
	return [...buckets]
		.map(([key, list]) => ({
			key,
			name: key === NO_DEVICE ? t("Unknown device") : deviceName(view, key),
			agents: list,
		}))
		.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
};

/** The sections around the project groups. */
export type InboxSections = {
	/** Pinned agents, in their pinned order. */
	readonly pinned: readonly Agent[];
	/** Busy agents, the newest first, while the Working shelf is on. */
	readonly working: readonly Agent[];
	/** Snoozed agents, the soonest to wake first. */
	readonly snoozed: readonly Agent[];
	/** Settled agents, the most recently settled first. */
	readonly settled: readonly Agent[];
};

/** The top-level agents that sit outside the project groups, each list sorted, less a dispatcher's. */
export const inboxSections = (
	view: ViewState,
	now: Timestamp,
	options: SectionOptions = NO_SHELF
): InboxSections => {
	const lists: Record<InboxPlace, Agent[]> = {
		pinned: [],
		active: [],
		working: [],
		snoozed: [],
		settled: [],
	};
	const homes = dispatcherHomes(view);
	const elsewhere = elsewhereCheck(view);
	for (const agent of all(view, "agent")) {
		if (agent.parent === null && !callerOf(view, agent, now) && !isDispatcher(homes, agent)) {
			lists[placeOf(agent, now, elsewhere(agent) ? NO_SHELF : options)].push(agent);
		}
	}
	const until = (a: Agent) => inboxOf(a).snoozed_until ?? 0;
	const settledAt = (a: Agent) => inboxOf(a).settled?.at ?? 0;
	return {
		pinned: lists.pinned.sort(byPin),
		working: lists.working.sort(
			(a, b) => b.started_at - a.started_at || a.id.localeCompare(b.id)
		),
		snoozed: lists.snoozed.sort((a, b) => until(a) - until(b) || a.id.localeCompare(b.id)),
		settled: lists.settled.sort(
			(a, b) => settledAt(b) - settledAt(a) || a.id.localeCompare(b.id)
		),
	};
};

/** One entry in the "Needs you" box. */
export type NeedsYouItem = {
	/** The agent asking. */
	readonly agent: Agent;
	/** Its prompt, when the view has it: for an action row, its oldest action. */
	readonly attention?: AttentionEvent;
	/** The short word on the right, such as "Allow?", "Question" or "To do". */
	readonly ask: string;
	/** What it waits on: your answer, or something you do. */
	readonly kind: "question" | "action";
	/** For an action row, the agent's actions it stands for, the oldest first. */
	readonly actions: readonly AttentionEvent[];
	/** When it began waiting, which its age counts from. */
	readonly since: Timestamp;
	/** Up to when a Dismiss of the row clears: its newest action's time, or `since`. */
	readonly through: Timestamp;
};

/**
 * The "Needs you" box: what waits now, the questions first and then the
 * actions, each the longest waiting first, and the actions you put off with
 * Later, which fold under one line and leave the badge. What you dismissed
 * is in neither: its agent's own row and card still show it.
 */
export type NeedsYouList = {
	readonly now: readonly NeedsYouItem[];
	readonly later: readonly NeedsYouItem[];
};

/** Orders rows the longest waiting first. */
const byWait = (a: NeedsYouItem, b: NeedsYouItem): number =>
	a.since - b.since || a.agent.id.localeCompare(b.agent.id);

/** One row for an agent's actions. */
const actionRow = (
	agent: Agent,
	first: AttentionEvent,
	actions: readonly AttentionEvent[]
): NeedsYouItem => ({
	agent,
	attention: first,
	ask: toDoText(actions.length),
	kind: "action",
	actions,
	since: first.created_at,
	through: actions.at(-1)?.created_at ?? first.created_at,
});

/** Everything waiting on you at `now`, and the actions you put off. */
export const needsYouList = (view: ViewState, now: Timestamp = Date.now()): NeedsYouList => {
	const questions: NeedsYouItem[] = [];
	for (const agent of all(view, "agent")) {
		if (agent.activity.state !== "needs_input") continue;
		const attention = attentionOf(view, agent);
		const since = attention?.created_at ?? agent.last_activity_at;
		if (isAction(attention) || isDismissed(view, agent, since)) continue;
		const ask =
			attention?.kind === "permission"
				? t("Allow?")
				: attention?.kind === "question"
					? t("Question")
					: t("Input");
		questions.push({
			agent,
			attention,
			ask,
			kind: "question",
			actions: [],
			since,
			through: since,
		});
	}
	// An action waits on you whether or not its agent works meanwhile, as
	// an optional one's may.
	const open = new Map<string, AttentionEvent[]>();
	const putOff = new Map<string, AttentionEvent[]>();
	const events = all(view, "attention")
		.filter(isAction)
		.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
	for (const event of events) {
		const later = isPutOff(event, now);
		const agent = view.tables.agent.get(event.agent);
		if (!later && agent && isDismissed(view, agent, event.created_at)) continue;
		const into = later ? putOff : open;
		into.set(event.agent, [...(into.get(event.agent) ?? []), event]);
	}
	const rows = (by: Map<string, AttentionEvent[]>): NeedsYouItem[] =>
		[...by].flatMap(([id, actions]) => {
			const agent = view.tables.agent.get(id);
			const first = actions[0];
			return agent && first ? [actionRow(agent, first, actions)] : [];
		});
	return {
		now: [...questions.sort(byWait), ...rows(open).sort(byWait)],
		later: rows(putOff).sort(byWait),
	};
};

/** Everything waiting on you, the questions first, then the actions, each the longest waiting first. */
export const needsYou = (view: ViewState, now: Timestamp = Date.now()): NeedsYouItem[] => [
	...needsYouList(view, now).now,
];

/** One workspace under a device in the connections view. */
export type WorkspaceNode = {
	/** The workspace. */
	readonly workspace: Workspace;
	/** The container name, or the folder's last part. */
	readonly name: string;
	/** Top-level agents in it, leaving out settled ones. */
	readonly agents: readonly Agent[];
	/** The worst connection among them, if it has any. */
	readonly worst?: ConnectionLook;
};

/** One device in the connections view. */
export type DeviceNode = {
	/** The client's link to it. */
	readonly link: DeviceLink;
	/** Everything the connection helpers need. */
	readonly ctx: LinkContext;
	/** The device's own connection look. */
	readonly look: ConnectionLook;
	/**
	 * Top-level agents on it, leaving out settled ones. MaxHQ stops a
	 * settled agent's process, so its link reads as down without anything
	 * being wrong.
	 */
	readonly agents: readonly Agent[];
	/** Settled top-level agents on it, the most recently settled first. */
	readonly settled: readonly Agent[];
	/** The worst connection among its agents, if it has any. */
	readonly worst?: ConnectionLook;
	/** Its workspaces, by name. Folders on this Mac are left out. */
	readonly workspaces: readonly WorkspaceNode[];
};

/** A group of devices in the connections view. */
export type DeviceGroup = {
	/** "local", a network's ID, or "ssh" for devices on a plain network path. */
	readonly key: string;
	/** The header text. */
	readonly name: string;
	/** The network, for groups that are one. */
	readonly network?: Network;
	/** The devices, by name. */
	readonly devices: readonly DeviceNode[];
};

/** A workspace's short name: its container, or its folder's last part. */
export const workspaceName = (workspace: Workspace): string => {
	if (workspace.location.type === "container") return workspace.location.instance;
	return nameOf(workspace.location.path);
};

// The top-level agents a device page counts, leaving out a dispatcher's.
const deviceAgents = (view: ViewState): Agent[] => {
	const homes = dispatcherHomes(view);
	return all(view, "agent").filter((a) => a.parent === null && !isDispatcher(homes, a));
};

/** How many agents each device has, as its page counts them: top-level ones that aren't settled. */
export const agentCounts = (view: ViewState): ReadonlyMap<DeviceId, number> => {
	const counts = new Map<DeviceId, number>();
	for (const agent of deviceAgents(view)) {
		const device = view.tables.workspace.get(agent.workspace)?.device;
		if (device && inboxOf(agent).settled === null)
			counts.set(device, (counts.get(device) ?? 0) + 1);
	}
	return counts;
};

// One device from the agents `deviceAgents` gave.
const nodeOf = (
	view: ViewState,
	link: DeviceLink,
	agents: readonly Agent[],
	now: Timestamp
): DeviceNode => {
	const ctx = linkContext(view, link);
	const here = agents.filter(
		(a) =>
			link.device !== null && view.tables.workspace.get(a.workspace)?.device === link.device
	);
	const mine = here.filter((a) => inboxOf(a).settled === null);
	const settledAt = (a: Agent) => inboxOf(a).settled?.at ?? 0;
	const settled = here
		.filter((a) => inboxOf(a).settled !== null)
		.sort((a, b) => settledAt(b) - settledAt(a) || a.id.localeCompare(b.id));
	const looks = (list: readonly Agent[]) =>
		worstLook(list.map((a) => agentConnection(a, ctx, now).look));
	const workspaces = all(view, "workspace")
		.filter((w) => w.device === link.device && w.location.type === "container")
		.map((workspace) => {
			const inside = mine.filter((a) => a.workspace === workspace.id);
			return {
				workspace,
				name: workspaceName(workspace),
				agents: inside,
				worst: looks(inside),
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
	return {
		link,
		ctx,
		look: deviceConnection(ctx, now).look,
		agents: mine,
		settled,
		worst: looks(mine),
		workspaces,
	};
};

/** One device as the connections view has it, for a page of its own. */
export const deviceNode = (view: ViewState, link: DeviceLink, now: Timestamp): DeviceNode =>
	nodeOf(view, link, deviceAgents(view), now);

/**
 * Devices grouped by how they're reached: this Mac first, then each
 * network, then devices on a plain SSH path. Each device lists its
 * container workspaces with their agent counts (N-5). Settled agents are
 * kept apart, so counts and the worst look cover what's still in view.
 * A dispatcher's agents aren't counted.
 */
export const deviceGroups = (view: ViewState, now: Timestamp): DeviceGroup[] => {
	const agents = deviceAgents(view);
	const node = (link: DeviceLink): DeviceNode => nodeOf(view, link, agents, now);

	const links = all(view, "device_link").sort((a, b) => a.name.localeCompare(b.name));
	const groups: DeviceGroup[] = [];
	const local = links.filter((l) => l.route.type === "local");
	if (local.length > 0)
		groups.push({ key: "local", name: t("This Mac"), devices: local.map(node) });

	const networks = all(view, "network").sort((a, b) => a.name.localeCompare(b.name));
	for (const network of networks) {
		const onIt = links.filter((l) => l.route.type !== "local" && l.network === network.id);
		if (onIt.length > 0) {
			groups.push({ key: network.id, name: network.name, network, devices: onIt.map(node) });
		}
	}
	const known = new Set(networks.map((n) => n.id));
	const plain = links.filter(
		(l) => l.route.type !== "local" && (l.network === null || !known.has(l.network))
	);
	if (plain.length > 0)
		groups.push({ key: "ssh", name: t("Over SSH"), devices: plain.map(node) });
	return groups;
};

// The order kinds list in. The ACP agents come last, since none reports usage.
const KIND_ORDER = (account: Account): number => AGENT_KINDS.indexOf(accountKind(account));

/**
 * Accounts by kind, Claude, Codex, Cursor, Local and then ACP agents, and
 * by name within one.
 */
export const accounts = (view: ViewState): Account[] =>
	all(view, "account").sort(
		(a, b) =>
			KIND_ORDER(a) - KIND_ORDER(b) ||
			a.label.localeCompare(b.label) ||
			a.id.localeCompare(b.id)
	);

/**
 * The models to offer for an account. A new login lists none until its CLI
 * has run under it, so until then it borrows the list of the same vendor's
 * login with the most models, ties going to the lowest id. A local model's
 * account offers its server's models, and never lends or borrows.
 */
export const modelsOf = (view: ViewState, account: Account | undefined): readonly ModelChoice[] => {
	if (account && isLocalAccount(account)) return serverModelChoices(view, account);
	if (!account || account.models.length > 0) return account?.models ?? [];
	let lender: Account | undefined;
	for (const other of view.tables.account.values()) {
		if (other.vendor !== account.vendor || other.models.length === 0 || isLocalAccount(other))
			continue;
		if (
			!lender ||
			other.models.length > lender.models.length ||
			(other.models.length === lender.models.length && other.id < lender.id)
		) {
			lender = other;
		}
	}
	return lender?.models ?? [];
};

/** What `vendor`'s logins call `model`, or the model itself when none lists it. */
export const modelName = (view: ViewState, vendor: Vendor, model: string): string => {
	for (const account of view.tables.account.values()) {
		if (account.vendor !== vendor) continue;
		const choice = account.models.find((entry) => entry.id === model);
		if (choice) return choice.label;
	}
	return model;
};

/** An account an agent can move to, with the models to offer there. */
export type Move = { readonly account: Account; readonly models: readonly ModelChoice[] };

/**
 * What an account's agents count as when moving: their kind, or for a
 * cloud service its own account, since each is an agent of its own.
 */
export const moveKind = (view: ViewState, account: Account): string => {
	const kind = accountKind(account);
	if (kind !== "local") return kind;
	const entry = entryOf(view, account);
	return entry === LOCAL_ENTRY ? kind : `cloud:${entry}`;
};

/**
 * The accounts a held agent can move to, carrying its conversation over:
 * the other vendors signed in on its device. An ACP agent can also move
 * to another ACP agent, since each is a CLI of its own, and Local and each
 * cloud service count as vendors of their own.
 */
export const movesOf = (view: ViewState, agent: Agent): Move[] => {
	const device = view.tables.workspace.get(agent.workspace)?.device;
	if (agent.control !== "held" || agent.parent !== null || !device) return [];
	const own = agent.account ? view.tables.account.get(agent.account) : undefined;
	const kind =
		own && isLocalAccount(own) ? moveKind(view, own) : agentKind(agent, view.tables.account);
	return accounts(view)
		.filter(
			(a) =>
				a.device === device &&
				a.id !== agent.account &&
				(moveKind(view, a) !== kind || a.vendor === "acp")
		)
		.map((account) => ({ account, models: modelsOf(view, account) }));
};

/** Top-level agents that run under the account. */
export const agentsOnAccount = (view: ViewState, account: string): Agent[] =>
	all(view, "agent").filter((a) => a.parent === null && a.account === account);

/**
 * How many of the account's agents wait for its limit to reset, counting the
 * agents of `logins` when other logins share its plan.
 */
export const waitingOnAccount = (
	view: ViewState,
	account: Account,
	logins: readonly string[] = [account.id]
): number =>
	atLimit(account)
		? logins
				.flatMap((login) => agentsOnAccount(view, login))
				.filter((a) => a.activity.state === "waiting_for_limit_reset").length
		: 0;

/** The agents whose context windows are fullest, fullest first. */
export const fullestContexts = (view: ViewState, count = 3): Agent[] =>
	all(view, "agent")
		.filter((a) => a.context !== null && a.context.window_tokens > 0)
		.sort(
			(a, b) =>
				b.context!.used_tokens / b.context!.window_tokens -
				a.context!.used_tokens / a.context!.window_tokens
		)
		.slice(0, count);

/** When the newest usage reading was taken, if there is one. */
export const newestUsageCheck = (view: ViewState): Timestamp | undefined => {
	const times = all(view, "account").flatMap((a) => (a.usage ? [a.usage.checked_at] : []));
	return times.length > 0 ? Math.max(...times) : undefined;
};
