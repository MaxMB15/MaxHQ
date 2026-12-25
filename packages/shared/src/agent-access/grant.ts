// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an access grant reaches, as the Agent access sheet edits it and the
// views word it: the agents it starts, the agents and projects you picked,
// or every agent on its devices, apart from whether it may start agents at
// all, and whether it leases test devices. "Who can reach this agent" reads
// the same grants from the target's side. maxd decides each call; this
// only words and edits what it keeps, the same on the desktop and the
// phone.

import {
	ACCESS_ASK_SINCE,
	AGENT_ACCESS_SINCE,
	type AccessLevel,
	type Actor,
	type Agent,
	type AgentDefaults,
	type AgentId,
	type ControlGrant,
	type DeviceId,
	type Permission,
	type Pick as ReachPick,
	type PickTarget,
	type ProjectId,
	type Reach,
	type TestDevices,
	type TestKind,
	type Timed,
	type TimedRight,
	type Timestamp,
} from "../bindings";
import { formatList, t } from "../i18n";
import { agentDevice } from "../agent-view/move-agent";
import {
	canAllow,
	firstGrant,
	heldBy,
	limitsLine,
	permissionFrom,
	scopeDraft,
} from "../agent-tools/scope";
import { MODE_LABEL } from "../settings/permission";
import { formatWhen, listInWords, plural } from "../status/format";
import { VENDOR_NAME } from "../status/usage";
import { kindLabel, testHostSettingsOf } from "../test-hosts/hosts";
import { listedProjects } from "../view/own-projects";
import { all, type ViewState } from "../view/replica";
import { deviceName, dispatcherHomes, linkForDevice, sameActor } from "../view/select";

import { controlsHeldBy, controlsOver } from "./control";

const DAY = 24 * 60 * 60 * 1000;

/** Whether `device`'s maxd keeps reach, picks and control pills. */
export const takesAgentAccess = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= AGENT_ACCESS_SINCE;
};

/**
 * Whether `device`'s maxd keeps a grant's test devices mode and the rights
 * you gave for a time, and asks for access an agent doesn't have.
 */
export const takesTestDevices = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= ACCESS_ASK_SINCE;
};

/**
 * Whether a grant leases test devices: asking each time, the kinds it
 * lists without asking, or never. One saved without a mode leases the kinds
 * it lists, or asks when it lists none.
 */
export const testDevices = (permission: Pick<Permission, "tests" | "test_kinds">): TestDevices =>
	permission.tests ?? ((permission.test_kinds?.length ?? 0) > 0 ? "allowed" : "ask");

/** Whether a grant leases some kind of test device without asking. */
export const leasesTestDevices = (permission: Pick<Permission, "tests" | "test_kinds">): boolean =>
	testDevices(permission) === "allowed" && (permission.test_kinds?.length ?? 0) > 0;

/** One test devices mode, as the sheet offers it. */
export type TestDevicesChoice = {
	readonly value: TestDevices;
	readonly label: string;
	/** What it does, in a line under the choices. */
	readonly hint: string;
};

/** The test devices modes, in the sheet's order. */
export const TEST_DEVICES: readonly TestDevicesChoice[] = [
	{
		value: "ask",
		get label() {
			return t("Ask each time");
		},
		get hint() {
			return t(
				"It asks you before each lease. You allow it once, for a time you pick, or always."
			);
		},
	},
	{
		value: "allowed",
		get label() {
			return t("Allowed");
		},
		get hint() {
			return t("It leases these kinds without asking. Kinds you leave out still ask.");
		},
	},
	{
		value: "off",
		get label() {
			return t("Off");
		},
		get hint() {
			return t("Lease calls are refused without asking.");
		},
	},
];

/**
 * The names of the devices among `devices` that host `kind`, as their test
 * host settings say. A lease comes from one of them.
 */
export const kindHosts = (
	view: ViewState,
	devices: readonly DeviceId[],
	kind: TestKind
): string[] =>
	devices
		.filter((device) => testHostSettingsOf(view, device).kinds.includes(kind))
		.map((device) => deviceName(view, device));

/** What a grant reaches. One saved before reach reaches every agent on its devices. */
export const grantReach = (permission: Pick<Permission, "reach">): Reach =>
	permission.reach ?? "all";

