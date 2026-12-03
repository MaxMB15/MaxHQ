// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a grant reaches, in words, for the views that show it: the agent
// tools page's rows and its banner, an agent's access, and who reaches an
// agent from the other side. A grant saved before reach, or by an older
// app, has none and reaches every agent on its devices. Picks made in
// Settings count under Picked; control given with a pill counts whatever
// the reach.

import { t } from "../i18n";
import {
	AGENT_ACCESS_SINCE,
	type AccessLevel,
	type Actor,
	type Agent,
	type AgentId,
	type ControlGrant,
	type DeviceId,
	type Permission,
	type PermissionId,
	type Pick as ReachPick,
	type Reach,
	type Timestamp,
} from "../bindings";
import { agentDevice } from "../agent-view/move-agent";
import { projectOfAgent } from "../notes/visuals";
import { formatWhen, listInWords, plural, sentence } from "../status/format";
import { all, type ViewState } from "../view/replica";
import { actorName, deviceName, linkForDevice } from "../view/select";

import { controlsOver } from "./control";

/** Whether `device`'s maxd knows reach, picks and control pills. */
export const knowsAgentAccess = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= AGENT_ACCESS_SINCE;
};

/** A grant's reach, with one from before reach reaching all on its devices. */
export const grantReach = (permission: Pick<Permission, "reach">): Reach =>
	permission.reach ?? "all";

/** Whether a grant may start agents, which one from before always could. */
export const startsAgents = (permission: Pick<Permission, "starts">): boolean =>
	permission.starts ?? true;

/** A pick's level, Read unless it says Control. */
export const levelOf = (pick: ReachPick): AccessLevel => pick.level ?? "read";

/** Whether a grant reaches every agent on its devices, which the banners point out. */
export const reachesAll = (permission: Pick<Permission, "reach">): boolean =>
	grantReach(permission) === "all";

/** The grants that reach every agent on their devices. */
export const wideGrants = (permissions: readonly Permission[]): Permission[] =>
	permissions.filter(reachesAll);

/** The picks that count: those from pills always, and the rest under Picked. */
export const countedPicks = (permission: Permission): ReachPick[] =>
	(permission.picks ?? []).filter(
		(pick) => pick.pill != null || grantReach(permission) === "picked"
	);

/** What a pick names: the agent's title, or the project's name. */
export const pickName = (view: ViewState, pick: ReachPick): string => {
	if (pick.target.type === "agent") {
		const agent = view.tables.agent.get(pick.target.agent);
		return agent ? agent.title || t("This agent") : t("This agent is gone");
	}
	return view.tables.project.get(pick.target.project)?.name ?? t("A removed project");
};

/**
 * A level as a pick or a pill shows it. Read here is the level, not the
 * past tense other text means by it, so it reads its own key.
 */
export const levelLabel = (level: AccessLevel): string =>
	level === "control" ? t("Control") : t("Read", { context: "level" });

/** A reach as its choice reads: Its own, Picked, or All on its devices. */
export const reachLabel = (reach: Reach): string => {
	switch (reach) {
		case "own":
			return t("Its own");
		case "picked":
			return t("Picked");
		case "all":
			return t("All on its devices");
	}
};

/** The devices a grant acts on, by name. */
const devicesInWords = (view: ViewState, permission: Permission): string =>
	permission.devices.length === 1
		? deviceName(view, permission.devices[0]!)
		: plural(permission.devices.length, "device");

/**
 * A grant's reach in a few words, as the agent tools page lists it: "All on
 * 2 devices", "Its own, 2 agents, 1 project", or for a grant that can't
 * start agents and reaches one, "Release notes (read)".
 */
export const reachLine = (view: ViewState, permission: Permission): string => {
	if (reachesAll(permission))
		return t("All on {{devices}}", { devices: devicesInWords(view, permission) });
	const picks = countedPicks(permission);
	const starts = startsAgents(permission);
	if (!starts && picks.length === 1) {
		const pick = picks[0]!;
		const name = pickName(view, pick);
		return levelOf(pick) === "control"
			? t("{{name}} (control)", { name })
			: t("{{name}} (read)", { name });
	}
	const agents = picks.filter((pick) => pick.target.type === "agent").length;
	const projects = picks.length - agents;
	const parts = [
		...(starts ? [t("Its own")] : []),
		...(agents > 0 ? [plural(agents, "agent")] : []),
		...(projects > 0 ? [plural(projects, "project")] : []),
	];
	return parts.length === 0 ? t("No agents") : parts.join(", ");
};

/** Where a grant may start agents, or No when it can't. */
export const startsLine = (view: ViewState, permission: Permission): string =>
	startsAgents(permission)
		? listInWords(permission.devices.map((device) => deviceName(view, device)))
		: t("No");

/** When a grant ends, or Never. */
export const expiresLine = (permission: Permission, now: Timestamp): string => {
	const at = permission.limits?.expires_at ?? null;
	return at === null ? t("Never") : formatWhen(at, now);
};

/** A grant's row facts, label first: Starts agents, Reaches and Expires. */
export const grantFacts = (
	view: ViewState,
	permission: Permission,
	now: Timestamp
): readonly (readonly [string, string])[] => [
	[t("Starts agents"), startsLine(view, permission)],
	[t("Reaches"), reachLine(view, permission)],
	[t("Expires"), expiresLine(permission, now)],
];

/** The banner over a list with grants that still reach every agent, or null without any. */
export const wideBanner = (permissions: readonly Permission[]): string | null => {
	const count = wideGrants(permissions).length;
	return count === 0
		? null
		: t(
				"{{count}} grants reach every agent on their devices. They were made before you could narrow them.",
				{ count }
			);
};

