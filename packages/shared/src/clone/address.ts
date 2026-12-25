// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What you type or paste for a repository to clone, read into the address git
// gets: an https or ssh one, GitHub's owner/name, or a page on a forge, such
// as a pull request's or a file's, whose repository it takes out. A name, a
// password or a token in it stays here, and so does what would run a program
// or read a folder. `maxd` checks the address again before git sees it, in
// crates/core/src/clone_url.rs, and both sides test the ones in
// crates/daemon/fixtures/clone-addresses.json so they can't drift.

import { FORGES } from "../forge/forges";
import { t } from "../i18n";

/** A repository's address, as git gets it. */
export type RepoAddress = {
	readonly url: string;
	/** The server, without a port. */
	readonly host: string;
	/** The user it signs in as over ssh, or null over https. */
	readonly user: string | null;
	/** Its path on the server, without `.git`. */
	readonly path: string;
	/** The folder its checkout gets, or empty when its name makes none. */
	readonly name: string;
	/** Whether a sign-in or a token was in it and was left out. */
	readonly hadSecret: boolean;
};

/** What the text names, or why it names no repository yet. */
export type AddressRead =
	| { readonly ok: true; readonly address: RepoAddress }
	| { readonly ok: false; readonly reason: string };

const no = (reason: string): AddressRead => ({ ok: false, reason });

const kinds = () => no(t("Give an https or ssh address, or owner/name on GitHub."));
const odd = () => no(t("That isn't an address git can clone from."));

/** The characters an address may have, as `maxd` takes them. */
const PLAIN = /^[A-Za-z0-9\-._~/%+@,=:]+$/u;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const USER = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/u;
const GITHUB_NAME = /^[\w-]+\/[\w.-]+$/u;

/** A name in a path that leads out of it, however it's written. */
const CLIMBS = /^(?:\.|%2e){1,2}$/iu;
/** A `%` that stands for no character, or for a control one. */
const ODD_PERCENT = /%(?![0-9a-f]{2})|%[01][0-9a-f]|%7f/iu;

/** The servers whose repositories are always two names deep. */
const TWO_DEEP: ReadonlySet<string> = new Set([
	FORGES.github.host,
	"bitbucket.org",
	"codeberg.org",
]);
/** The servers that take `.git` after a name, which their own addresses have. */
const WITH_GIT: ReadonlySet<string> = new Set([FORGES.github.host, FORGES.gitlab.host]);
const KNOWN: ReadonlySet<string> = new Set([...TWO_DEEP, ...WITH_GIT]);

/** What follows a repository in the address of one of its pages. */
const PAGES: ReadonlySet<string> = new Set([
	"blob",
	"commit",
	"commits",
	"issues",
	"merge_requests",
	"pull",
	"pull-requests",
	"pulls",
	"releases",
	"src",
	"tree",
]);

const withoutGit = (name: string): string => name.replace(/\.git$/u, "");

/**
 * The folder a repository called `name` gets, as `maxd` names one for a
 * project. It has no dot at its start: a stranger's `.ssh` would pass for the
 * folder of that name.
 */
