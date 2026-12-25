// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What this phone keeps for its Changes screens through a restart, each in
// a file in the app's documents: the comments you haven't put in a message
// yet, the files you've viewed, and your yes to a repository's git settings.

import { createComments } from "@maxhq/shared/changes/comments";
import { createViewed } from "@maxhq/shared/changes/viewed";

import { documentStorage } from "../../platform/storage";

/** The comments on changes, by agent. */
export const changesComments = createComments(documentStorage("changes-comments.json"));

/** The files you've viewed, by agent. */
export const changesViewed = createViewed(documentStorage("changes-viewed.json"));

/** Where the yeses to a repository's git settings are kept. */
export const trustStorage = documentStorage("changes-trust.json");
