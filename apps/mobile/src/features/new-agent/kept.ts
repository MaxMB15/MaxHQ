// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the New agent form keeps on this phone: a draft, the last start's
// picks, and your yes to what git runs as it makes a worktree. Git
// uses more of a repository's settings to write files than to show
// changes, so the two have tokens of their own, and one yes kept in the
// other's place would have each question come back. This one has a file of
// its own.

import type { WorkspaceId } from "@maxhq/shared/bindings";
import type { KeptTrust } from "@maxhq/shared/changes/reader";
import { trustIn } from "@maxhq/shared/changes/trust";
import { lastStartsIn } from "@maxhq/shared/new-agent/last-starts";
import { createFormDrafts } from "@maxhq/shared/new-agent/use-form";

import { documentStorage } from "../../platform/storage";

const storage = documentStorage("worktree-trust.json");

/** What you typed in a form you closed without starting, until the app closes. */
export const newAgentDrafts = createFormDrafts();

/** What you picked the last time you started an agent from this phone. */
export const lastStarts = lastStartsIn(documentStorage("last-starts.json"));

/** The yes for the checkout `workspace` names. */
export const worktreeTrustOf = (workspace: () => WorkspaceId | undefined): KeptTrust =>
	trustIn(storage, workspace);
