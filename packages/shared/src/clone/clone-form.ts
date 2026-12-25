// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Cloning a repository no device has yet, from its address: the devices that
// can take it, the folder it goes in until you pick another, the repositories
// the field suggests, and what to send or why it can't go yet.

import { CLONE_URL_SINCE, type DeviceId, type Workspace } from "../bindings";
import { folderNameProblem, isPathText, joinPath, parentOf, pathStyleOf } from "../folders/path";
import { t } from "../i18n";
import { deviceOptions, type Option } from "../new-agent/spec";
import { macDevice } from "../settings/logins";
import { listedProjects } from "../view/own-projects";
import { all, type ViewState } from "../view/replica";
import { deviceName, linkForDevice } from "../view/select";
import { cloneOf } from "../workspaces/state";
import { mainFolders } from "../workspaces/worktrees";

import { addressKey, readAddress, type RepoAddress, remoteKey, shownAddress } from "./address";

/** What you typed and picked. What's null follows from the rest. */
export type CloneChoices = {
	/** The address, as typed. */
	readonly typed: string;
	readonly device: DeviceId | null;
	/** The folder it goes in, which may start with `~`. */
	readonly parent: string | null;
	/** The checkout's own folder in that one. */
	readonly name: string | null;
};

/** The empty form. */
export const NO_CLONE: CloneChoices = { typed: "", device: null, parent: null, name: null };

/** The clone to send, or why there isn't one yet. */
export type ClonePlan =
	| {
			readonly ok: true;
			readonly device: DeviceId;
			readonly url: string;
			readonly parent: string;
			readonly name: string;
	  }
	| { readonly ok: false; readonly reason: string };

/** The devices to clone on, with the ones that can't take an address turned off. */
export const cloneDevices = (view: ViewState): Option[] =>
	deviceOptions(view).map((option) => {
		if (option.disabled) return option;
		const takes = (linkForDevice(view, option.value)?.protocol ?? 0) >= CLONE_URL_SINCE;
		return takes ? option : { ...option, detail: t("Update its maxd first"), disabled: true };
	});

/** Whether some device clones from an address now, so there's something to offer. */
export const canClone = (view: ViewState): boolean =>
	cloneDevices(view).some((option) => !option.disabled);

/** The device to clone on: the one you picked while it can, else this Mac, else another. */
export const cloneDevice = (view: ViewState, picked: DeviceId | null): DeviceId | null => {
	const able = cloneDevices(view).filter((option) => !option.disabled);
	const wanted = [picked, macDevice(view)].find((id) => able.some((o) => o.value === id));
	return wanted ?? able[0]?.value ?? null;
};

// The folders on a device that hold a checkout of a project with a remote.
const checkoutsOn = (view: ViewState, device: DeviceId): { path: string; of: Workspace }[] =>
	mainFolders(
		view,
		all(view, "workspace").filter((w) => w.device === device && !cloneOf(w))
	).flatMap((of) => (of.location.type === "folder" ? [{ path: of.location.path, of }] : []));

/**
 * The folder a new checkout on `device` goes in: the one set for new
 * checkouts there, else the one most of your projects are in, else `~/code`.
 */
export const checkoutParent = (view: ViewState, device: DeviceId): string => {
	const set = view.tables.device_settings.get(device)?.checkout_folder;
	if (set) return set;
	const yours = new Set(listedProjects(view).flatMap((p) => (p.repo ? [p.id] : [])));
	const count = new Map<string, number>();
	for (const { path, of } of checkoutsOn(view, device)) {
		const parent = parentOf(path);
		if (parent && of.project && yours.has(of.project))
			count.set(parent, (count.get(parent) ?? 0) + 1);
	}
	const [most] = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	return most?.[0] ?? "~/code";
};

/** The checkout `device` has of the repository already, or undefined for none. */
export const checkoutOf = (
	view: ViewState,
	device: DeviceId,
	address: RepoAddress
): Workspace | undefined => {
	const key = addressKey(address);
	return checkoutsOn(view, device).find(
		({ of }) =>
			of.project !== null && remoteKey(view.tables.project.get(of.project)?.repo) === key
	)?.of;
};

/**
 * The repositories the field suggests: the ones your GitHub App reaches, as
 * the devices that hold it say, and your projects on other devices, less
 * what's on `device` already.
 */
export const repoSuggestions = (view: ViewState, device: DeviceId | null): { name: string }[] => {
	const reached = all(view, "credential").flatMap(({ kind }) =>
		kind.type === "github_app" ? kind.repos : []
	);
	const projects = listedProjects(view).flatMap((project) => project.repo ?? []);
	const here = new Set(
		device === null
			? []
			: checkoutsOn(view, device).map(({ of }) =>
					remoteKey(of.project && view.tables.project.get(of.project)?.repo)
				)
	);
	const found = new Map<string, string>();
	for (const repo of [...projects, ...reached]) {
		const read = readAddress(repo);
		if (!read.ok) continue;
		const key = addressKey(read.address);
		if (!here.has(key) && !found.has(key)) found.set(key, shownAddress(read.address));
	}
	return [...found.values()]
		.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
		.map((name) => ({ name }));
};

/** The choices with what follows from them filled in. */
export type FilledClone = {
	readonly device: DeviceId | null;
	readonly parent: string;
	readonly name: string;
	/** What the address reads as, or why it names no repository. */
	readonly read: ReturnType<typeof readAddress>;
};

/** Fills in what you left open. */
export const fillClone = (view: ViewState, choices: CloneChoices): FilledClone => {
	const device = cloneDevice(view, choices.device);
	const read = readAddress(choices.typed);
	return {
		device,
		parent: choices.parent ?? (device === null ? "" : checkoutParent(view, device)),
		name: choices.name ?? (read.ok ? read.address.name : ""),
		read,
	};
};

/** What cloning would send, or why it can't yet. */
export const planClone = (view: ViewState, filled: FilledClone): ClonePlan => {
	const { device, read } = filled;
	const parent = filled.parent.trim();
	const name = filled.name.trim();
	if (device === null) return { ok: false, reason: t("No connected device can clone yet.") };
	if (!read.ok) return read;
	if (!isPathText(parent))
		return { ok: false, reason: t("Give the folder it goes in as a full path.") };
	const problem = folderNameProblem(name, pathStyleOf(parent));
	if (problem !== null) return { ok: false, reason: problem };
	const path = joinPath(parent, name);
	const taken = all(view, "workspace").some(
		(w) => w.device === device && w.location.type === "folder" && w.location.path === path
	);
	if (taken)
		return {
			ok: false,
			reason: t("{{path}} is already a workspace on {{where}}.", {
				path,
				where: deviceName(view, device),
			}),
		};
	return { ok: true, device, url: read.address.url, parent, name };
};