/** Whether a grant reaches every agent on its devices, so the views suggest narrowing it. */
export const isWide = (permission: Pick<Permission, "reach">): boolean =>
	grantReach(permission) === "all";

/** Whether a grant was saved before reach, so it reaches everything without your choosing. */
export const madeBeforeReach = (permission: Pick<Permission, "reach">): boolean =>
	permission.reach == null;

/** Whether a grant may start agents. One saved before the switch may. */
export const startsAgents = (permission: Pick<Permission, "starts">): boolean =>
	permission.starts ?? true;

/** What a pick lets the holder do. */
export const pickLevel = (pick: ReachPick): AccessLevel => pick.level ?? "read";

/** Whether two picks name the same agent or project. */
export const sameTarget = (a: PickTarget, b: PickTarget): boolean =>
	a.type === "agent"
		? b.type === "agent" && a.agent === b.agent
		: b.type === "project" && a.project === b.project;

/** The picks you made in the sheet, without the control pills gave. */
export const sheetPicks = (permission: Permission): ReachPick[] =>
	(permission.picks ?? []).filter((pick) => !pick.pill);

/** The control you gave with pills, which counts whatever the reach. */
export const pillPicks = (permission: Permission): ReachPick[] =>
	(permission.picks ?? []).filter((pick) => !!pick.pill);

/** The picks that count for the holder: the pills, and the rest while the reach is Picked. */
export const activePicks = (permission: Permission): ReachPick[] =>
	grantReach(permission) === "picked" ? (permission.picks ?? []) : pillPicks(permission);

/**
 * The sheet's part of a grant: its reach, the picks it shows, the start
 * switch, the test devices mode and the rights you gave for a time. The
 * kinds it leases stay with the rest of its scope.
 */
export type ReachDraft = {
	readonly reach: Reach;
	readonly picks: readonly ReachPick[];
	readonly starts: boolean;
	readonly tests: TestDevices;
	readonly timed: readonly TimedRight[];
};

/**
 * The sheet's reach for a grant, or for a new one: its own agents, no
 * starts, and asking before each lease. Turning on one never turns on the
 * other.
 */
export const reachDraft = (permission: Permission | undefined): ReachDraft =>
	permission
		? {
				reach: grantReach(permission),
				picks: sheetPicks(permission),
				starts: startsAgents(permission),
				tests: testDevices(permission),
				timed: permission.timed ?? [],
			}
		: { reach: "own", picks: [], starts: false, tests: "ask", timed: [] };

/**
 * `permission` with the sheet's reach. It always names the reach, since a
 * grant sent without one keeps its old reach. The picks go only under
 * Picked, and never the pills', which maxd keeps itself. The rights given
 * for a time stay with maxd, which drops only those `removedTimed` names.
 */
export const withReach = (permission: Permission, draft: ReachDraft): Permission => ({
	...permission,
	reach: draft.reach,
	picks:
		draft.reach === "picked"
			? draft.picks.map((pick) => ({ target: pick.target, level: pickLevel(pick) }))
			: [],
	starts: draft.starts,
	tests: draft.tests,
});

/**
 * The rights given for a time that the sheet loaded and you removed, as it
 * loaded them, for maxd to drop. Any right a card gave or extended since
 * isn't among them, so it stays.
 */
export const removedTimed = (
	loaded: readonly TimedRight[],
	kept: readonly TimedRight[]
): TimedRight[] =>
	loaded.filter((right) => !kept.some((still) => sameTimed(still.right, right.right)));

/** Whether two rights given for a time are the same right. */
export const sameTimed = (a: Timed, b: Timed): boolean => {
	switch (a.type) {
		case "lease":
			return b.type === "lease" && a.kind === b.kind && a.device === b.device;
		case "start":
			return b.type === "start" && a.device === b.device;
		case "agent":
			return (
				b.type === "agent" &&
				a.agent === b.agent &&
				a.device === b.device &&
				a.level === b.level
			);
	}
};

/** `timed` without `right`, as a row's Remove takes it off. */
export const dropTimed = (timed: readonly TimedRight[], right: Timed): TimedRight[] =>
	timed.filter((kept) => !sameTimed(kept.right, right));

/** A right given for a time, as the sheet lists it. */
export type TimedRow = {
	/** Tells rows apart. */
	readonly key: string;
	readonly right: Timed;
	/** What it allows, such as "iOS Simulator leases on Mac". */
	readonly title: string;
	/** When it ends, such as "Until 15:42". */
	readonly detail: string;
};

