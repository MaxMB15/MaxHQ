// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the bar under the Changes list offers: the next step for the work,
// Commit, then Push, then Open PR, and the ones after it in a sheet. A
// commit and a push run commands, which a device takes only from a phone it
// lets do everything. Opening a pull request needs no such switch. No React
// Native here, so the tests use it.

import type { Changes } from "@maxhq/shared/bindings";
import { type LeftStep, pushText, stepsLeft, stuckText } from "@maxhq/shared/changes/git-form";
import type { GitRunner } from "@maxhq/shared/changes/git-state";
import type { GitRun } from "@maxhq/shared/changes/git-work";
import { headText, standing } from "@maxhq/shared/changes/look";
import type { PullOffer } from "@maxhq/shared/changes/pull-offer";
import type { ForgeTerms } from "@maxhq/shared/forge/terms";
import { t } from "@maxhq/shared/i18n";

import type { SheetPage } from "../../ui/choose-sheet";
import { NEEDS_SWITCH, switchLine } from "../phone/switch-line";

/** A step as the bar and its sheet show it. */
export type BarStep = {
	readonly step: LeftStep;
	readonly label: string;
	/** What a push sends and where, which its label leaves out. */
	readonly hint?: string;
	/** Why it can't be done for now, or null. */
	readonly stuck: string | null;
	/** Whether only the phone's switch keeps it off. */
	readonly gated: boolean;
};

/** What the steps are worked out from. */
export type StepsFrom = {
	readonly changes: Changes;
	/** How many files aren't committed, or null while that isn't known. */
	readonly uncommitted: number | null;
	readonly offer: PullOffer;
	readonly runner: GitRunner;
	/** Whether the device takes commands from this phone. */
	readonly lets: boolean;
	/** The forge's words, or null for a project on none the app knows. */
	readonly terms: ForgeTerms | null;
	readonly run: GitRun | null;
};

const labelOf = (step: LeftStep, terms: ForgeTerms | null): string =>
	step.kind === "commit"
		? t("Commit")
		: step.kind === "push"
			? t("Push")
			: t("Open {{short}}", { short: terms?.short });

/** Whether the request for this branch was just opened here, before the agent's link to it was read. */
const openedHere = (run: GitRun | null, head: string): boolean =>
	run?.step.kind === "open" && run.opened !== null && run.step.pull.head === head;

/** The steps left, the next one first. */
export const barSteps = (from: StepsFrom): BarStep[] => {
	const { changes, uncommitted, offer, runner, lets, terms, run } = from;
	return stepsLeft(changes, uncommitted, offer)
		.filter(
			(step) => step.kind !== "pull" || (terms !== null && !openedHere(run, step.offer.head))
		)
		.map((step) => {
			const stuck = stuckText(step, runner);
			return {
				step,
				label: labelOf(step, terms),
				...(step.kind === "push" && step.plan.kind === "ready"
					? { hint: pushText(step.plan) }
					: {}),
				stuck,
				gated: stuck === null && step.kind !== "pull" && !lets,
			};
		});
};

/** The sheet with the steps after the next one. */
export const stepsSheet = (
	changes: Changes,
	steps: readonly BarStep[],
	start: (step: LeftStep) => void
): SheetPage => {
	const subtitle = standing(changes);
	return {
		title: headText(changes),
		...(subtitle === null ? {} : { subtitle }),
		sections: [
			{
				choices: steps.map(({ step, label, hint, stuck, gated }) => ({
					label,
					...((stuck ?? hint) ? { detail: stuck ?? hint } : {}),
					...(gated ? { note: t(NEEDS_SWITCH) } : {}),
					disabled: gated || stuck !== null,
					pick: () => start(step),
				})),
			},
		],
		...(steps.some((step) => step.gated) ? { footer: switchLine() } : {}),
	};
};
