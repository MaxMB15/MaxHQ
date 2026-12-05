// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What Android's choice sheet shows. `choose` asks here and ChooseSheet,
// mounted once in the app, draws it. A pick closes the sheet before it runs,
// so a pick that asks again opens the next sheet.

import { createStore } from "zustand/vanilla";

export type Choice = {
	readonly label: string;
	readonly pick: () => void;
	/** Red, for one that throws something away. */
	readonly destructive?: boolean;
	/** Grayed out, such as the one already picked. */
	readonly disabled?: boolean;
};

/** A sheet of choices under a title. */
export type Asking = {
	readonly title: string;
	readonly message?: string;
	readonly choices: readonly Choice[];
};

/** The sheet showing, or null. */
export const asking = createStore<{ readonly sheet: Asking | null }>(() => ({ sheet: null }));

/** Shows `choices` under `title` and `message`, in place of any sheet showing. */
export const ask = (title: string, choices: readonly Choice[], message?: string): void =>
	asking.setState({ sheet: { title, message, choices } });

/** Closes the sheet without a pick, as Cancel, Back or a tap outside it does. */
export const dismiss = (): void => asking.setState({ sheet: null });

/** Closes the sheet and runs the choice at `index`, unless it's grayed out. */
export const pickAt = (index: number): void => {
	const choice = asking.getState().sheet?.choices[index];
	if (!choice || choice.disabled) return;
	dismiss();
	choice.pick();
};