/** What a right given for a time allows, in a few words. */
export const timedTitle = (view: ViewState, right: Timed): string => {
	switch (right.type) {
		case "lease":
			return t("{{kind}} leases on {{device}}", {
				kind: kindLabel(right.kind),
				device: deviceName(view, right.device),
			});
		case "start":
			return t("Starting agents on {{device}}", { device: deviceName(view, right.device) });
		case "agent":
			return right.level === "control"
				? t("Message and control {{agent}}", { agent: agentName(view, right.agent) })
				: t("Read {{agent}}", { agent: agentName(view, right.agent) });
	}
};

const timedKey = (right: Timed): string =>
	right.type === "lease"
		? `lease-${right.kind}-${right.device}`
		: right.type === "start"
			? `start-${right.device}`
			: `agent-${right.agent}-${right.level}`;

/** The rights given for a time that haven't ended by `now`, soonest end first. */
export const timedRows = (
	view: ViewState,
	timed: readonly TimedRight[],
	now: Timestamp
): TimedRow[] =>
	timed
		.filter((kept) => kept.until > now)
		.sort((a, b) => a.until - b.until)
		.map((kept) => ({
			key: timedKey(kept.right),
			right: kept.right,
			title: timedTitle(view, kept.right),
			detail: t("Until {{time}}", { time: formatWhen(kept.until, now) }),
		}));

/**
 * The chip by an agent's name for its grant: whether it starts agents,
 * leases test devices without asking, both, or neither.
 */
export const accessChip = (permission: Permission): string => {
	const starts = startsAgents(permission);
	const tests = leasesTestDevices(permission);
	if (starts && tests) return t("Can run agents · Test devices");
	if (starts) return t("Can run agents");
	if (tests) return t("Can use test devices");
	return t("Agent access");
};

/** What revoking a grant held on `device` takes away, as the confirm asks. */
export const revokeLine = (view: ViewState, device: DeviceId): string => {
	if (!takesAgentAccess(view, device)) return t("It can't start agents after this.");
	if (!takesTestDevices(view, device))
		return t("It can't start or reach other agents after this.");
	return t(
		"It can't start or reach other agents or use test devices after this without asking you."
	);
};

/** `picks` with `target` at `level`, added at the end when it's new. */
export const setPick = (
	picks: readonly ReachPick[],
	target: PickTarget,
	level: AccessLevel
): ReachPick[] =>
	picks.some((pick) => sameTarget(pick.target, target))
		? picks.map((pick) => (sameTarget(pick.target, target) ? { ...pick, level } : pick))
		: [...picks, { target, level }];

/** `picks` without `target`. */
export const dropPick = (picks: readonly ReachPick[], target: PickTarget): ReachPick[] =>
	picks.filter((pick) => !sameTarget(pick.target, target));

/** `permission` without its pick of `target`, as "Who can reach this agent" removes one. */
export const withoutAgent = (permission: Permission, target: AgentId): Permission => {
	const draft = reachDraft(permission);
	return withReach(permission, {
		...draft,
		picks: draft.picks.filter(
			(pick) => pick.target.type !== "agent" || pick.target.agent !== target
		),
	});
};

/** The project an agent works in, or null. */
const projectOf = (view: ViewState, agent: Agent): ProjectId | null =>
	view.tables.workspace.get(agent.workspace)?.project ?? null;

/** The mode an agent runs in: what its CLI reports, or what you asked for. */
const modeOf = (agent: Agent) => agent.permission?.effective ?? agent.permission?.requested ?? null;

/** Whether an agent is a dispatcher's own, which no grant reaches. */
const dispatcherCheck = (view: ViewState) => {
	const homes = dispatcherHomes(view);
	return (agent: Agent) => homes.has(agent.workspace) && !agent.origin;
};

/** The lead agents in a project, a dispatcher's left out. */
const projectAgents = (view: ViewState, project: ProjectId): Agent[] => {
	const isDispatcher = dispatcherCheck(view);
	return all(view, "agent").filter(
		(agent) =>
			agent.parent === null && !isDispatcher(agent) && projectOf(view, agent) === project
	);
};

/**
 * How far `permission`'s holder reaches `target`, as maxd checks a call
 * from the holder itself: its own tree first, then the reach, then the
 * picks and the pills. Null when it doesn't.
 */
