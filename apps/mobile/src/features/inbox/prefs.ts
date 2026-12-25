// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent list's settings on this phone: the Working shelf and the
// snooze menu's choices. They stay in a file in the app's documents, as
// the Macs choice does.

import { useStore } from "zustand";

import { keptPref } from "@maxhq/shared/lib/kept-pref";

import { documentStorage } from "../../platform/storage";
import { type InboxPrefs, inboxPrefsOf } from "./inbox-prefs";

const pref = keptPref<InboxPrefs>({
	storage: documentStorage("inbox.json"),
	read: inboxPrefsOf,
	write: JSON.stringify,
	what: () => "the agent list's settings",
});

/** This phone's agent list settings. */
export const inboxPrefs = pref.store;

/** Reads part of the settings, following changes. */
export const useInboxPrefs = <T>(pick: (prefs: InboxPrefs) => T): T => useStore(inboxPrefs, pick);

/** Keeps a change to the settings. */
export const keepInboxPrefs = pref.set;
