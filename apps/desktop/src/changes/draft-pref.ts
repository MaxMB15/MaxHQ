// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Who writes drafts of commit messages and pull requests, asked the first
// time you want one and kept on this computer, since its own model may be
// the pick.

import { savedPref } from "@/settings/saved-pref";
import { readDraftBy, writeDraftBy } from "@maxhq/shared/changes/drafting/writers";
import { t as translate } from "@maxhq/shared/i18n";

/** Who writes drafts, or `ask` until you said. */
export const draftByPref = savedPref(
	"maxhq.draft-by",
	() => translate("who writes drafts"),
	readDraftBy,
	writeDraftBy
);