export const reachOver = (
	view: ViewState,
	permission: Permission,
	target: Agent
): AccessLevel | null => {
	if (target.origin?.permission === permission.id) return "control";
	if (isWide(permission)) {
		const device = agentDevice(view, target);
		return device !== null && permission.devices.includes(device) ? "control" : null;
	}
	const project = projectOf(view, target);
	const levels = activePicks(permission)
		.filter((pick) =>
			pick.target.type === "agent"
				? pick.target.agent === target.id
				: pick.target.project === project
		)
		.map(pickLevel);
	if (levels.includes("control")) return "control";
	return levels.length > 0 ? "read" : null;
};

/**
 * Whether `holder` may already control `target`: a pill's control the
 * views know of, or its grant's reach.
 */
export const holdsControl = (
	view: ViewState,
	permissions: readonly Permission[],
	holder: AgentId,
	target: AgentId
): boolean => {
	if (controlsHeldBy(view, holder).some((grant) => grant.target === target)) return true;
	const grant = heldBy(permissions, holder);
	const agent = view.tables.agent.get(target);
	return (
		grant !== undefined && agent !== undefined && reachOver(view, grant, agent) === "control"
	);
};

/** "Its own", "Picked" or "All on its devices", or "None" with no grant. */
export const reachWord = (permission: Pick<Permission, "reach"> | undefined): string => {
	if (!permission) return t("None");
	switch (grantReach(permission)) {
		case "own":
			return t("Its own");
		case "picked":
			return t("Picked");
		case "all":
			return t("All on its devices");
	}
};

/** "Can read" or "Can control". */
export const levelWord = (level: AccessLevel): string =>
	level === "control" ? t("Can control") : t("Can read");

/** One agent or project a grant picks, as its row shows it. */
export type PickRow = {
	readonly pick: ReachPick;
	readonly level: AccessLevel;
	/** The agent's title or the project's name. */
	readonly title: string;
	/** Where the agent runs and how, or what the project covers. */
	readonly detail: string;
	/** Whether it's a project. */
	readonly project: boolean;
};

/** An agent's device, project and mode, such as "this Mac · MaxHQ · Full access". */
const agentDetail = (view: ViewState, agent: Agent): string => {
	const device = agentDevice(view, agent);
	const project = projectOf(view, agent);
	const mode = modeOf(agent);
	return [
		device === null ? null : deviceName(view, device),
		project === null ? null : (view.tables.project.get(project)?.name ?? null),
		mode === null || mode === "ask" ? null : MODE_LABEL[mode],
	]
		.filter((part): part is string => part !== null)
		.join(" · ");
};

/** An agent's title, "This agent" while it has none, or "This agent is gone". */
export const agentName = (view: ViewState, id: AgentId): string => {
	const agent = view.tables.agent.get(id);
	return agent ? agent.title || t("This agent") : t("This agent is gone");
};

/** A pick's agent title or project name. */
export const pickTitle = (view: ViewState, target: PickTarget): string =>
	target.type === "agent"
		? agentName(view, target.agent)
		: (view.tables.project.get(target.project)?.name ?? t("A removed project"));

/** A pick as its row shows it. */
export const pickRow = (view: ViewState, pick: ReachPick): PickRow => {
	const title = pickTitle(view, pick.target);
	if (pick.target.type === "agent") {
		const agent = view.tables.agent.get(pick.target.agent);
		return {
			pick,
			level: pickLevel(pick),
			title,
			detail: agent ? agentDetail(view, agent) : deviceName(view, pick.target.device),
			project: false,
		};
	}
	return {
		pick,
		level: pickLevel(pick),
		title,
		detail: `${t("every agent in it, now and later")} · ${t("{{number}} today", {
			number: projectAgents(view, pick.target.project).length,
		})}`,
		project: true,
	};
};

/** An agent or project the sheet can add. */
export type PickChoice = {
	readonly target: PickTarget;
	readonly title: string;
	readonly detail: string;
};

/**
 * What a grant can add: lead agents, not the holder, a dispatcher's, ones
 * the holder started or ones picked already, by title; then projects not
 * picked yet, by name.
 */
