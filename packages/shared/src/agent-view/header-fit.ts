// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How the agent header makes room as its pane narrows. Its labels fold to
// their icons one at a time, in a fixed order, so they never run into each
// other or into the title. Each folded label keeps its full text in a
// tooltip and still does what a click on it did. A pane too narrow even for
// the icons drops them, as the More menu and the sidebar have what they do.

import { foldsAt } from "../ui/fold";

/** A label the header can fold. */
export type HeaderLabel =
	| "openIn"
	| "context"
	| "branch"
	| "device"
	| "folder"
	| "account"
	| "model"
	/** The icons of Run, Open in, the folder and the branch. */
	| "places"
	/** The icons of the context, the device and the changed files. */
	| "facts";

// Below each width in pixels, that label shows only its icon. Open in goes
// first, as its icon says enough, then the context count, the branch, the
// device and the folder, whose name matters more than its device's, then
// the account. The model goes last and whole, as the composer shows it too.
const FOLDS: readonly (readonly [HeaderLabel, number])[] = [
	["openIn", 960],
	["context", 860],
	["branch", 760],
	["device", 660],
	["folder", 580],
	["account", 520],
	["model", 480],
];

// Below these the icons go too, sooner where there's a PR to make room for.
// The other chips have gone themselves by then.
const DROPS: typeof FOLDS = [
	["places", 420],
	["facts", 340],
];

// About how wide a chip after the model is, such as "In a terminal, read
// only" or a PR. Each one the header shows takes that much from the labels.
const CHIP_PX = 120;

// How wide Run's icon is with its arrow, and the gap before it.
const RUN_PX = 60;

/**
 * How wide the header is at each level, for `fitLevel`, with this many
 * chips after the model, whether one of them is a PR, and whether it has Run.
 * The header renders again only when its level changes, not on every pixel of
 * a resize.
 */
export const headerNeeds = (chips = 0, pull = false, run = false): number[] => [
	...FOLDS.map(([, below]) => below + chips * CHIP_PX),
	...DROPS.map(
		([label, below]) => below + (pull ? CHIP_PX : 0) + (run && label === "places" ? RUN_PX : 0)
	),
	0,
];

/** Which labels are folded at a level. */
export const foldedAt = (level: number): ReadonlySet<HeaderLabel> =>
	foldsAt(
		[...FOLDS, ...DROPS].map(([label]) => label),
		level
	);
