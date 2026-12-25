// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the command palette lists from the view: the agents on every device,
// the projects, the notes and the devices. The app adds its settings and
// its commands, since those are its own. Before you type, the palette shows
// the agents that need you, the ones you opened last and the commands used
// most.

import type {
	Agent,
	AgentId,
	ConversationHit,
	ItemId,
	LinkId,
	NoteId,
	ProjectId,
	Timestamp,
} from "../bindings";
import type { SettingsPlace } from "../guide/settings-link";
import { t } from "../i18n";
import { CONNECTION_LABEL, deviceLook } from "../status/connection";
import { formatAgoShort } from "../status/format";
import { inboxOf, isSnoozed } from "../view/inbox";
import { notesOf, projectsWithNotes } from "../view/notes";
import { listedProjects } from "../view/own-projects";
import { all, type ViewState } from "../view/replica";
import {
	deviceName,
	dispatcherHomes,
	isDispatcher,
	linkContext,
	type NeedsYouItem,
	needsYou,
} from "../view/select";

import type {
	PaletteEntry,
	PaletteGroup,
	PaletteGroupId,
	PaletteSource,
	PaletteSourceId,
} from "./rank";

/** A passage of a message, to go to. */
export type MessagePlace = {
	readonly agent: AgentId;
	readonly item: ItemId;
	/** The passage, and where it starts in the message as the app shows it. */
	readonly text: string;
	readonly position: number;
};

/** Where an entry leads, or what it does. */
export type PaletteTarget =
	| { readonly kind: "agent"; readonly agent: AgentId }
	| ({ readonly kind: "message" } & MessagePlace)
	| { readonly kind: "project"; readonly project: ProjectId }
	| { readonly kind: "note"; readonly project: ProjectId; readonly note: NoteId }
	| { readonly kind: "device"; readonly link: LinkId }
	| { readonly kind: "setting"; readonly place: SettingsPlace }
	| { readonly kind: "command"; readonly run: () => void };

/** An entry as the apps list it. */
export type Entry = PaletteEntry<PaletteTarget>;

/** The key an agent's entry goes by. */
const agentKey = (agent: AgentId): string => `agent:${agent}`;

// What the line of an agent that's out of the active list says.
const shelfOf = (agent: Agent, now: Timestamp): string | undefined => {
	const inbox = inboxOf(agent);
	if (inbox.settled) return t("Settled");
	return isSnoozed(inbox, now) ? t("Snoozed") : undefined;
};

// Where an agent works: its project, its device and its branch.
const placeOf = (
	view: ViewState,
	agent: Agent,
	nameOf: (device: string) => string = (device) => deviceName(view, device)
): string => {
	const workspace = view.tables.workspace.get(agent.workspace);
	const project = workspace?.project
		? view.tables.project.get(workspace.project)?.name
		: undefined;
	return [project, workspace && nameOf(workspace.device), agent.branch]
		.filter(Boolean)
		.join(" · ");
};

/**
 * The lead agents on every device: the ones that need you first, the
 * settled ones last, and the latest active first among the rest. A sub-agent or a dispatcher's agent is left out, as in the
 * sidebar, unless it needs you.
 */
export const agentEntries = (
	view: ViewState,
	now: Timestamp,
	waiting: readonly NeedsYouItem[] = needsYou(view, now)
): Entry[] => {
	const homes = dispatcherHomes(view);
	const asks = new Map(waiting.map((item) => [item.agent.id, item.ask]));
	// Each name takes a walk over the links, and many agents share a device.
	const devices = new Map<string, string>();
	const nameOf = (device: string): string => {
		const name = devices.get(device) ?? deviceName(view, device);
		devices.set(device, name);
		return name;
	};
	return all(view, "agent")
		.filter(
			(agent) => asks.has(agent.id) || (agent.parent === null && !isDispatcher(homes, agent))
		)
		.sort(
			(a, b) =>
				Number(asks.has(b.id)) - Number(asks.has(a.id)) ||
				Number(inboxOf(a).settled !== null) - Number(inboxOf(b).settled !== null) ||
				b.last_activity_at - a.last_activity_at ||
				a.id.localeCompare(b.id)
		)
		.map((agent) => ({
			key: agentKey(agent.id),
			title: agent.title,
			detail: placeOf(view, agent, nameOf),
			terms: [],
			hint: asks.get(agent.id) ?? shelfOf(agent, now),
			target: { kind: "agent", agent: agent.id },
		}));
};

/** How many messages the palette shows. */
const MESSAGES_SHOWN = 8;

/**
 * The messages a search across conversations found, best first, under the
 * agent each is in. One whose agent the app doesn't list is left out.
 */