export const pickChoices = (
	view: ViewState,
	holder: Actor,
	picks: readonly ReachPick[]
): PickChoice[] => {
	const isDispatcher = dispatcherCheck(view);
	const picked = (target: PickTarget) => picks.some((pick) => sameTarget(pick.target, target));
	const started = (agent: Agent) => !!agent.origin && sameActor(agent.origin.by, holder);
	const agents = all(view, "agent")
		.filter(
			(agent) =>
				agent.parent === null &&
				!(holder.kind === "agent" && holder.agent === agent.id) &&
				!isDispatcher(agent) &&
				!started(agent)
		)
		.flatMap((agent): PickChoice[] => {
			const device = agentDevice(view, agent);
			if (device === null) return [];
			const target: PickTarget = { type: "agent", agent: agent.id, device };
			return picked(target)
				? []
				: [{ target, title: agent.title, detail: agentDetail(view, agent) }];
		})
		.sort((a, b) => a.title.localeCompare(b.title));
	const projects = listedProjects(view)
		.flatMap((project): PickChoice[] => {
			const target: PickTarget = { type: "project", project: project.id };
			return picked(target)
				? []
				: [
						{
							target,
							title: t("Project: {{name}}", { name: project.name }),
							detail: plural(projectAgents(view, project.id).length, "agent"),
						},
					];
		})
		.sort((a, b) => a.title.localeCompare(b.title));
	return [...agents, ...projects];
};

/** What the banner over a grant at All reads: who holds it, where, and whether it predates reach. */
type WideScope = Pick<Permission, "holder" | "devices" | "reach">;

/** The agents a wide grant reaches: every one on its devices, apart from the holder. */
const reachedAgents = (view: ViewState, permission: WideScope): Agent[] => {
	const isDispatcher = dispatcherCheck(view);
	return all(view, "agent").filter((agent) => {
		const device = agentDevice(view, agent);
		return (
			device !== null &&
			permission.devices.includes(device) &&
			!isDispatcher(agent) &&
			!(permission.holder.kind === "agent" && permission.holder.agent === agent.id)
		);
	});
};

/** The devices a grant names, in words, such as "this Mac and Linux server". */
export const devicesLine = (view: ViewState, permission: Pick<Permission, "devices">): string =>
	listInWords(permission.devices.map((device) => deviceName(view, device)));

/**
 * Where a banner sends you to narrow a grant: here, on a view that edits
 * grants, or the Mac, from a phone that can't save one.
 */
export type NarrowWhere = "here" | "mac";

/**
 * What a grant at All risks, for its banner: how many agents it reaches,
 * what `holder` may do to them, how many run in Full access, and, for one
 * saved before reach, that it was made before you could narrow it. Only a
 * view that edits grants asks you to pick what it reaches.
 */
export const wideWarning = (
	view: ViewState,
	permission: WideScope,
	holder: string,
	where: NarrowWhere = "here"
): string => {
	const agents = reachedAgents(view, permission);
	const full = agents.filter((agent) => modeOf(agent) === "full_access").length;
	const devices = devicesLine(view, permission);
	const parts = [
		t("Reaches {{count, number}} agents.", { count: agents.length }),
		full > 0
			? t(
					"{{holder}} can read, message and stop any agent on {{devices}}, including the {{count, number}} in Full access.",
					{ holder, devices, count: full }
				)
			: t("{{holder}} can read, message and stop any agent on {{devices}}.", {
					holder,
					devices,
				}),
	];
	if (madeBeforeReach(permission)) {
		parts.push(t("They were made before you could narrow them.", { count: 1 }));
		if (where === "here") parts.push(t("Pick what it reaches."));
	}
	return parts.join(" ");
};

/**
 * The Settings banner over grants at All, or null when none is. Only a view
 * that edits grants asks you to open one.
 */
export const wideBanner = (
	permissions: readonly Permission[],
	where: NarrowWhere = "here"
): string | null => {
	const wide = permissions.filter(isWide);
	if (wide.length === 0) return null;
	const count = wide.length;
	return [
		t("{{count, number}} grants reach every agent on their devices.", { count }),
		...(wide.every(madeBeforeReach)
			? [t("They were made before you could narrow them.", { count })]
			: []),
		...(where === "here" ? [t("Open one to pick what it reaches.", { count })] : []),
	].join(" ");
};

/**
 * What a grant reaches, in a few words for the Settings table, such as
 * "Its own, 2 agents, 1 project", "Release notes (read)" or "All on 2
 * devices".
 */
