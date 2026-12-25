// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which device does what for PRs: the one holding your GitHub sign-in,
// which opens one and does everything you do to one as you, the ones that
// could hold it, and the one that reads a project's PRs. The app picks a
// project's device the same way for `ListPulls`, so a read goes where the
// list came from. On a GitLab host, a device signed in there reads its merge
// requests, and one whose sign-in doesn't only read acts on them as you.

import { t } from "../i18n";

import {
	type DeviceId,
	type ProjectId,
	PULL_ACTS_SINCE,
	type PullSummary,
	type Timestamp,
} from "../bindings";
import { keyHost, type PullHost } from "../forge/forges";
import { gitlabSignIns, projectRepoRef } from "../forge/sign-ins";
import { all, type ViewState } from "../view/replica";
import { deviceName, linkForDevice } from "../view/select";
import { isLive } from "../workspaces/state";

/** Where your GitHub sign-in stands: none, on a device that's offline, or ready. */
export type GithubSignIn =
	| { readonly state: "none" }
	| {
			readonly state: "offline" | "ready";
			/** The device holding it. */
			readonly device: DeviceId;
			/** What the sidebar calls that device. */
			readonly name: string;
			/** Your GitHub login. */
			readonly login: string;
	  };

/** What you do on a forge as yourself. */
export type PullAct = "merge" | "approve" | "open" | "rerun" | "review";

const NEEDS_GITHUB: Record<PullAct, () => string> = {
	merge: () => t("Sign in to GitHub in Settings to merge here."),
	approve: () => t("Sign in to GitHub in Settings to approve here."),
	open: () => t("Sign in to GitHub in Settings to open pull requests here."),
	rerun: () => t("Sign in to GitHub in Settings to run checks again here."),
	review: () => t("Sign in to GitHub in Settings to comment and review here."),
};

const NEEDS_DEVICE: Record<PullAct, (name: string) => string> = {
	merge: (name) => t("Merging needs {{name}}, which is offline.", { name }),
	approve: (name) => t("Approving needs {{name}}, which is offline.", { name }),
	open: (name) => t("Opening one needs {{name}}, which is offline.", { name }),
	rerun: (name) => t("Running checks again needs {{name}}, which is offline.", { name }),
	review: (name) => t("Commenting needs {{name}}, which is offline.", { name }),
};

/**
 * Why your sign-in can't do `act` now, or null when it can: there's none,
 * or the device holding it is offline.
 */
export const signInReason = (signIn: GithubSignIn, act: PullAct): string | null => {
	if (signIn.state === "none") return NEEDS_GITHUB[act]();
	return signIn.state === "offline" ? NEEDS_DEVICE[act](signIn.name) : null;
};

/**
 * Where your sign-in that acts on a PR stands: your GitHub sign-in for a
 * GitHub PR, and for a merge request a sign-in to its GitLab host that
 * doesn't only read. `read_only` is a host every device only reads.
 */
export type PullSignIn = GithubSignIn | { readonly state: "read_only" };

/**
 * Why your sign-in can't do `act` at `at` now, or null when it can, in the
 * words of the forge there.
 */
export const pullSignInReason = (at: PullHost, signIn: PullSignIn, act: PullAct): string | null => {
	const host = keyHost(at);
	if (signIn.state === "read_only")
		return act === "open"
			? t(
					"Your sign-in to {{host}} only reads. Sign in again without Read only to open merge requests here.",
					{ host }
				)
			: t(
					"Your sign-in to {{host}} only reads. Sign in again without Read only to merge and approve here.",
					{ host }
				);
	if (signIn.state === "none" && (at.forge ?? "github") !== "github")
		return act === "open"
			? t("Sign in to {{host}} in Settings to open merge requests here.", { host })
			: t("Sign in to {{host}} in Settings to merge and approve here.", { host });
	return signInReason(signIn, act);
};

/** The GitHub login a device holds and when it stored it, if it holds one. */
export const githubLoginOn = (
	view: ViewState,
	device: DeviceId
): { readonly login: string; readonly storedAt: Timestamp } | undefined => {
	for (const credential of all(view, "credential")) {
		if (credential.device === device && credential.kind.type === "github_user") {
			return { login: credential.kind.login, storedAt: credential.stored_at };
		}
	}
	return undefined;
};

/** A device that could hold your GitHub sign-in, for the holder picker. */
export type SignInDevice = { readonly device: DeviceId; readonly name: string };

/** Your GitHub sign-in, from the device whose credentials hold it, a live one first. */
export const githubSignIn = (view: ViewState, now: Timestamp): GithubSignIn => {
	const held = all(view, "credential").flatMap((credential) =>
		credential.kind.type === "github_user"
			? [{ device: credential.device, login: credential.kind.login }]
			: []
	);
	const live = held.find((one) => isLive(view, one.device, now));
	const holder = live ?? held[0];
	if (!holder) return { state: "none" };
	return {
		state: live ? "ready" : "offline",
		device: holder.device,
		name: deviceName(view, holder.device),
		login: holder.login,
	};
};

