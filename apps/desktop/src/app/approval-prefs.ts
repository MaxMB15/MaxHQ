// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// This Mac's pick for Approve and Reject on a run's card: whether they open
// a second step that names the environment and the jobs, with room for a
// comment, before anything goes to GitHub. On by default. It lives in
// localStorage beside the prompt colors, and every window takes up a pick
// another saves.

import { useStore } from "zustand";

import { storageAt } from "@/lib/window-storage";
import { keptPref } from "@maxhq/shared/lib/kept-pref";

/** Where the pick is kept. */
export const APPROVAL_PREFS_KEY = "maxhq.approval-prefs";

/** This Mac's pick for answering a run. */
export type ApprovalPrefs = {
	/** Whether Approve and Reject open the second step first. */
	readonly confirm: boolean;
};

/** The default: ask first. */
export const DEFAULT_APPROVAL_PREFS: ApprovalPrefs = { confirm: true };

const pref = keptPref<ApprovalPrefs>({
	storage: storageAt(APPROVAL_PREFS_KEY),
	read: (text) => {
		const saved = text === null ? null : (JSON.parse(text) as { confirm?: unknown } | null);
		return typeof saved?.confirm === "boolean"
			? { confirm: saved.confirm }
			: DEFAULT_APPROVAL_PREFS;
	},
	write: JSON.stringify,
	what: () => "the approval settings",
});

/** Changes the pick and saves it. */
export const setApprovalPrefs = (prefs: ApprovalPrefs): void => pref.set(prefs);

/** Takes up the pick another window saves. Returns a function that stops. */
export const watchApprovalPrefs = pref.follow;

/** The pick. */
export const useApprovalPrefs = (): ApprovalPrefs => useStore(pref.store);
