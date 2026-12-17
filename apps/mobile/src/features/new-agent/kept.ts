// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Your yes to what git runs as it makes a worktree, kept on this phone. Git
// uses more of a repository's settings to write files than to show
// changes, so the two have tokens of their own, and one yes kept in the
// other's place would have each question come back. This one has a file of
// its own.

import type { WorkspaceId } from "@maxhq/shared/bindings";
import type { KeptTrust } from "@maxhq/shared/changes/reader";
import { trustIn } from "@maxhq/shared/changes/trust";

import { documentStorage } from "../../platform/storage";

const storage = documentStorage("worktree-trust.json");

/** The yes for the checkout `workspace` names. */
export const worktreeTrustOf = (workspace: () => WorkspaceId | undefined): KeptTrust =>
	trustIn(storage, workspace);
