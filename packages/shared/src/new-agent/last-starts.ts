// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you picked the last time you started an agent, so the New agent form
// starts from it: by project, and by device for a project you haven't
// started one in. Each app keeps its own. It holds only what you picked, so
// a default you left alone still follows the device's settings. A mode comes
// back only in the very place you picked it for, so Full access in a
// project's container never carries over to its folder on your Mac, or to
// another project. Where a priority list says what new agents run on, the
// last login, model and effort level stay out.

import type { AccountId, DeviceId, PermissionMode, ProjectId, WorkspaceId } from "../bindings";
import { type PrefStorage, type StoredValue, storedValue } from "../lib/kept-pref";
import { MODES } from "../settings/permission";
import { listFor } from "../settings/priority-list";
import type { ViewState } from "../view/replica";

import { type Choices, resolve, type Resolved, workspaceOptions } from "./spec";

/** The agent you picked on a device, null for each part you left alone. */
export type DevicePicks = {
	readonly account: AccountId | null;
	readonly model: string | null;
	readonly effort: string | null;
};

/** What you picked in a project. */
export type ProjectPicks = DevicePicks & {
	readonly workspace: WorkspaceId | null;
	readonly worktree: boolean | null;
	/** The mode, and the workspace it was picked for. */
	readonly mode: PermissionMode | null;
	readonly modeIn: WorkspaceId | null;
};

/** The last starts, the newest of each last. */
export type LastStarts = {
	/** The project you last started an agent in. */
	readonly project: ProjectId | null;
	readonly projects: Readonly<Record<ProjectId, ProjectPicks>>;
	readonly devices: Readonly<Record<DeviceId, DevicePicks>>;
};

/** Before the first start. */
export const NO_STARTS: LastStarts = { project: null, projects: {}, devices: {} };

// Bump when the kept shape changes, so an old one reads as no starts.
const VERSION = 1;

// The most projects and devices kept, so the text stays small.
const MOST = 100;

const record = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

const devicePicks = (value: unknown): DevicePicks => {
	const { account, model, effort } = record(value);
	return { account: text(account), model: text(model), effort: text(effort) };
};

const projectPicks = (value: unknown): ProjectPicks => {
	const { workspace, worktree, mode, modeIn } = record(value);
	return {
		...devicePicks(value),
		workspace: text(workspace),
		worktree: typeof worktree === "boolean" ? worktree : null,
		mode: MODES.find((known) => known === mode) ?? null,
		modeIn: text(modeIn),
	};
};

const each = <T>(value: unknown, read: (value: unknown) => T): Record<string, T> =>
	Object.fromEntries(Object.entries(record(value)).map(([id, picks]) => [id, read(picks)]));

/** Reads the kept starts, with null for each part that doesn't check out. */
export const readLastStarts = (kept: string | null): LastStarts => {
	const saved = record(kept === null ? null : JSON.parse(kept));
	if (saved.version !== VERSION) return NO_STARTS;
	return {
		project: text(saved.project),
		projects: each(saved.projects, projectPicks),
		devices: each(saved.devices, devicePicks),
	};
};

/** The starts kept in `storage`. */
export const lastStartsIn = (storage: PrefStorage): StoredValue<LastStarts> =>
	storedValue({
		storage,
		read: readLastStarts,
		write: (starts) => JSON.stringify({ version: VERSION, ...starts }),
		what: () => "what you picked for a new agent",
	});

// A model and an effort belong to the login they were picked for.
const withAgent = (choices: Choices, last: DevicePicks | undefined): Choices => {
	if (!last || (choices.account !== null && choices.account !== last.account)) return choices;
	return {
		...choices,
		account: choices.account ?? last.account,
		model: choices.model ?? last.model,
		effort: choices.effort ?? last.effort,
	};
};

/**
 * The choices with what you left open filled from the last start in their
 * project, or in the last project when none is picked. The balancer weighs
 * what's still open after this.
 */
export const withProjectPicks = (
	view: ViewState,
	choices: Choices,
	starts: LastStarts
): Choices => {
	if (choices.place === "folder") return choices;
	const asked = { ...choices, project: choices.project ?? starts.project };
	const { project } = resolve(view, asked);
	const last = project === null ? undefined : starts.projects[project];
	if (!last) return asked;
	// A checkout that's gone or can't be reached leaves the place open.
	const there = workspaceOptions(view, project!).find((o) => o.value === last.workspace);
	const placed = {
		...asked,
		workspace: choices.workspace ?? (there?.disabled === false ? there.value : null),
		worktree: choices.worktree ?? last.worktree,
	};
	// Where there's a priority list, that says what runs.
	const { device } = resolve(view, placed);
	return listFor(view, project, device).length > 0 ? placed : withAgent(placed, last);
};

/**
 * The rest, once the place is known, given the balancer's pick: the mode you
 * last picked for that very workspace, and the agent you last picked on its
 * device where that's still open.
 */
export const withPlacePicks = (
	view: ViewState,
	choices: Choices,
	starts: LastStarts,
	balanced: DeviceId | null
): Choices => {
	const { device, project, workspace } = resolve(view, choices, balanced);
	if (device === null) return choices;
	const last = project === null ? undefined : starts.projects[project];
	const same = workspace !== undefined && last?.modeIn === workspace.id;
	return {
		...(listFor(view, project, device).length > 0
			? choices
			: withAgent(choices, starts.devices[device])),
		mode: choices.mode ?? (same ? last.mode : null),
	};
};

/** Both together, as the form shows them. */
export const filledChoices = (
	view: ViewState,
	choices: Choices,
	starts: LastStarts,
	balanced: DeviceId | null
): Choices => withPlacePicks(view, withProjectPicks(view, choices, starts), starts, balanced);

const put = <T>(kept: Readonly<Record<string, T>>, id: string, picks: T): Record<string, T> => {
	const others = Object.entries(kept).filter(([other]) => other !== id);
	return Object.fromEntries([...others, [id, picks]].slice(-MOST));
};

/** The starts after one more: the choices it was made with, and what they came to. */
export const withStart = (
	starts: LastStarts,
	choices: Choices,
	{ project, workspace: place, device }: Pick<Resolved, "project" | "workspace" | "device">
): LastStarts => {
	if (device === null) return starts;
	const { account, model, effort, workspace, worktree, mode } = choices;
	const agent = { account, model, effort };
	return {
		project: project ?? starts.project,
		projects:
			project === null
				? starts.projects
				: put(starts.projects, project, {
						...agent,
						workspace,
						worktree,
						mode,
						modeIn: place?.id ?? null,
					}),
		devices: put(starts.devices, device, agent),
	};
};