export const reachLine = (view: ViewState, permission: Permission): string => {
	if (isWide(permission)) {
		const [only] = permission.devices;
		return permission.devices.length === 1 && only !== undefined
			? t("All on {{device}}", { device: deviceName(view, only) })
			: t("All on {{devices}}", { devices: plural(permission.devices.length, "device") });
	}
	const picks = activePicks(permission);
	const parts = startsAgents(permission) ? [t("Its own")] : [];
	const [one] = picks;
	if (picks.length === 1 && one) {
		const name = pickTitle(view, one.target);
		parts.push(
			pickLevel(one) === "control"
				? t("{{name}} (control)", { name })
				: t("{{name}} (read)", { name })
		);
	} else {
		const agents = picks.filter((pick) => pick.target.type === "agent").length;
		const projects = picks.length - agents;
		if (agents > 0) parts.push(plural(agents, "agent"));
		if (projects > 0) parts.push(plural(projects, "project"));
	}
	return parts.length > 0 ? parts.join(", ") : t("None");
};

/** Where a grant may start agents, or "No" when it may not. */
export const startsLine = (view: ViewState, permission: Permission): string =>
	startsAgents(permission) ? devicesLine(view, permission) : t("No");

/**
 * Whether a grant leases test devices, in a few words for the Settings
 * table: "Ask each time", the kinds it leases without asking, or "Off".
 */
export const testsLine = (permission: Pick<Permission, "tests" | "test_kinds">): string => {
	switch (testDevices(permission)) {
		case "ask":
			return t("Ask each time");
		case "off":
			return t("Off");
		case "allowed": {
			const kinds = permission.test_kinds ?? [];
			return kinds.length > 0 ? formatList(kinds.map(kindLabel)) : t("None");
		}
	}
};

/** When a grant ends, in days from now, or "Never". */
export const expiresLine = (permission: Permission, now: Timestamp): string => {
	const at = permission.limits?.expires_at ?? null;
	return at === null ? t("Never") : plural(Math.max(1, Math.ceil((at - now) / DAY)), "day");
};

/** One agent, key or task that reaches an agent, as "Who can reach this agent" lists it. */
export type Reacher = {
	/** Tells rows apart. */
	readonly key: string;
	readonly holder: Actor;
	/** The holder, in words. */
	readonly name: string;
	readonly level: AccessLevel;
	/** Why it reaches, such as "you picked it". */
	readonly why: string;
	/**
	 * What its button does: take the pick off, open the holder's sheet to
	 * narrow a wider grant, or take back a pill's control. Null for the
	 * agent that started it, which always reaches it.
	 */
	readonly action: "remove" | "narrow" | "take_back" | null;
	/** The grant behind it, when the views have it. */
	readonly permission: Permission | null;
	/** The pill's control behind it, for Take back. */
	readonly control: ControlGrant | null;
};

const actorKey = (actor: Actor): string =>
	actor.kind === "agent" ? actor.agent : actor.kind === "key" ? actor.key : actor.task;

/**
 * The grant `holder` holds, if it holds one: one that gives more than the
 * control pills gave before one that holds only those, as maxd picks.
 */
export const grantOf = (
	permissions: readonly Permission[],
	holder: Actor
): Permission | undefined => firstGrant(permissions.filter((p) => sameActor(p.holder, holder)));

/**
 * The order a grant's picks of one agent go in, the first giving its row:
 * Control before Read, then a pill's, the agent's own pick, its project's.
 */
const pickOrder = (pick: ReachPick): number =>
	(pickLevel(pick) === "control" ? 0 : 3) +
	(pick.pill ? 0 : pick.target.type === "agent" ? 1 : 2);

/**
 * Who can reach `target`, besides you: the agent that started it, each
 * pill's control over it, then the grants that pick it, its project or
 * every agent on its device. A holder shows once, at its first reason,
 * apart from a pill's control, which always shows so you can take it back.
 * A pill's pick shows even before the view holds its control, without
 * Take back. `keys` names the access keys among them.
 */
