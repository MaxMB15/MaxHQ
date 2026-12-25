// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which of an agent's notifications reach you: everything, only what waits
// on you, or nothing. The agent's own `maxd` settles it, from your pick for
// the agent, what the agent that started it asked for, and the project's
// and the device's settings, and shows the answer on the agent. What alerts
// and what counts on the badge at each level comes from the same rules, in
// NOTIFY_REACHES, so a view only reads and never decides. Here are the words for it, the
// choices the menus and settings offer, and what they change.

import {
	type Agent,
	type AgentId,
	type DeviceId,
	NOTIFY_DEFAULTS,
	NOTIFY_REACHES,
	type NotifyLevel,
	type NotifySettings,
	type ProjectId,
	type PushKind,
	QUIET_AGENTS_SINCE,
} from "../bindings";
import { failureOf } from "../data/failure";
import type { DataSource } from "../data/source";
import { t } from "../i18n";
import type { BadgeReason } from "../view/badge";
import { inboxOf } from "../view/inbox";
import type { ViewState } from "../view/replica";
import { actorName, linkForDevice } from "../view/select";

/** The levels, from the most to the fewest notifications. */
export const NOTIFY_LEVELS: readonly NotifyLevel[] = ["everything", "needs_you", "nothing"];

/** What each level is called, in a menu and in settings. */
export const LEVEL_LABEL: Record<NotifyLevel, string> = {
	get everything() {
		return t("Everything");
	},
	get needs_you() {
		return t("Only when it needs you");
	},
	get nothing() {
		return t("Nothing");
	},
};

/** The levels as a picker's options, with a word or two for a narrow one. */
export const levelOptions = (): {
	readonly value: NotifyLevel;
	readonly label: string;
	readonly short: string;
}[] =>
	NOTIFY_LEVELS.map((value) => ({
		value,
		label: LEVEL_LABEL[value],
		short: value === "needs_you" ? t("Needs you") : LEVEL_LABEL[value],
	}));

/**
 * Which of the agent's notifications reach you: your pick at once, even
 * before its device heard of it, and else what its device settled.
 */
export const notifyLevel = (agent: Agent): NotifyLevel =>
	inboxOf(agent).notify ?? agent.notify?.level ?? "everything";

/** Whether an agent that wants you for `reason` counts on the badge and in the bell. */
export const countsFor = (agent: Agent, reason: BadgeReason): boolean =>
	(NOTIFY_REACHES[notifyLevel(agent)].counts as readonly BadgeReason[]).includes(reason);

/**
 * Whether an alert of this kind about the agent reaches you, for a phone
 * that's open and buzzes by itself. A sub-agent follows its lead.
 */
export const alertsFor = (view: ViewState, agent: Agent, kind: PushKind): boolean => {
	let lead = agent;
	for (let up = lead.parent; up !== null; up = lead.parent) {
		const parent = view.tables.agent.get(up);
		if (!parent || parent === lead) break;
		lead = parent;
	}
	return (NOTIFY_REACHES[notifyLevel(lead)].alerts as readonly PushKind[]).includes(kind);
};

/** Whether a device's `maxd` settles who hears its agents, by the last version its link had. */
export const settlesNotify = (view: ViewState, device: DeviceId | undefined): boolean =>
	device !== undefined && (linkForDevice(view, device)?.protocol ?? 0) >= QUIET_AGENTS_SINCE;

const deviceOf = (view: ViewState, agent: Agent): DeviceId | undefined =>
	view.tables.workspace.get(agent.workspace)?.device;

/** What reaches you without a pick of yours, and what settled that. */
const settledText = (view: ViewState, agent: Agent): string => {
	const level = LEVEL_LABEL[notifyLevel(agent)];
	switch (agent.notify?.by) {
		case "starter":
			return agent.origin
				? t("{{level}}, as {{name}} asked when it started this agent", {
						level,
						name: actorName(view, agent.origin.by),
					})
				: t("{{level}}, as the agent that started it asked", { level });
		case "unheard":
			return t("{{level}}, as the agent that started it can't hear it", { level });
		case "program":
			return t("{{level}}, as the program that started it asked", { level });
		case "ignored":
			return t("{{level}}, as you ignored its place", { level });
		case "project":
			return t("{{level}}, as its project is set", { level });
		case "elsewhere":
			return t("{{level}}, as it runs outside your projects", { level });
		default:
			return t("{{level}}, as its project and device are set", { level });
	}
};

/** The quiet mark on an agent's row. */
export type QuietMark = {
	readonly level: Exclude<NotifyLevel, "everything">;
	/** All it says, such as "Quiet, started by Release checklist". */
	readonly text: string;
	/** What a screen reader adds to the agent's name, which it reads for every row. */
	readonly spoken: string;
};

/**
 * The mark for an agent turned down by itself, by you or by who started
 * it. One that only follows its project's or device's setting has none, as
 * every agent there would.
 */
export const quietMark = (view: ViewState, agent: Agent): QuietMark | null => {
	const level = notifyLevel(agent);
	if (level === "everything" || agent.parent !== null) return null;
	const own = inboxOf(agent).notify != null;
	const by = own ? "you" : agent.notify?.by;
	const spoken = level === "nothing" ? t("Quiet") : t("Notifies you only when it needs you");
	switch (by) {
		case "you":
			return { level, text: spoken, spoken };
		case "unheard":
			return {
				level,
				text: t(
					"Quiet, but the agent that started it can't hear it, so its prompts come to you"
				),
				spoken,
			};
		case "program":
			return { level, text: t("Quiet, as the program that started it asked"), spoken };
		case "starter": {
			const name = agent.origin ? actorName(view, agent.origin.by) : null;
			// One turned down with its starter tells you only when it needs you.
			const quiet = level === "nothing" && name !== null;
			return {
				level,
				text: quiet ? t("Quiet, started by {{name}}", { name }) : spoken,
				spoken,
			};
		}
		default:
			return null;
	}
};

