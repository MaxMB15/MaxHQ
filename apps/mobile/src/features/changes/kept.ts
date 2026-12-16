// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What this phone keeps for its Changes screens through a restart, each in
// a file in the app's documents: the comments you haven't put in a message
// yet, and your yes to a repository's git settings.

import { createComments } from "@maxhq/shared/changes/comments";

import { documentStorage } from "../../platform/storage";

/** The comments on changes, by agent. */
export const changesComments = createComments(documentStorage("changes-comments.json"));

/** Where the yeses to a repository's git settings are kept. */
export const trustStorage = documentStorage("changes-trust.json");
