// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where a repository lives: the forge that hosts it, the host and its path
// there. Every clone URL and pasted link the app reads goes through here,
// and every page it opens on a forge is built here, so a forge adds its
// host and its pages to FORGES rather than another parser.
//
// github.com and gitlab.com are known by name. A GitLab of your own is
// known once a device signed in to it or glab is signed in to it there, as
// that device's credentials say; the caller passes those hosts in, and an
// unknown host is never read as a forge.

import type { Forge, PullKey, PullSnapshot } from "../bindings";

export type { Forge };

/** A repository on a forge. Its path is spelled as it was read. */
export type RepoRef = {
	readonly forge: Forge;
	readonly host: string;
	readonly path: string;
	/** The path a GitLab is installed under, such as "gitlab", where it's under one. */
	readonly base?: string;
};

/** A pull request or an issue a link points at. */
export type ForgeLink = {
	readonly repo: RepoRef;
	readonly kind: "pull" | "issue";
	readonly number: number;
};

/** A host read as a forge's: one known by name, or a GitLab of your own. */
export type KnownHost = {
	readonly forge: Forge;
	/** In lower case. */
	readonly host: string;
	/** The path the forge is installed under, without slashes, or empty. */
	readonly base: string;
};

/** What the app knows of a forge. */
type ForgeInfo = {
	/** The host its repositories are at. */
	readonly host: string;
	/** The path between a repository and a pull request's number in its page. */
	readonly pull: string;
	/** The same for an issue. */
	readonly issue: string;
	/** The part of a pull request's page that lists its changed files. */
	readonly files: string;
};

export const FORGES: Readonly<Record<Forge, ForgeInfo>> = {
	github: { host: "github.com", pull: "pull", issue: "issues", files: "files" },
	gitlab: { host: "gitlab.com", pull: "-/merge_requests", issue: "-/issues", files: "diffs" },
};

/**
 * A GitHub clone URL, such as `https://github.com/owner/name.git`,
 * `git@github.com:owner/name` or `github.com/owner/name`, or a bare
 * "owner/name", which is GitHub's shorthand.
 */
const GITHUB_CLONE =
	/^(?:(?:(?:https?|ssh):\/\/)?(?:git@)?github\.com[/:])?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/u;

/**
 * `https://github.com/owner/repo/pull/12` or `.../issues/12`. A pull
 * request's link may go on to its files, commits or checks, and either may
 * end in a slash, a query or a fragment. The number has at most nine
 * digits, the most a `#123` takes.
 */