const folderFor = (name: string): string => {
	let plain = name;
	try {
		plain = decodeURIComponent(name);
	} catch {
		// It stays as it's written.
	}
	return plain
		.replace(/[/\\:*?"<>|\s]/gu, "-")
		.slice(0, 100)
		.replace(/^[.\- ]+|[.\- ]+$/gu, "");
};

const lastName = (path: string): string => path.split("/").filter(Boolean).at(-1) ?? "";

/** The names of a page's address that are the repository's own. */
const repositoryIn = (host: string, names: readonly string[]): readonly string[] => {
	const git = names.findIndex((name) => name.length > 4 && name.endsWith(".git"));
	if (git >= 0) return names.slice(0, git + 1);
	if (TWO_DEEP.has(host)) return names.slice(0, 2);
	// GitLab puts a dash before every page of a project.
	const page = names.indexOf("-");
	if (page > 1) return names.slice(0, page);
	return names.length > 3 && PAGES.has(names[2]!) ? names.slice(0, 2) : names;
};

/** An address on the web, after its scheme. */
const onWeb = (rest: string, encrypted: boolean): AddressRead => {
	const [bare = "", ...after] = rest.split(/[?#]/u);
	const slash = bare.indexOf("/");
	const server = (slash < 0 ? bare : bare.slice(0, slash)).toLowerCase();
	const [, login, address = ""] = /^(?:(.*)@)?(.*)$/u.exec(server) ?? [];
	const [name = "", port] = address.split(":");
	const known = name.replace(/^www\./u, "");
	const host = KNOWN.has(known) ? known : name;
	if (!encrypted && !KNOWN.has(host))
		return no(t("An http address isn't encrypted. Use its https one."));
	const names = repositoryIn(host, slash < 0 ? [] : bare.slice(slash).split("/").filter(Boolean));
	if (names.length < (KNOWN.has(host) ? 2 : 1)) return no(t("That address names no repository."));
	const written = names.join("/");
	const path = withoutGit(written);
	const url = `https://${port ? `${host}:${port}` : host}/${WITH_GIT.has(host) ? `${path}.git` : written}`;
	return whole({
		url,
		host,
		user: null,
		path,
		name: folderFor(lastName(path)),
		// A query on a page is only where on it, such as `?plain=1`.
		hadSecret: login !== undefined || (after.length > 0 && written.endsWith(".git")),
	});
};

/** An address over ssh, given how it's put together again. */
const overSsh = (
	user: string | null,
	host: string,
	path: string,
	hadSecret: boolean,
	put: (user: string, path: string) => string
): AddressRead => {
	if (user !== null && !USER.test(user)) return odd();
	const kept = path.replace(/\/+$/u, "");
	const bare = withoutGit(kept).replace(/^\/+/u, "");
	return whole({
		url: put(user === null ? "" : `${user}@`, kept),
		host: host.replace(/:\d+$/u, ""),
		user,
		path: bare,
		name: folderFor(lastName(bare)),
		hadSecret,
	});
};

/** The address, once all of it is as plain as `maxd` takes it. */
const whole = (address: RepoAddress): AddressRead => {
	const { url, host, path } = address;
	const port = /^(?:https|ssh):\/\/[^/]*:(\d*)\//u.exec(url)?.[1];
	const fine =
		HOST.test(host) &&
		PLAIN.test(url) &&
		path !== "" &&
		!ODD_PERCENT.test(path) &&
		!path.split("/").some((name) => CLIMBS.test(name)) &&
		(port === undefined ||
			(/^\d{1,5}$/u.test(port) && Number(port) > 0 && Number(port) < 65_536));
	return fine ? { ok: true, address } : odd();
};

/** The repository that what you typed names, or why it names none. */
export const readAddress = (typed: string): AddressRead => {
	// The whole command, as a forge's page has you copy it.
	const text = typed.trim().replace(/^git clone (?=[^-\s]\S*$)/u, "");
	if (text === "" || text.startsWith("-")) return kinds();
	if (/\s/u.test(text)) return no(t("An address has no spaces in it."));
	const [, scheme, rest = ""] = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/iu.exec(text) ?? [];
	switch (scheme?.toLowerCase()) {
		case "https":
			return onWeb(rest, true);
		case "http":
			return onWeb(rest, false);
		case "ssh": {
			const [, login, server = "", path = ""] =
				/^(?:([^@/]*)@)?([^@/]*)\/(.*)$/u.exec(rest) ?? [];
			const [user = null, password] = login?.split(":") ?? [];
			return overSsh(
				user,
				server,
				path,
				password !== undefined,
				(who, kept) => `ssh://${who}${server}/${kept}`
			);
		}
		case undefined:
			break;
		default:
			return kinds();
	}
	const short = /^([^@/:]+)@([^@/:]+):(?![:-])(.+)$/u.exec(text);
	if (short) {
		const [, user = "", host = "", path = ""] = short;
		return overSsh(user, host, path, false, (who, kept) => `${who}${host}:${kept}`);
	}
	if (/^[/~\\.]/u.test(text) || /^[a-z]:[\\/]/iu.test(text))
		return no(t("That's a folder on a device. Pick Use a local folder for one."));
	// A page's address without its scheme, as a browser shows it.
	if (/^[^/:]+\.[^/:]+(?::\d+)?\//u.test(text)) return onWeb(text, true);
	return GITHUB_NAME.test(text) ? onWeb(`${FORGES.github.host}/${text}`, true) : kinds();
};

/** What tells repositories apart, whatever way their addresses are written. */
export const addressKey = ({ host, path }: RepoAddress): string => `${host}/${path}`.toLowerCase();

/** {@link addressKey} of a project's remote, or null for one with none on a server. */
export const remoteKey = (repo: string | null | undefined): string | null => {
	const read = readAddress(repo ?? "");
	return read.ok ? addressKey(read.address) : null;
};

/** An address as a list shows it: owner/name on GitHub, and the whole of any other. */
export const shownAddress = ({ host, path, url }: RepoAddress): string =>
	host === FORGES.github.host && GITHUB_NAME.test(path) ? path : url;
