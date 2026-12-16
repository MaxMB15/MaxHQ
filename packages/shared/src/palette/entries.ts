// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the command palette lists from the view: the agents on every device,
// the projects, the notes and the devices. The app adds its settings and
// its commands, since those are its own. Before you type, the palette shows
// the agents that need you, the ones you opened last and the commands used
// most.

import type { Agent, AgentId, LinkId, NoteId, ProjectId, Timestamp } from "../bindings";
import type { SettingsPlace } from "../guide/settings-link";
import { t } from "../i18n";
import { CONNECTION_LABEL, deviceLook } from "../status/connection";
import { inboxOf, isSnoozed } from "../view/inbox";
import { notesOf, projectsWithNotes } from "../view/notes";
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

/** Where an entry leads, or what it does. */
export type PaletteTarget =
	| { readonly kind: "agent"; readonly agent: AgentId }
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
		.map((agent) => {
			const workspace = view.tables.workspace.get(agent.workspace);
			const project = workspace?.project
				? view.tables.project.get(workspace.project)?.name
				: undefined;
			const parts = [project, workspace && nameOf(workspace.device), agent.branch];
			return {
				key: agentKey(agent.id),
				title: agent.title,
				detail: parts.filter(Boolean).join(" · "),
				terms: [],
				hint: asks.get(agent.id) ?? shelfOf(agent, now),
				target: { kind: "agent", agent: agent.id },
			};
		});
};

const byName = (a: { readonly name: string }, b: { readonly name: string }): number =>
	a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Every project by name, hidden ones too. Picking one starts an agent in it. */
export const projectEntries = (view: ViewState): Entry[] =>
	all(view, "project")
		.sort(byName)
		.map((project) => ({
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
};

/** A group's heading. */
export const groupTitle = (id: PaletteGroupId): string => t(GROUP_TITLE[id]);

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