/**
 * What a grant at All lets its holder do, for the banner on its access:
 * "Planner can read, message and stop any agent on Mac and Devbox. 4 of
 * them run in Full access."
 */
export const wideLine = (view: ViewState, permission: Permission): string => {
	const name = sentence(actorName(view, permission.holder));
	const devices = new Set(permission.devices);
	const reached = all(view, "agent").filter((agent) => {
		const device = agentDevice(view, agent);
		return device !== null && devices.has(device) && !holds(permission.holder, agent.id);
	});
	const full = reached.filter(
		(agent) => (agent.permission?.effective ?? agent.permission?.requested) === "full_access"
	).length;
	const line = t("{{name}} can read, message and stop any agent on {{devices}}.", {
		name,
		devices: listInWords(permission.devices.map((device) => deviceName(view, device))),
	});
	return full === 0
		? line
		: `${line} ${t("{{count}} of them run in Full access.", { count: full })}`;
};

/** Whether `actor` is the agent `agent`. */
const holds = (actor: Actor, agent: AgentId): boolean =>
	actor.kind === "agent" && actor.agent === agent;

/** How a grant reaches an agent. */
export type ReachHow =
	/** The holder started it, or started the agent that did. */
	| "started"
	/** You gave control with a pill in a message. */
	| "pill"
	/** You picked the agent. */
	| "picked"
	/** You picked its project. */
	| "project"
	/** The grant reaches every agent on its devices. */
	| "all";

/** One grant that reaches an agent, as Who can reach this agent lists it. */
export type ReachRow = {
	readonly permission: PermissionId;
	/** Who reaches it. */
	readonly holder: Actor;
	readonly level: AccessLevel;
	readonly how: ReachHow;
	/** The pill's grant, which Take back ends, when it came from a pill. */
	readonly pill: ControlGrant | null;
};

/** How `permission` reaches `target`, if it does, at the highest level it gives. */
const reachOver = (
	view: ViewState,
	permission: Permission,
	target: Agent
): Omit<ReachRow, "pill" | "permission" | "holder"> | null => {
	const ways: { level: AccessLevel; how: ReachHow }[] = [];
	if (target.origin?.permission === permission.id)
		ways.push({ level: "control", how: "started" });
	const reach = grantReach(permission);
	const project = projectOfAgent(view, target.id);
	for (const pick of permission.picks ?? []) {
		const named =
			pick.target.type === "agent"
				? pick.target.agent === target.id
				: project !== null && pick.target.project === project;
		if (!named) continue;
		if (pick.pill != null) ways.push({ level: levelOf(pick), how: "pill" });
		else if (reach === "picked")
			ways.push({
				level: levelOf(pick),
				how: pick.target.type === "agent" ? "picked" : "project",
			});
	}
	const device = agentDevice(view, target);
	if (reach === "all" && device !== null && permission.devices.includes(device))
		ways.push({ level: "control", how: "all" });
	return ways.find((way) => way.level === "control") ?? ways[0] ?? null;
};

/**
 * The grants that reach `target`, from the permissions read and the
 * control the view holds, by holder. A pill's grant the list doesn't hold
 * yet shows from the view. The agent's own grant isn't listed.
 */
export const whoReaches = (
	view: ViewState,
	permissions: readonly Permission[],
	target: Agent
): ReachRow[] => {
	const pills = controlsOver(view, target.id);
	const pillOf = (holder: Actor): ControlGrant | null =>
		holder.kind === "agent"
			? (pills.find((grant) => grant.holder === holder.agent) ?? null)
			: null;
	const rows: ReachRow[] = permissions.flatMap((permission) => {
		if (holds(permission.holder, target.id)) return [];
		const over = reachOver(view, permission, target);
		if (!over) return [];
		const pill = over.how === "pill" ? pillOf(permission.holder) : null;
		return [{ permission: permission.id, holder: permission.holder, ...over, pill }];
	});
	const listed = new Set(rows.map((row) => row.permission));
	for (const grant of pills) {
		if (listed.has(grant.permission)) continue;
		rows.push({
			permission: grant.permission,
			holder: { kind: "agent", agent: grant.holder },
			level: "control",
			how: "pill",
			pill: grant,
		});
	}
	return rows.sort((a, b) => actorName(view, a.holder).localeCompare(actorName(view, b.holder)));
};

/**
 * Whether `holder` already controls `target`: it started it, a grant
 * gives it control, or a pill did, as the permissions read and the view
 * say. An agent the view doesn't hold isn't controlled.
 */
export const alreadyControls = (
	view: ViewState,
	permissions: readonly Permission[],
	holder: AgentId,
	target: AgentId
): boolean => {
	const agent = view.tables.agent.get(target);
	return (
		agent !== undefined &&
		whoReaches(view, permissions, agent).some(
			(row) => holds(row.holder, holder) && row.level === "control"
		)
	);
};

/** How a row reaches the agent, after its level: "Control · from your message, 10:42". */
export const reachRowLine = (
	view: ViewState,
	row: ReachRow,
	target: Agent,
	now: Timestamp
): string => {
	const how = ((): string => {
		switch (row.how) {
			case "started":
				return t("Started it");
			case "pill":
				return row.pill
					? t("From your message, {{time}}", { time: formatWhen(row.pill.pill.at, now) })
					: t("From your message");
			case "picked":
				return t("You picked it");
			case "project": {
				const project = projectOfAgent(view, target.id);
				return t("You picked its project, {{project}}", {
					project:
						(project && view.tables.project.get(project)?.name) ??
						t("A removed project"),
				});
			}
			case "all": {
				const device = agentDevice(view, target);
				return t("Reaches all on {{devices}}", {
					devices: device === null ? t("its devices") : deviceName(view, device),
				});
			}
		}
	})();
	return `${levelLabel(row.level)} · ${how}`;
};
