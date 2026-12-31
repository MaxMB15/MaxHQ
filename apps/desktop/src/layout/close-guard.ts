// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Closing a pane you may lose something in. One with unsaved changes asks
// first, through the question its view leaves here, and every way of closing
// a pane by hand goes through `closePanel`.

import type { IDockviewPanel } from "dockview-react";

/** Asks whether a pane may close. */
type Guard = () => Promise<boolean>;

const guards = new Map<string, Guard>();

/** Has the pane with this ID asked before it closes. Returns the undo. */
export const guardClose = (id: string, ask: Guard): (() => void) => {
	guards.set(id, ask);
	return () => {
		if (guards.get(id) === ask) guards.delete(id);
	};
};

/** Closes a pane, once its question is answered if it has one. Returns whether it closed at once. */
export const closePanel = (panel: Pick<IDockviewPanel, "id" | "api">): boolean => {
	const guard = guards.get(panel.id);
	if (guard) {
		void guard().then((yes) => {
			if (yes) panel.api.close();
		});
		return false;
	}
	panel.api.close();
	return true;
};

/** Closes panes one after the other, and stops at the first that stays. */
export const closePanels = async (panels: readonly IDockviewPanel[]): Promise<void> => {
	for (const panel of panels) {
		const guard = guards.get(panel.id);
		if (guard && !(await guard())) return;
		panel.api.close();
	}
};