export const reachersOf = (
	view: ViewState,
	permissions: readonly Permission[],
	target: Agent,
	now: Timestamp,
	keys: readonly KeyName[] = []
): Reacher[] => {
	const rows: Reacher[] = [];
	const shown = new Set<string>();
	const add = (row: Reacher) => {
		shown.add(actorKey(row.holder));
		rows.push(row);
	};
	const byId = new Map(permissions.map((p) => [p.id, p]));
	const origin = target.origin;
	if (origin) {
		add({
			key: `started-${actorKey(origin.by)}`,
			holder: origin.by,
			name: holderName(view, origin.by, keys),
			level: "control",
			why: t("started it"),
			action: null,
			permission: byId.get(origin.permission) ?? null,
			control: null,
		});
	}
	for (const control of controlsOver(view, target.id)) {
		const holder: Actor = { kind: "agent", agent: control.holder };
		add({
			key: `pill-${control.holder}`,
			holder,
			name: holderName(view, holder, keys),
			level: "control",
			why: t("from your message, {{when}}", { when: formatWhen(control.pill.at, now) }),
			action: "take_back",
			permission: byId.get(control.permission) ?? null,
			control,
		});
	}
	const device = agentDevice(view, target);
	const project = projectOf(view, target);
	for (const permission of permissions) {
		const holder = permission.holder;
		if (holder.kind === "agent" && holder.agent === target.id) continue;
		if (shown.has(actorKey(holder))) continue;
		const row = (level: AccessLevel, why: string, action: Reacher["action"]) =>
			add({
				key: `grant-${permission.id}`,
				holder,
				name: holderName(view, holder, keys),
				level,
				why,
				action,
				permission,
				control: null,
			});
		if (isWide(permission)) {
			if (device !== null && permission.devices.includes(device))
				row(
					"control",
					t("reaches all on {{device}}", { device: deviceName(view, device) }),
					"narrow"
				);
			continue;
		}
		const [pick] = activePicks(permission)
			.filter((each) =>
				each.target.type === "agent"
					? each.target.agent === target.id
					: project !== null && each.target.project === project
			)
			.sort((a, b) => pickOrder(a) - pickOrder(b));
		if (!pick) {
			const [timed] = (permission.timed ?? [])
				.filter(
					(kept) =>
						kept.until > now &&
						kept.right.type === "agent" &&
						kept.right.agent === target.id
				)
				.sort((a, b) => b.until - a.until);
			if (timed?.right.type === "agent")
				row(
					timed.right.level,
					t("until {{time}}", { time: formatWhen(timed.until, now) }),
					"narrow"
				);
			continue;
		}
		if (pick.pill)
			row(
				pickLevel(pick),
				t("from your message, {{when}}", { when: formatWhen(pick.pill.at, now) }),
				null
			);
		else if (pick.target.type === "agent") row(pickLevel(pick), t("you picked it"), "remove");
		else
			row(
				pickLevel(pick),
				t("you picked its project, {{project}}", { project: pickTitle(view, pick.target) }),
				"narrow"
			);
	}
	return rows;
};

/** A reacher's line under its name, such as "Can read · you picked it". */
export const reacherLine = (row: Pick<Reacher, "level" | "why">): string =>
	`${levelWord(row.level)} · ${row.why}`;

/** The agents "Let another agent reach it" offers: lead agents MaxHQ runs that don't reach it yet. */
export const reachCandidates = (
	view: ViewState,
	permissions: readonly Permission[],
	reachers: readonly Reacher[],
	target: Agent
): Agent[] => {
	const isDispatcher = dispatcherCheck(view);
	const reaching = new Set(reachers.map((row) => actorKey(row.holder)));
	return all(view, "agent")
		.filter((agent) => {
			if (agent.id === target.id || !canAllow(agent)) return false;
			if (isDispatcher(agent) || reaching.has(agent.id)) return false;
			const grant = heldBy(permissions, agent.id);
			const home = agentDevice(view, agent);
			return (
				home !== null &&
				takesAgentAccess(view, home) &&
				(grant === undefined || !isWide(grant))
			);
		})
		.sort((a, b) => a.title.localeCompare(b.title));
};

/**
 * The grant that lets `holder` reach `target` at `level`: its own with the
 * pick added, turned to Picked when it reached only its own agents, or a
 * new one on its device with the defaults that reaches only `target` and
 * can't start agents. Null while the view lacks either agent's device.
 */
