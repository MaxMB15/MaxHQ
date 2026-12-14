// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A pasted link to a pull request or issue on a forge. A paste that's one
// such link and nothing else becomes the item's pill once the lookup finds
// it, the way `#` makes one. Any other paste stays text.

import { linkOf } from "../forge/forges";

import type { GitTarget } from "./draft";

export { sameRepo } from "../forge/forges";

/** A link to a pull request or issue, with its repo. */
export type GitLink = GitTarget & { readonly repo: string };

/** The pull request or issue a paste links to, when the paste is that link alone. */
export const gitLinkOf = (text: string): GitLink | null => {
	const link = linkOf(text);
	return link ? { repo: link.repo.path, number: link.number } : null;
};
