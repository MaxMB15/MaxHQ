// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where a repository lives: the forge that hosts it, the host and its path
// there. Every clone URL and pasted link the app reads goes through here,
// and every page it opens on a forge is built here, so a second forge adds
// its host and its pages to FORGES rather than another parser. GitHub is
// the only forge yet.

import type { PullKey } from "../bindings";

/** A service that hosts repositories and their pull requests. */
export type Forge = "github";

/** A repository on a forge. Its path is spelled as it was read. */
export type RepoRef = { readonly forge: Forge; readonly host: string; readonly path: string };

/** A pull request or an issue a link points at. */
export type ForgeLink = {
	readonly repo: RepoRef;
	readonly kind: "pull" | "issue";
	readonly number: number;
};

/** What the app knows of a forge. */
type ForgeInfo = {
	/** The host its repositories are at. */
	readonly host: string;
	/** The path segment before a pull request's number in its page. */
	readonly pull: string;
	/** The path segment before an issue's number in its page. */
	readonly issue: string;
};

const FORGES: Readonly<Record<Forge, ForgeInfo>> = {
	github: { host: "github.com", pull: "pull", issue: "issues" },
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

/** A name that's only dots, which GitHub doesn't give an owner or a repo. */
const DOTS = /^\.+$/u;

const github = (path: string): RepoRef => ({ forge: "github", host: FORGES.github.host, path });

/** The repository a clone URL or "owner/name" names, or null when it isn't on a forge the app reads. */
export const repoOf = (text: string | null | undefined): RepoRef | null => {
	const match = text ? GITHUB_CLONE.exec(text.trim()) : null;
	return match ? github(`${match[1]}/${match[2]}`) : null;
};

/** The pull request or issue a link points at, when the text is that link alone. */
export const linkOf = (text: string): ForgeLink | null => {
	const match = GITHUB_LINK.exec(text.trim());
	if (!match) return null;
	const [, owner = "", name = "", kind, number = "", more] = match;
	if (DOTS.test(owner) || DOTS.test(name)) return null;
	if (more && kind !== FORGES.github.pull) return null;
	const linked = kind === FORGES.github.pull ? "pull" : "issue";
	return { repo: github(`${owner}/${name}`), kind: linked, number: Number(number) };
};

/** Whether two repository paths are the same repository, whatever their case. */
export const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A part of a pull request's page that opens on its own. */
export type PullPage = "files";

/**
 * A pull request's page on its forge, or one part of it. A key names no
 * host yet, so its page is on GitHub.
 */
export const pullUrl = (key: PullKey, page?: PullPage): string => {
	const { host, pull } = FORGES.github;
	const url = `https://${host}/${key.repo}/${pull}/${key.number}`;
	return page ? `${url}/${page}` : url;
};