const GITHUB_LINK =
	/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/([1-9]\d{0,8})(\/(?:files|commits|checks))?\/?(?:\?[^\s#]*)?(?:#\S*)?$/u;

/**
 * A GitLab page: the project's path, `-/merge_requests` or `-/issues`, the
 * number, and for a merge request one of its tabs. Either may end in a
 * slash, a query or a fragment.
 */
const GITLAB_PAGE =
	/^(.+?)\/-\/(merge_requests|issues)\/([1-9]\d{0,8})(\/(?:diffs|commits|pipelines))?\/?(?:\?[^\s#]*)?(?:#\S*)?$/u;

/** A name that's only dots, which GitHub doesn't give an owner or a repo. */
const DOTS = /^\.+$/u;

/** A word of a GitLab path. */
const GITLAB_WORD = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u;

/** A host as a URL names it, without its port. */
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]*$/u;

const github = (path: string): RepoRef => ({ forge: "github", host: FORGES.github.host, path });

/** The host a GitLab answers at `url`, such as `https://example.com/gitlab`, or null. */
export const gitlabHostOf = (url: string): KnownHost | null => {
	const rest = url.trim().replace(/^https:\/\//u, "");
	if (rest === url.trim()) return null;
	const [authority = "", ...parts] = rest.split("/");
	const host = authority.replace(/:\d+$/u, "");
	const base = parts.filter((part) => part !== "").join("/");
	if (!HOST.test(host) || !base.split("/").every((part) => part === "" || GITLAB_WORD.test(part)))
		return null;
	return { forge: "gitlab", host: host.toLowerCase(), base };
};

/** What's known of `host`: a forge known by name, or one of `hosts`. */
export const knownHost = (host: string, hosts: readonly KnownHost[] = []): KnownHost | null => {
	const lower = host.toLowerCase();
	const said = hosts.find((known) => known.host === lower);
	if (said) return said;
	for (const forge of Object.keys(FORGES) as Forge[])
		if (FORGES[forge].host === lower) return { forge, host: lower, base: "" };
	return null;
};

/** Whether `path` names a project on GitLab: up to twenty groups and its name. */
const holdsGitlab = (path: string): boolean => {
	const parts = path.split("/");
	return (
		parts.length >= 2 &&
		parts.length <= 21 &&
		path.length <= 1024 &&
		parts.every(
			(part) =>
				part.length <= 255 &&
				GITLAB_WORD.test(part) &&
				!part.endsWith(".git") &&
				!part.endsWith(".atom")
		)
	);
};

/** `path` on a known GitLab, below the path it's installed under for a web address. */
const onGitlab = (known: KnownHost, path: string, web: boolean): RepoRef | null => {
	let below = path;
	if (web && known.base !== "") {
		if (!path.startsWith(`${known.base}/`)) return null;
		below = path.slice(known.base.length + 1);
	}
	if (!holdsGitlab(below)) return null;
	return {
		forge: "gitlab",
		host: known.host,
		path: below,
		...(known.base === "" ? {} : { base: known.base }),
	};
};

/** A clone URL's host, its path and whether that's a web address's path, or null. */
const remote = (
	text: string,
	hosts: readonly KnownHost[]
): { readonly host: string; readonly path: string; readonly web: boolean } | null => {
	const scheme = /^(https|ssh):\/\/(?:(git)@)?([^/@]+)\/(.+)$/u.exec(text);
	if (scheme) {
		const [, kind = "", user, authority = "", path = ""] = scheme;
		if (user && kind !== "ssh") return null;
		const host = authority.replace(/:\d+$/u, "");
		return { host, path, web: kind === "https" };
	}
	const scp = /^git@([^:/]+):(.+)$/u.exec(text);
	if (scp) return { host: scp[1] ?? "", path: scp[2] ?? "", web: false };
	if (text.includes(":")) return null;
	const [first = "", ...rest] = text.split("/");
	return knownHost(first, hosts) && rest.length > 0
		? { host: first, path: rest.join("/"), web: true }
		: null;
};

/**
 * The repository a clone URL or "owner/name" names, or null when it isn't
 * on a forge the app reads. `hosts` are the GitLabs of your own it knows.
 */
export const repoOf = (
	text: string | null | undefined,
	hosts: readonly KnownHost[] = []
): RepoRef | null => {
	const trimmed = text?.trim() ?? "";
	if (trimmed === "") return null;
	const match = GITHUB_CLONE.exec(trimmed);
	if (match) return github(`${match[1]}/${match[2]}`);
	const found = remote(trimmed, hosts);
	if (!found) return null;
	const known = knownHost(found.host, hosts);
	if (known?.forge !== "gitlab") return null;
	const path = found.path.replace(/\/+$/u, "").replace(/\.git$/u, "");
	return onGitlab(known, path, found.web);
};

/**
 * The pull request or issue a link points at, when the text is that link
 * alone. A GitLab link counts on gitlab.com and on `hosts`.
 */
export const linkOf = (text: string, hosts: readonly KnownHost[] = []): ForgeLink | null => {
	const trimmed = text.trim();
	const match = GITHUB_LINK.exec(trimmed);
	if (match) {
		const [, owner = "", name = "", kind, number = "", more] = match;
		if (DOTS.test(owner) || DOTS.test(name)) return null;
		if (more && kind !== FORGES.github.pull) return null;
		const linked = kind === FORGES.github.pull ? "pull" : "issue";
		return { repo: github(`${owner}/${name}`), kind: linked, number: Number(number) };
	}
	const web = /^https:\/\/([^/\s]+)\/(\S+)$/u.exec(trimmed);
	if (!web) return null;
	const known = knownHost((web[1] ?? "").replace(/:\d+$/u, ""), hosts);
	if (known?.forge !== "gitlab") return null;
	const page = GITLAB_PAGE.exec(web[2] ?? "");
	if (!page) return null;
	const [, path = "", kind, number = "", more] = page;
	if (more && kind !== "merge_requests") return null;
	const repo = onGitlab(known, path, true);
	if (!repo) return null;
	return { repo, kind: kind === "merge_requests" ? "pull" : "issue", number: Number(number) };
};

/** Whether two repository paths are the same repository, whatever their case. */
export const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The host a key names, github.com for a key that names none. */
export const keyHost = (key: PullHost): string =>
	(key.host ?? FORGES[key.forge ?? "github"].host).toLowerCase();

/** The repository a PR's key is in. */
export const keyRepo = (key: PullKey): RepoRef => ({
	forge: key.forge ?? "github",
	host: keyHost(key),
	path: key.repo,
});

/** Where a PR is besides its repository's path, as a request about it names it. */
export type PullHost = {
	/** The host, for any but github.com. */
	readonly host?: string | null;
	/** The forge, GitHub where it's left out. */
	readonly forge?: Forge;
};

/** Where a PR's key says it is. */
export const pullHost = (key: PullKey): PullHost => ({
	host: key.host ?? null,
	forge: key.forge ?? "github",
});

/** Whether two keys name a PR on the same host and forge, whatever their case. */
export const sameHost = (a: PullKey, b: PullKey): boolean =>
	(a.forge ?? "github") === (b.forge ?? "github") && keyHost(a) === keyHost(b);

/** A part of a pull request's page that opens on its own. */
export type PullPage = "files";

/**
 * A pull request's page on its forge, or one part of it, built from its
 * key. A GitLab installed under a path has its page in the snapshot, which
 * {@link pullPage} prefers.
 */
export const pullUrl = (key: PullKey, page?: PullPage): string => {
	const forge = key.forge ?? "github";
	const { pull, files } = FORGES[forge];
	const url = `https://${keyHost(key)}/${key.repo}/${pull}/${key.number}`;
	return page ? `${url}/${files}` : url;
};

/**
 * A pull request's page on its forge, or one part of it: the page maxd
 * read where its snapshot has one, else the one its key names.
 */
export const pullPage = (
	key: PullKey,
	snapshot?: Pick<PullSnapshot, "url"> | null,
	page?: PullPage
): string => {
	const url = snapshot?.url?.replace(/\/+$/u, "");
	if (!url) return pullUrl(key, page);
	return page ? `${url}/${FORGES[key.forge ?? "github"].files}` : url;
};
