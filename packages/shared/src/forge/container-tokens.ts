// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The tokens a device's container workspaces of GitLab projects clone and
// push with. GitLab has nothing like a GitHub App's one-hour token, and
// your own sign-in reaches everything you can, so it never goes into a
// container: a workspace gets a project access token the device makes for
// it with your sign-in, or one you made for the project. How long a token
// lasts, how long before it ends the next is made, and whether it may use
// GitLab's API are kept with the device's settings, since maxd acts on
// them. A maxd from before container tokens keeps none, and each reads as
// its default here.

import {
	CONTAINER_TOKEN_DEFAULTS,
	CONTAINER_TOKENS_SINCE,
	type ContainerTokenSettings,
	type CredentialId,
	type CredentialKind,
	type DeviceId,
	type DeviceSettingChange,
	MAX_CONTAINER_ROTATE_HOURS,
	MAX_CONTAINER_TOKEN_DAYS,
	type Timestamp,
	type WorkspaceId,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { plural } from "../status/format";
import { all, type ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** Whether the maxd on `device` makes containers for GitLab projects. */
export const makesContainerTokens = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= CONTAINER_TOKENS_SINCE;
};

/** A device's container token settings, with its defaults filled in. */
export type ContainerTokenFields = Required<ContainerTokenSettings>;

/** The defaults, as maxd has them: a day, six hours before, with the API. */
export const DEFAULT_CONTAINER_TOKENS: ContainerTokenFields = { ...CONTAINER_TOKEN_DEFAULTS };

/** The most a value set elsewhere may be, as maxd brings each into range. */
export const CONTAINER_TOKEN_LIMITS = {
	days: MAX_CONTAINER_TOKEN_DAYS,
	hours: MAX_CONTAINER_ROTATE_HOURS,
} as const;

/** Settings as a device sent them, with the defaults for what's missing. */
export const filledContainerTokens = (
	kept: ContainerTokenSettings | null | undefined
): ContainerTokenFields => ({ ...DEFAULT_CONTAINER_TOKENS, ...(kept ?? {}) });

/** The device's container token settings, with the defaults for any it leaves out. */
export const containerTokensOf = (view: ViewState, device: DeviceId): ContainerTokenFields =>
	filledContainerTokens(view.tables.device_settings.get(device)?.gitlab_containers);

/** Whether two sets say the same. */
export const sameContainerTokens = (a: ContainerTokenFields, b: ContainerTokenFields): boolean =>
	a.token_days === b.token_days && a.rotate_hours === b.rotate_hours && a.api === b.api;

/** Whether they're the defaults, so Reset to default has nothing to do. */
export const isDefaultContainerTokens = (settings: ContainerTokenFields): boolean =>
	sameContainerTokens(settings, DEFAULT_CONTAINER_TOKENS);

/** The change that sends `settings` to a device. */
export const containerTokensChange = (settings: ContainerTokenFields): DeviceSettingChange => ({
	field: "gitlab_containers",
	value: settings,
});

/** Days a token lasts, to pick from. */
export const TOKEN_DAY_PRESETS = [1, 2, 7] as const;

/** Hours before a token ends that the next is made, to pick from. */
export const ROTATE_HOUR_PRESETS = [1, 6, 12] as const;

/** The presets with `current` among them, so a value set elsewhere shows. */
const withCurrent = (
	offered: readonly number[],
	current: number,
	text: (value: number) => string
): Option[] =>
	(offered.includes(current) ? [...offered] : [...offered, current])
		.sort((a, b) => a - b)
		.map((value) => ({ value: String(value), label: text(value) }));

/** How long a token lasts. */
export const tokenDayOptions = (current: number): Option[] =>
	withCurrent(TOKEN_DAY_PRESETS, current, (days) => plural(days, "day"));

/** How long before a token ends the next is made. */
export const rotateHourOptions = (current: number): Option[] =>
	withCurrent(ROTATE_HOUR_PRESETS, current, (hours) => plural(hours, "hour"));

/** What a container's token may do, as the API switch picks. */
export const scopesOf = (settings: ContainerTokenFields): string[] =>
	settings.api
		? ["read_repository", "write_repository", "api"]
		: ["read_repository", "write_repository"];

/** A container token credential. */
type ProjectTokenKind = Extract<CredentialKind, { type: "gitlab_project" }>;

/** One token a device holds for containers of a GitLab project. */
export type ContainerToken = {
	/** Its credential, which Revoke and Forget take. */
	readonly credential: CredentialId;
	/** The device that holds it. */
	readonly device: DeviceId;
	/** The host, in lower case. */
	readonly host: string;
	/** The project's path. */
	readonly path: string;
	/** The workspace the device made it for, or null for one you gave. */
	readonly workspace: WorkspaceId | null;
	/** Its name on GitLab. */
	readonly name: string | null;
	/** What GitLab lets it do. */
	readonly scopes: readonly string[];
	/** When GitLab ends it. */
	readonly expiresAt: Timestamp | null;
};

/** The tokens `device` holds for containers, by host and project, given ones first. */
export const containerTokens = (view: ViewState, device: DeviceId): ContainerToken[] =>
	all(view, "credential")
		.flatMap((credential) => {
			if (credential.device !== device || credential.kind.type !== "gitlab_project")
				return [];
			const kind: ProjectTokenKind = credential.kind;
			return [
				{
					credential: credential.id,
					device: credential.device,
					host: kind.host,
					path: kind.path,
					workspace: kind.workspace ?? null,
					name: kind.name ?? null,
					scopes: kind.scopes ?? [],
					expiresAt: kind.expires_at ?? null,
				},
			];
		})
		.sort(
			(a, b) =>
				a.host.localeCompare(b.host) ||
				a.path.localeCompare(b.path) ||
				Number(a.workspace !== null) - Number(b.workspace !== null) ||
				(a.name ?? "").localeCompare(b.name ?? "")
		);

/** Why a project path won't do, or null when it reads as one. */
export const projectPathProblem = (path: string): string | null => {
	const parts = path
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.split("/");
	if (parts.length < 2 || parts.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part)))
		return t("Give the project's full path, such as group/app.");
	return null;
};

