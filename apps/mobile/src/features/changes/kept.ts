// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What this phone keeps for its Changes screens through a restart, each in
// a file in the app's documents: the comments you haven't put in a message
// yet, and your yes to a repository's git settings.

import { createComments } from "@maxhq/shared/changes/comments";
import { laterStorage } from "@maxhq/shared/lib/later-storage";
import type { ViewStore } from "@maxhq/shared/view/store";

import { documentStorage } from "../../platform/storage";
import { watchDrafts } from "../agent/saved-drafts";

const comments = laterStorage(documentStorage("changes-comments.json"));

/** The comments on changes, by agent. */
export const changesComments = createComments(comments);

/** Drops the comments of agents the view loses, and writes what you typed as the app leaves the screen. */
export const watchComments = (view: ViewStore): (() => void) =>
	watchDrafts(view, { drop: changesComments.drop, flush: comments.flush });

/** Where the yeses to a repository's git settings are kept. */
export const trustStorage = documentStorage("changes-trust.json");
