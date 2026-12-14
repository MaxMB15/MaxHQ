// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A pasted link to a pull request or issue on a forge. A paste that's one
// such link and nothing else becomes the item's pill once the lookup finds
// it, the way `#` makes one. Any other paste stays text. A GitLab link
// counts on gitlab.com and on the GitLab hosts a device reads.

import { type KnownHost, linkOf } from "../forge/forges";

import type { GitTarget } from "./draft";

export { sameRepo } from "../forge/forges";

/**
 * A link to a pull request or issue, with its repo and, for one on any
 * host but github.com, the host.
 */
export type GitLink = GitTarget & { readonly repo: string; readonly host?: string };

/**
 * The pull request or issue a paste links to, when the paste is that link
 * alone. `hosts` are the GitLabs of your own the devices read.
 */
export const gitLinkOf = (text: string, hosts: readonly KnownHost[] = []): GitLink | null => {
	const link = linkOf(text, hosts);
	if (!link) return null;
	const { repo, number } = link;
	return repo.forge === "github"
		? { repo: repo.path, number }
		: { repo: repo.path, number, host: repo.host };
};
