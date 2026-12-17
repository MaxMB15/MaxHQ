// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { showSheet } from "../../ui/choose";

/** Asks for one of `names` in the app's sheet, with `current` picked. */
export const pickBranch = (
	title: string,
	names: readonly string[],
	current: string | null,
	onPick: (name: string) => void
): void => {
	showSheet({
		title,
		sections: [
			{
				choices: names.map((name) => ({
					label: name,
					checked: name === current,
					pick: () => onPick(name),
				})),
			},
		],
	});
};
