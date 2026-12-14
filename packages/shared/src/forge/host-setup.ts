// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What signing in to a GitLab host needs besides you: where it is, your
// OAuth application's client ID there, whether to ask only to read, and a
// CA certificate for one whose TLS chains to a CA of your own. The device
// that signs in keeps it with its sign-in, so a form for another device
// starts from what a device already signed in with, and Reset goes back to
// the defaults: GitLab at https://{host}, no client ID yet, reading and
// acting as you, and the system's own roots.

import type { ForgeHostSetup } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";
import { gitlabHostOf } from "./forges";
import { gitlabSignIns } from "./sign-ins";

/** A sign-in's setup with every field filled in, as a form edits it. */
export type HostSetup = {
	readonly url: string;
	readonly clientId: string;
	readonly readOnly: boolean;
	readonly caCert: string | null;
};

/** The most characters a client ID takes, as maxd checks it. */
const MAX_CLIENT_ID = 200;

/** A host: letters, digits, dots and dashes. */
const HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/u;

/** A client ID: letters, digits, dashes, dots and underscores. */
const CLIENT_ID = /^[A-Za-z0-9._-]+$/u;

/** A host as a sign-in names it, in lower case, or null when it isn't one. */
export const hostOf = (text: string): string | null => {
	const host = text
		.trim()
		.toLowerCase()
		.replace(/^https:\/\//u, "")
		.replace(/\/.*$/u, "");
	return HOST.test(host) ? host : null;
};

/** The setup a host starts from. */
export const hostSetupDefaults = (host: string): HostSetup => ({
	url: `https://${host.toLowerCase()}`,
	clientId: "",
	readOnly: false,
	caCert: null,
});

/**
 * The setup a form for `host` starts from: what a device signed in to it
 * with, where one did, else the defaults. A certificate isn't published, so
 * it's chosen again.
 */
export const hostSetupOf = (view: ViewState, host: string): HostSetup => {
	const defaults = hostSetupDefaults(host);
	const signedIn = gitlabSignIns(view).filter(
		(signIn) => signIn.host === host.toLowerCase() && signIn.method !== "glab"
	);
	const first = signedIn[0];
	if (!first) return defaults;
	return {
		...defaults,
		url: first.url,
		clientId: signedIn.find((signIn) => signIn.clientId)?.clientId ?? "",
		readOnly: first.readOnly,
	};
};

/** Whether a setup is the defaults, so Reset has nothing to do. */
export const isDefaultHostSetup = (host: string, setup: HostSetup): boolean => {
	const defaults = hostSetupDefaults(host);
	return (
		setup.url.trim().replace(/\/+$/u, "") === defaults.url &&
		setup.clientId.trim() === "" &&
		setup.readOnly === defaults.readOnly &&
		setup.caCert === null
	);
};

/** Why a host can't be signed in to, or null when it can. */
export const hostProblem = (text: string): string | null =>
	hostOf(text) === null ? t("Type a host, such as gitlab.example.com.") : null;

/** Why an address won't do for `host`, or null when it does. */
export const urlProblem = (host: string, url: string): string | null => {
	const known = gitlabHostOf(url);
	if (!known) return t("Type an https address, such as https://gitlab.example.com.");
	return known.host === host.toLowerCase()
		? null
		: t("That address isn't at {{host}}.", { host: host.toLowerCase() });
};

/** Why a client ID won't do for the device flow, or null when it does. */
export const clientIdProblem = (clientId: string): string | null => {
	const trimmed = clientId.trim();
	if (trimmed === "") return t("Add your OAuth application's client ID to sign in this way.");
	return trimmed.length <= MAX_CLIENT_ID && CLIENT_ID.test(trimmed)
		? null
		: t("That doesn't read as a client ID.");
};

/**
 * What a sign-in sends: the address only when it isn't the default, the
 * client ID only for the device flow, and the certificate where one was
 * chosen.
 */
export const setupToSend = (
	host: string,
	setup: HostSetup,
	deviceFlow: boolean
): ForgeHostSetup => {
	const url = setup.url.trim().replace(/\/+$/u, "");
	const clientId = setup.clientId.trim();
	return {
		...(url !== "" && url !== hostSetupDefaults(host).url ? { url } : {}),
		...(deviceFlow && clientId !== "" ? { client_id: clientId } : {}),
		read_only: setup.readOnly,
		...(setup.caCert ? { ca_cert: setup.caCert } : {}),
	};
};