/**
 * Your sign-in that acts at `at`, which a PR's key or its repository says:
 * your GitHub sign-in on GitHub, else the sign-ins to the GitLab host that
 * don't only read, from a live device first.
 */
export const pullSignIn = (view: ViewState, now: Timestamp, at: PullHost): PullSignIn => {
	if ((at.forge ?? "github") === "github") return githubSignIn(view, now);
	const host = keyHost(at);
	const signedIn = gitlabSignIns(view).filter((signIn) => signIn.host === host);
	const acting = signedIn.filter((signIn) => !signIn.readOnly);
	const live = acting.find((signIn) => isLive(view, signIn.device, now));
	const holder = live ?? acting[0];
	if (!holder) return signedIn.length > 0 ? { state: "read_only" } : { state: "none" };
	return {
		state: live ? "ready" : "offline",
		device: holder.device,
		name: deviceName(view, holder.device),
		login: holder.login,
	};
};

/** Whether the device ready to act as you runs a `maxd` from before protocol `since`. */
export const holderBefore = (view: ViewState, signIn: PullSignIn, since: number): boolean => {
	if (signIn.state !== "ready") return false;
	const protocol = linkForDevice(view, signIn.device)?.protocol;
	return protocol != null && protocol < since;
};

/**
 * The login you comment on and review a PR at `at` as, or null while your
 * sign-in can't or the device that holds it is too old to.
 */
export const reviewerAt = (view: ViewState, now: Timestamp, at: PullHost): string | null => {
	const signIn = pullSignIn(view, now, at);
	if (signIn.state !== "ready" || holderBefore(view, signIn, PULL_ACTS_SINCE)) return null;
	return signIn.login;
};

/** The live devices whose `maxd` can hold your GitHub sign-in, by name. */
export const signInDevices = (view: ViewState, now: Timestamp): SignInDevice[] =>
	all(view, "device_link")
		.flatMap((link) =>
			link.device && link.capabilities?.github_user === true && isLive(view, link.device, now)
				? [{ device: link.device, name: deviceName(view, link.device) }]
				: []
		)
		.sort((a, b) => a.name.localeCompare(b.name));

/** Whether a device holds a GitHub App, which its PR reads go through. */
const holdsApp = (view: ViewState, device: DeviceId): boolean =>
	all(view, "credential").some((c) => c.device === device && c.kind.type === "github_app");

/**
 * Whether a device holds what reads a project's PRs: a sign-in to its
 * GitLab host for a project there, else a GitHub App.
 */
const readsProject = (view: ViewState, device: DeviceId, gitlabHost: string | null): boolean =>
	gitlabHost === null
		? holdsApp(view, device)
		: gitlabSignIns(view).some(
				(signIn) => signIn.device === device && signIn.host === gitlabHost
			);

/**
 * The device that reads a project's PRs: of those with a checkout of it, a
 * live one first, then one whose `maxd` reads PRs, then one with what
 * reads its forge, a GitHub App or a sign-in to its GitLab host. Undefined
 * when no device has the project.
 */
export const pullsDevice = (
	view: ViewState,
	project: ProjectId,
	now: Timestamp
): DeviceId | undefined => {
	const devices = new Set(
		all(view, "workspace")
			.filter((w) => w.project === project)
			.map((w) => w.device)
	);
	const record = view.tables.project.get(project);
	const repo = record ? projectRepoRef(view, record) : null;
	const gitlabHost = repo?.forge === "gitlab" ? repo.host : null;
	const rank = (device: DeviceId) =>
		[
			!isLive(view, device, now),
			linkForDevice(view, device)?.capabilities?.pulls !== true,
			!readsProject(view, device, gitlabHost),
		].map(Number);
	return [...devices].sort((a, b) => {
		const [ra, rb] = [rank(a), rank(b)];
		const i = ra.findIndex((v, n) => v !== rb[n]);
		return i >= 0 ? ra[i]! - rb[i]! : a < b ? -1 : a > b ? 1 : 0;
	})[0];
};

/**
 * The device to read one PR from: that of a live agent it's linked to,
 * else the project's.
 */
export const pullDevice = (
	view: ViewState,
	pull: PullSummary,
	project: ProjectId,
	now: Timestamp
): DeviceId | undefined => {
	for (const id of pull.agents) {
		const agent = view.tables.agent.get(id);
		const device = agent && view.tables.workspace.get(agent.workspace)?.device;
		if (device && isLive(view, device, now)) return device;
	}
	return pullsDevice(view, project, now);
};