export const grantWithPick = (
	view: ViewState,
	permissions: readonly Permission[],
	holder: Agent,
	target: Agent,
	level: AccessLevel,
	made: { readonly id: string; readonly defaults: AgentDefaults; readonly now: Timestamp }
): Permission | null => {
	const targetDevice = agentDevice(view, target);
	const home = agentDevice(view, holder);
	if (targetDevice === null || home === null) return null;
	const pick: PickTarget = { type: "agent", agent: target.id, device: targetDevice };
	const grant = heldBy(permissions, holder.id);
	if (grant) {
		const kept = grantReach(grant) === "picked" ? sheetPicks(grant) : [];
		return withReach(grant, {
			...reachDraft(grant),
			reach: "picked",
			picks: setPick(kept, pick, level),
		});
	}
	const fresh = permissionFrom(
		scopeDraft(undefined, made.defaults, [home], made.now),
		{ id: made.id, holder: { kind: "agent", agent: holder.id }, home },
		made.now,
		false
	);
	return "ok" in fresh
		? withReach(fresh.ok, {
				...reachDraft(undefined),
				reach: "picked",
				picks: [{ target: pick, level }],
			})
		: null;
};

/** What "Let another agent reach it" will do for `holder`, in a line under it. */
export const pickNote = (
	permissions: readonly Permission[],
	holder: Agent,
	target: Agent
): string => {
	const grant = heldBy(permissions, holder.id);
	const names = { holder: holder.title, target: target.title };
	if (!grant)
		return t(
			"{{holder}} has no access yet. This gives it access to {{target}} only. It can't start agents.",
			names
		);
	return grantReach(grant) === "own"
		? t("{{holder}} reaches only its own agents now. This adds {{target}}.", names)
		: t("This adds {{target}} to what {{holder}} reaches.", names);
};

/**
 * What a grant's start rules allow, in a line, such as "Claude Code or
 * Codex · this Mac · 2 levels deep · No limits". The grant's end shows
 * apart, since it ends the reach too.
 */
export const startsSummary = (view: ViewState, permission: Permission, now: Timestamp): string =>
	[
		formatList(
			permission.vendors.map((vendor) => VENDOR_NAME[vendor]),
			{ type: "disjunction" }
		),
		devicesLine(view, permission),
		t("{{count, number}} levels deep", { count: permission.depth }),
		limitsLine(permission.limits && { ...permission.limits, expires_at: null }, now),
	].join(" · ");

/** One grant as the Settings table shows it. */
export type GrantRow = {
	readonly permission: Permission;
	/** The agent, key or task that holds it. */
	readonly name: string;
	/** Where it may start agents, or "No". */
	readonly starts: string;
	/** What it reaches, in a few words. */
	readonly reaches: string;
	/** Whether it leases test devices, in a few words. */
	readonly tests: string;
	/** When it ends, or "Never". */
	readonly expires: string;
};

/** A key's ID and name, as the key list gives them. */
export type KeyName = { readonly id: string; readonly name: string };

/** The holder of a grant, in words: an agent's title, a key's name or a task's. */
export const holderName = (view: ViewState, holder: Actor, keys: readonly KeyName[]): string => {
	switch (holder.kind) {
		case "agent":
			return agentName(view, holder.agent);
		case "key": {
			const key = keys.find((each) => each.id === holder.key);
			return key ? t("{{name}} key", { name: key.name }) : t("An access key");
		}
		case "task": {
			const task = all(view, "device_tasks")
				.flatMap((device) => device.tasks)
				.find((each) => each.id === holder.task);
			return task ? t("{{name}} scheduled task", { name: task.name }) : t("A scheduled task");
		}
	}
};

const KIND_ORDER: Record<Actor["kind"], number> = { agent: 0, task: 1, key: 2 };

/** Every grant for the Settings table: agents, then scheduled tasks, then keys, each by name. */
export const grantRows = (
	view: ViewState,
	permissions: readonly Permission[],
	keys: readonly KeyName[],
	now: Timestamp
): GrantRow[] =>
	permissions
		.map((permission) => ({
			permission,
			name: holderName(view, permission.holder, keys),
			starts: startsLine(view, permission),
			reaches: reachLine(view, permission),
			tests: testsLine(permission),
			expires: expiresLine(permission, now),
		}))
		.sort(
			(a, b) =>
				KIND_ORDER[a.permission.holder.kind] - KIND_ORDER[b.permission.holder.kind] ||
				a.name.localeCompare(b.name)
		);
