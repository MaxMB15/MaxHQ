// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { createContext, useContext } from "react";

/**
 * Where the site comes from and where it's served. The build works both out,
 * so the source names no account and a fork's build links to the fork.
 */
export type Site = {
	/** The repository on GitHub, as `owner/name`. */
	repo: string;
	/** The site's address, ending in a slash: the base the pages sit under. */
	url: string;
};

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

export const repoUrl = (site: Site): string => `https://github.com/${site.repo}`;
export const releasesUrl = (site: Site): string => `${repoUrl(site)}/releases`;
export const commitUrl = (site: Site, sha: string): string => `${repoUrl(site)}/commit/${sha}`;
/** A file in the repository on main, such as README.md or guide/phones.md. */
export const fileUrl = (site: Site, path: string): string => `${repoUrl(site)}/blob/main/${path}`;
/** The guide's folder on GitHub, or one of its pages by file name without .md. */
export const guideUrl = (site: Site, page?: string): string =>
	page ? fileUrl(site, `guide/${page}.md`) : `${repoUrl(site)}/tree/main/guide`;
/** The README's steps to build MaxHQ from source, under its "Build from source" heading. */
export const buildUrl = (site: Site): string => `${repoUrl(site)}#build-from-source`;
/** The repository's issues, for questions. */
export const issuesUrl = (site: Site): string => `${repoUrl(site)}/issues`;
/** SECURITY.md as GitHub shows it, with the button to report a vulnerability. */
export const securityUrl = (site: Site): string => `${repoUrl(site)}/security/policy`;
/** GitHub's form for a private vulnerability report. */
export const advisoryUrl = (site: Site): string => `${repoUrl(site)}/security/advisories/new`;

/**
 * The repository a git remote points at, from any of the forms GitHub hands
 * out (HTTPS, SSH, scp-like), or null for a remote somewhere else.
 */
export const repoOfRemote = (remote: string): string | null => {
	const match = /github\.com[:/]+([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(remote.trim());
	const repo = match?.[1];
	return repo && REPO.test(repo) ? repo : null;
};

/**
 * The site for this build. Actions names the repository in GITHUB_REPOSITORY;
 * a build on a laptop reads it from the checkout's origin remote instead. The
 * address is the repository's Pages site unless SITE_URL gives another one.
 */
export const siteOf = (
	env: Record<string, string | undefined>,
	remote: () => string | null
): Site => {
	const repo = env.GITHUB_REPOSITORY || repoOfRemote(remote() ?? "");
	if (!repo || !REPO.test(repo)) {
		throw new Error(
			"The site couldn't tell which GitHub repository it's for. Set GITHUB_REPOSITORY=owner/name."
		);
	}
	const [owner, name] = repo.split("/") as [string, string];
	let url = env.SITE_URL || `https://${owner.toLowerCase()}.github.io/${name}/`;
	if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
		throw new Error(`SITE_URL isn't a web address: ${url}`);
	}
	if (!url.endsWith("/")) url += "/";
	return { repo, url };
};

export const SiteContext = createContext<Site>({ repo: "", url: "/" });

export const useSite = (): Site => useContext(SiteContext);
