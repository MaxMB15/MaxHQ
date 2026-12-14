// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Your sign-ins to GitLab hosts, as each device publishes them. A device
// signs in to each GitLab by itself, through your OAuth application's
// device flow there or a token you made, or reads through glab's own
// login, so a host counts as GitLab once some device says so. The tokens
// stay on the devices; these say only who, how and whether it only reads.

import type {
	CredentialId,
	CredentialKind,
	DeviceId,
	Forge,
	ForgeSignInMethod,
	Project,
	PullKey,
	Timestamp,
} from "../bindings";
import { all, type ViewState } from "../view/replica";
import { gitlabHostOf, keyHost, type KnownHost, type RepoRef, repoOf } from "./forges";

/** A GitLab sign-in credential. */
type GitlabUser = Extract<CredentialKind, { type: "gitlab_user" }>;

/** One device's sign-in to one GitLab host. */
export type GitlabSignIn = {
	/** Its credential, which Forget takes. */
	readonly credential: CredentialId;
	/** The device that holds it. */
	readonly device: DeviceId;
	/** The host, in lower case. */
	readonly host: string;
	/** Where GitLab is, with the path of one installed under it. */
	readonly url: string;
	/** Who it signs in as. */
	readonly login: string;
	/** How the device signed in. */
	readonly method: ForgeSignInMethod;
	/** Whether it only reads, so it doesn't merge or approve. */
	readonly readOnly: boolean;
	/** The OAuth application's client ID, for a device-flow sign-in. */
	readonly clientId: string | null;
	/** Whether the device trusts a CA certificate of your own for the host. */
	readonly customCa: boolean;
	/** GitLab's version there, as it last said. */
	readonly version: string | null;
	/** When a token you gave expires. */
	readonly expiresAt: Timestamp | null;
	/** What last went wrong with it, such as a refused token. */
	readonly problem: string | null;
};

/** Every device's GitLab sign-ins, by host and then device. */
export const gitlabSignIns = (view: ViewState): GitlabSignIn[] =>
	all(view, "credential")
		.flatMap((credential) => {
			if (credential.kind.type !== "gitlab_user") return [];
			const kind: GitlabUser = credential.kind;
			return [
				{
					credential: credential.id,
					device: credential.device,
					host: kind.host,
					url: kind.url,
					login: kind.login,
					method: kind.method,
					readOnly: kind.read_only,
					clientId: kind.client_id ?? null,
					customCa: kind.custom_ca ?? false,
					version: kind.version ?? null,
					expiresAt: kind.expires_at ?? null,
					problem: credential.problem,
				},
			];
		})
		.sort((a, b) => a.host.localeCompare(b.host) || a.device.localeCompare(b.device));

/** The GitLab hosts some device signed in to or reads through glab, each once. */
export const gitlabHosts = (view: ViewState): KnownHost[] => {
	const hosts = new Map<string, KnownHost>();
	for (const signIn of gitlabSignIns(view)) {
		const known = gitlabHostOf(signIn.url);
		if (known && !hosts.has(known.host)) hosts.set(known.host, known);
	}
	return [...hosts.values()];
};

/** The devices signed in to `host`, each once. */
export const devicesSignedInTo = (view: ViewState, host: string): DeviceId[] => [
	...new Set(
		gitlabSignIns(view)
			.filter((signIn) => signIn.host === host.toLowerCase())
			.map((signIn) => signIn.device)
	),
];

/**
 * Whether some device may merge and approve a PR as you: one holding your
 * GitHub sign-in for a GitHub PR, one signed in to the GitLab host not
 * just to read for a merge request.
 */
export const canActAsYou = (view: ViewState, key: PullKey): boolean => {
	if ((key.forge ?? "github") === "github")
		return all(view, "credential").some((credential) => credential.kind.type === "github_user");
	const host = keyHost(key);
	return gitlabSignIns(view).some((signIn) => signIn.host === host && !signIn.readOnly);
};

/** A project's repository, on GitHub, gitlab.com or a GitLab some device reads. */
export const projectRepoRef = (view: ViewState, project: Project): RepoRef | null =>
	repoOf(project.repo, gitlabHosts(view));

/** The forge a project's repository is on, as its device said or else as its remote reads. */
export const projectForge = (view: ViewState, project: Project): Forge | null =>
	project.forge ?? projectRepoRef(view, project)?.forge ?? null;