/** The card's words, for the settings page, its search and the guide. */
export const CONTAINER_TOKEN_WORDS = {
	get group() {
		return t("GitLab containers");
	},
	get hint() {
		return t("A day each, six hours before, by default");
	},
	get groupHint() {
		return t(
			"A container workspace of a GitLab project gets a token for that project alone. This device makes one with your sign-in, which needs the Maintainer role, and Premium on gitlab.com, or uses one you give it. Your own sign-in never goes into a container."
		);
	},
	get days() {
		return t("Each token lasts");
	},
	get daysHint() {
		return t("GitLab ends tokens at midnight UTC, so one lasts up to a day more.");
	},
	get rotate() {
		return t("Make the next one");
	},
	get rotateHint() {
		return t("Before the last one ends, for a container an agent uses.");
	},
	get api() {
		return t("Let agents use GitLab's API");
	},
	get apiHint() {
		return t(
			"glab and opening a merge request through the API need it. Without it agents clone and push, and open a merge request with git push -o merge_request.create."
		);
	},
	get reset() {
		return t("Reset to default");
	},
	get tokens() {
		return t("Container tokens");
	},
	get noTokens() {
		return t("No tokens yet. A container makes its own when it first clones.");
	},
	get give() {
		return t("Give a token for a project");
	},
	get giveHint() {
		return t(
			"A project access token, or a fine-grained token made for that project alone, with write_repository. This device checks it reaches nothing else before it keeps it. Its containers use it instead of making their own."
		);
	},
	get host() {
		return t("Host");
	},
	get path() {
		return t("Project");
	},
	get token() {
		return t("Token");
	},
	get revoke() {
		return t("Revoke");
	},
	get forget() {
		return t("Forget");
	},
	get given() {
		return t("Given by you");
	},
	madeFor(name: string) {
		return t("Made for {{name}}", { name });
	},
};