/** One choice for some agents: a level, or null to leave it to their settings. */
export type NotifyChoice = {
	readonly level: NotifyLevel | null;
	readonly label: string;
	/** What the choice comes to, for one that isn't a level by itself. */
	readonly detail?: string;
};

/** What a menu offers for some agents' notifications. */
export type NotifyMenu = {
	readonly agents: readonly AgentId[];
	readonly choices: readonly NotifyChoice[];
	/** Your pick, null when they're left to their settings, or "mixed". */
	readonly picked: NotifyLevel | null | "mixed";
	/** What reaches you now, in a word or two. */
	readonly now: string;
};

/**
 * The choices for these lead agents, or null when one runs on a device
 * whose `maxd` has none.
 */
export const notifyMenu = (view: ViewState, targets: readonly Agent[]): NotifyMenu | null => {
	const [first] = targets;
	if (!first || !targets.every((agent) => settlesNotify(view, deviceOf(view, agent)))) {
		return null;
	}
	const picks = new Set(targets.map((agent) => inboxOf(agent).notify ?? null));
	const levels = new Set(targets.map(notifyLevel));
	const picked = picks.size > 1 ? "mixed" : (inboxOf(first).notify ?? null);
	const settled =
		targets.length > 1 || picked !== null
			? t("What its project and device say")
			: settledText(view, first);
	return {
		agents: targets.map((agent) => agent.id),
		choices: [
			{ level: null, label: t("Default"), detail: settled },
			...NOTIFY_LEVELS.map((level) => ({ level, label: LEVEL_LABEL[level] })),
		],
		picked,
		now: levels.size > 1 ? t("Mixed") : LEVEL_LABEL[notifyLevel(first)],
	};
};

/** A device's settings for who hears its agents, with the defaults filled in. */
export const filledNotify = (kept: NotifySettings | undefined): Required<NotifySettings> => ({
	...NOTIFY_DEFAULTS,
	...kept,
});

/** Whether two devices' settings for it say the same. */
export const sameNotify = (
	a: NotifySettings | undefined,
	b: NotifySettings | undefined
): boolean => {
	const [one, other] = [filledNotify(a), filledNotify(b)];
	return (
		one.agents === other.agents &&
		one.elsewhere === other.elsewhere &&
		one.quiet_agents === other.quiet_agents
	);
};

/** The words for a device's settings, the same on the desktop and the phone. */
export const NOTIFY_WORDS = {
	get group() {
		return t("Which agents notify you");
	},
	get hint() {
		return t("Everything by default");
	},
	get agentsHint() {
		return t(
			"For the bell, the badge, this device's notifications and your phones. An agent or a project can have its own choice in its menu. A quiet agent stays in the sidebar, and one that waits on you still shows under Needs you."
		);
	},
	get agents() {
		return t("Agents notify you about");
	},
	get elsewhere() {
		return t("Sessions outside your projects");
	},
	get elsewhereHint() {
		return t(
			"Ones nobody started in MaxHQ, such as a script's in a temporary folder. A program can start its own with MAXHQ_NOTIFY=none to have none of them notify you."
		);
	},
	get quiet() {
		return t("Agents may start quiet agents");
	},
	get quietHint() {
		return t(
			"For tests and helpers: their notifications go to the agent that started them. Off, you get them too."
		);
	},
};

/** The devices that have the project and settle who hears their agents. */
const projectDevices = (view: ViewState, project: ProjectId): DeviceId[] => {
	const devices = new Set<DeviceId>();
	for (const workspace of view.tables.workspace.values()) {
		if (workspace.project === project) devices.add(workspace.device);
	}
	return [...devices].filter((device) => settlesNotify(view, device));
};

/** What a project's menu and settings offer, or null when no device of its settles it. */
export type ProjectNotify = {
	/** Its choice, null for each device's own, or "mixed" when devices differ. */
	readonly picked: NotifyLevel | null | "mixed";
	readonly choices: readonly NotifyChoice[];
	readonly devices: readonly DeviceId[];
};

/** The project's choice, which goes for its agents on every device. */
export const projectNotify = (view: ViewState, project: ProjectId): ProjectNotify | null => {
	const devices = projectDevices(view, project);
	if (devices.length === 0) return null;
	const kept = new Set(
		devices.map((device) => {
			const settings = [...view.tables.project_settings.values()].find(
				(one) => one.project === project && one.device === device
			);
			return settings?.notify ?? null;
		})
	);
	const [only = null] = kept;
	return {
		picked: kept.size > 1 ? "mixed" : only,
		choices: [
			{ level: null, label: t("Default"), detail: t("What its device says") },
			...NOTIFY_LEVELS.map((level) => ({ level, label: LEVEL_LABEL[level] })),
		],
		devices,
	};
};

/** Sets the project's choice on every device that has it. Gives why one refused, if one did. */
export const pickProjectNotify = async (
	source: Pick<DataSource, "setProjectNotify">,
	project: ProjectId,
	devices: readonly DeviceId[],
	level: NotifyLevel | null
): Promise<string | null> => {
	const failures = await Promise.all(
		devices.map(async (device) => {
			try {
				return failureOf(await source.setProjectNotify(device, project, level));
			} catch (error) {
				console.warn("Couldn't save a project's notifications", error);
				return t("Couldn't save it. Try again.");
			}
		})
	);
	return failures.find((failure) => failure !== null) ?? null;
};
