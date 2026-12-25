// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A clone in words, for the banner over a folder that's being cloned: how far
// git is, and once it failed what kept it and what you can do about that on
// the device. `maxd` says what git's words mean, and git's own stay beside it.

import type { CloneProblem, Workspace } from "../bindings";
import type { CloneState } from "../data/source";
import { FORGES } from "../forge/forges";
import { gitlabHosts } from "../forge/sign-ins";
import { t } from "../i18n";
import { sentence } from "../status/format";
import type { ViewState } from "../view/replica";
import { deviceName } from "../view/select";
import { cloneLabel } from "../workspaces/state";

import { readAddress } from "./address";

/** Where a clone goes and what it clones, for what to do once it failed. */
export type ClonePlace = {
	/** The device's name. */
	readonly device: string;
	/** The project's remote, which holds no sign-in for one cloned from its address. */
	readonly repo: string | null;
	/** The GitLabs of your own. */
	readonly gitlabs: readonly string[];
};

/** The place of the clone in a workspace. */
export const clonePlace = (view: ViewState, workspace: Workspace): ClonePlace => ({
	device: deviceName(view, workspace.device),
	repo: (workspace.project && view.tables.project.get(workspace.project)?.repo) || null,
	gitlabs: gitlabHosts(view).map((known) => known.host),
});

/** What a clone's banner says: its state, and what you can do about it. */
export type CloneWords = {
	readonly title: string;
	readonly body: string;
	/** A command to run on the device first, in a terminal there. */
	readonly command?: string;
	/** Git's own words, where the body has MaxHQ's. */
	readonly said?: string;
};

// The command that signs a device in to the server of `repo`, with the tool
// each forge has for it, or has git ask on its own.
const signInCommand = ({ repo, gitlabs }: ClonePlace): string | undefined => {
	const read = readAddress(repo ?? "");
	if (!read.ok) return undefined;
	const { host, user, url } = read.address;
	if (user !== null) return `ssh -T ${user}@${host}`;
	if (host === FORGES.github.host) return "gh auth login";
	if (host === FORGES.gitlab.host || gitlabs.includes(host))
		return `glab auth login --hostname ${host}`;
	return `git ls-remote ${url}`;
};

const failedWords = (
	why: CloneProblem | null | undefined,
	place: ClonePlace
): Pick<CloneWords, "body" | "command"> | null => {
	const { device } = place;
	switch (why) {
		case "sign_in":
			return {
				body: t(
					"{{device}} has no sign-in that can read it, or there's no such repository. Check the address, or sign in from a terminal on {{device}}, then Retry.",
					{ device }
				),
				command: signInCommand(place),
			};
		case "not_found":
			return {
				body: t(
					"The server has no such repository, or doesn't show it to the sign-in on {{device}}. Check the address, or sign in there with an account that can read it, then Retry.",
					{ device }
				),
			};
		case "host_key":
			return {
				body: t(
					"SSH on {{device}} doesn't trust that server: it never connected there, or the server's key changed. Connect once from a terminal on {{device}} and check the key, or use the https address.",
					{ device }
				),
				command: signInCommand(place),
			};
		case "network":
			return {
				body: t(
					"{{device}} couldn't reach the server, or lost it on the way. Check its connection, then Retry.",
					{ device }
				),
			};
		case "space":
			return {
				body: t("The disk on {{device}} is full. Make room there, then Retry.", { device }),
			};
		default:
			return null;
	}
};

/** The words for a clone at `place`. */
export const cloneWording = (clone: CloneState, place: ClonePlace): CloneWords => {
	switch (clone.state) {
		case "cloning":
			return clone.stalled
				? {
						title: t("Clone stalled{{value1}}", {
							value1:
								clone.percent === null
									? ""
									: t(" at {{percent}}%", { percent: clone.percent }),
						}),
						body: t(
							"git has said nothing for a while. A slow link can do that, or you can stop it."
						),
					}
				: {
						title: cloneLabel(clone) ?? t("Cloning"),
						body: t("Agents can start in this folder once git is done."),
					};
		case "failed": {
			const title = t("Clone failed");
			const words = failedWords(clone.why, place);
			return words
				? { title, ...words, said: sentence(clone.reason) }
				: {
						title,
						body: t("{{reason}}. Retry runs it again, and Remove forgets the folder.", {
							reason: sentence(clone.reason),
						}),
					};
		}
		case "canceled":
			return {
				title: t("Clone stopped"),
				body: t("Retry runs it again, and Remove forgets the folder."),
			};
	}
};