export const messageGroup = (
	view: ViewState,
	hits: readonly ConversationHit[],
	now: Timestamp
): PaletteGroup<PaletteTarget> | null => {
	const entries = hits.flatMap((hit): Entry[] => {
		const agent = view.tables.agent.get(hit.agent);
		if (!agent) return [];
		const { item, text, position } = hit;
		return [
			{
				key: `message:${hit.agent}:${item}`,
				title: agent.title,
				detail: placeOf(view, agent),
				terms: [],
				hint: hit.at === null ? undefined : formatAgoShort(hit.at, now),
				excerpt:
					hit.by === "user"
						? [{ text: `${t("You:")} `, hit: false }, ...hit.excerpt]
						: hit.excerpt,
				target: { kind: "message", agent: hit.agent, item, text, position },
			},
		];
	});
	if (entries.length === 0) return null;
	return { id: "message", entries: entries.slice(0, MESSAGES_SHOWN), total: entries.length };
};

const byName = (a: { readonly name: string }, b: { readonly name: string }): number =>
	a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Your projects by name, hidden ones too. Picking one starts an agent in it. */
export const projectEntries = (view: ViewState): Entry[] =>
	listedProjects(view).map((project) => ({
		key: `project:${project.id}`,
		title: project.name,
		detail: project.repo ?? "",
		terms: [],
		hint: t("New agent"),
		target: { kind: "project", project: project.id },
	}));

/** Every project's live notes. */
export const noteEntries = (view: ViewState): Entry[] =>
	[...projectsWithNotes(view)].flatMap((project) =>
		notesOf(view, project).map((note) => ({
			key: `note:${project}:${note.note}`,
			title: note.shown,
			detail: view.tables.project.get(project)?.name ?? "",
			terms: [],
			target: { kind: "note", project, note: note.note } as const,
		}))
	);

/** Every device the app has a link to, this one first, with its connection. */
export const deviceEntries = (view: ViewState): Entry[] =>
	all(view, "device_link")
		.sort(
			(a, b) =>
				Number(b.route.type === "local") - Number(a.route.type === "local") || byName(a, b)
		)
		.map((link) => ({
			key: `device:${link.id}`,
			title: link.name,
			detail: CONNECTION_LABEL[deviceLook(linkContext(view, link))],
			terms: [],
			target: { kind: "device", link: link.id },
		}));

const GROUP_TITLE: Record<PaletteGroupId, string> = {
	needs: "Needs you",
	recent: "Opened last",
	agent: "Agents",
	project: "Projects",
	note: "Notes",
	device: "Devices",
	command: "Commands",
	setting: "Settings",
	message: "Conversations",
};

/** A group's heading. */
export const groupTitle = (id: PaletteGroupId): string => t(GROUP_TITLE[id]);

/**
 * What a heading says when its group shows only some of what matched, or
 * null. `more` is set when more match than the group could count.
 */
export const groupAside = (
	{ entries, total }: Pick<PaletteGroup<PaletteTarget>, "entries" | "total">,
	more = false
): string | null => {
	const shown = entries.length;
	if (more) return t("First {{shown}}, and more match", { shown });
	return total > shown ? t("First {{shown}} of {{total}}", { shown, total }) : null;
};

/** How many agents you opened last the palette opens with. */
const RECENT_SHOWN = 6;

const entriesOf = (sources: readonly PaletteSource<PaletteTarget>[], id: PaletteSourceId) =>
	sources.flatMap((source) => (source.id === id ? source.entries : []));

/**
 * What shows before you type: the agents that need you, the longest
 * waiting first, the ones you opened last, newest first, and the commonest
 * commands. `current` is the agent you're looking at, which the ones you
 * opened last leave out, so the first of them is the one you came from.
 */
export const startGroups = (
	sources: readonly PaletteSource<PaletteTarget>[],
	{
		waiting,
		recent,
		current,
	}: {
		readonly waiting: readonly NeedsYouItem[];
		readonly recent: readonly AgentId[];
		readonly current: AgentId | null;
	}
): PaletteGroup<PaletteTarget>[] => {
	const agents = new Map(entriesOf(sources, "agent").map((entry) => [entry.key, entry]));
	const pick = (ids: readonly AgentId[]): Entry[] =>
		[...new Set(ids)].flatMap((id) => agents.get(agentKey(id)) ?? []);
	const needs = pick(waiting.map((item) => item.agent.id));
	const opened = pick(recent.filter((id) => id !== current))
		.filter((entry) => !needs.includes(entry))
		.slice(0, RECENT_SHOWN);
	const common = entriesOf(sources, "command").filter((entry) => entry.common);
	const groups = [
		{ id: "needs", entries: needs },
		{ id: "recent", entries: opened },
		{ id: "command", entries: common },
	] as const;
	return groups
		.filter(({ entries }) => entries.length > 0)
		.map(({ id, entries }) => ({ id, entries, total: entries.length }));
};
