// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// This Mac's pick for Approve and Reject on a run's card: whether they open
// a second step that names the environment and the jobs, with room for a
// comment, before anything goes to GitHub. On by default. It lives in
// localStorage beside the prompt colors, and every window takes up a pick
// another saves.

import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

/** Where the pick is kept. */
export const APPROVAL_PREFS_KEY = "maxhq.approval-prefs";

/** This Mac's pick for answering a run. */
export type ApprovalPrefs = {
	/** Whether Approve and Reject open the second step first. */
	readonly confirm: boolean;
};

/** The default: ask first. */
export const DEFAULT_APPROVAL_PREFS: ApprovalPrefs = { confirm: true };

/** The pick as kept, or the default for what doesn't read. */
export const approvalPrefsOf = (raw: string | null): ApprovalPrefs => {
	if (raw === null) return DEFAULT_APPROVAL_PREFS;
	try {
		const kept: unknown = JSON.parse(raw);
		const confirm = (kept as { confirm?: unknown } | null)?.confirm;
		return typeof confirm === "boolean" ? { confirm } : DEFAULT_APPROVAL_PREFS;
	} catch {
		return DEFAULT_APPROVAL_PREFS;
	}
};

const load = (): ApprovalPrefs => {
	try {
		return approvalPrefsOf(localStorage.getItem(APPROVAL_PREFS_KEY));
	} catch {
		return DEFAULT_APPROVAL_PREFS;
	}
};

const store = createStore<ApprovalPrefs>(() => load());

/** Changes the pick and saves it. */
export const setApprovalPrefs = (prefs: ApprovalPrefs): void => {
	store.setState(prefs, true);
	try {
		localStorage.setItem(APPROVAL_PREFS_KEY, JSON.stringify(prefs));
	} catch (error) {
		console.warn("Couldn't save the approval settings", error);
	}
};

/**
 * Takes up the pick another window saves. Returns a function that stops.
 */
export const watchApprovalPrefs = (): (() => void) => {
	store.setState(load(), true);
	const onStorage = (e: StorageEvent) => {
		if (e.key === APPROVAL_PREFS_KEY) store.setState(approvalPrefsOf(e.newValue), true);
	};
	window.addEventListener("storage", onStorage);
	return () => window.removeEventListener("storage", onStorage);
};

/** The pick. */
export const useApprovalPrefs = (): ApprovalPrefs => useStore(store, (prefs) => prefs);
