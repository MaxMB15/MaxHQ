// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The setting that folds a finished turn's steps: its choices, their words
// and a small example of each. The example is a short made-up turn put
// through the same folding as a real one, so it always shows what the choice
// does. Each app keeps the setting for itself.

import { foldWords } from "../agent-view/format";
import type { ItemBody, TimelineItem } from "../bindings";
import { t } from "../i18n";
import { foldedRows, foldTurn, type StepsShown } from "../timeline/folds";
import { outputLine } from "../timeline/output";
import { turnsOf } from "../timeline/turns";

/** The setting's label, as its key. */
export const STEPS_LABEL = "Steps of a finished turn";

/** What it does, under the label, as its key. */
export const STEPS_NOTE =
	"Fold what the agent did into one line once a turn ends. A click on the line opens it. The turn that runs now always shows everything.";

/** The choices, in the order settings shows them. */
export const STEPS_SHOWN: readonly StepsShown[] = ["all", "messages", "answer"];

/** What each choice is called, as its key. */
export const STEPS_NAMES: Record<StepsShown, string> = {
	all: "Show all steps",
	messages: "Fold steps",
	answer: "Only the answer",
};

/** What each choice does, as its key. */
export const STEPS_NOTES: Record<StepsShown, string> = {
	all: "Every step stays where it is.",
	messages: "Tool calls and thinking fold. What the agent wrote stays.",
	answer: "What it wrote on the way folds too.",
};

/** The choice a stored value names, or all steps for anything else. */
export const stepsShownOf = (value: unknown): StepsShown =>
	STEPS_SHOWN.find((choice) => choice === value) ?? "all";

/** One line of an example: something said, a step, or the line they fold into. */
export type ExampleLine = {
	readonly id: string;
	readonly look: "you" | "agent" | "step" | "fold";
	readonly text: string;
};

const example = (): TimelineItem[] => {
	const said = (text: string): ItemBody => ({
		kind: "assistant_message",
		text,
		streaming: false,
	});
	const bodies: ItemBody[] = [
		{ kind: "user_message", text: t("Fix the header"), attachments: [], delivery: "sent" },
		{ kind: "file_read", path: "header.tsx", lines: null },
		said(t("It wraps in a small window.")),
		{
			kind: "file_change",
			changes: [
				{
					path: "header.tsx",
					old_path: null,
					op: "modify",
					additions: 4,
					deletions: 2,
					patch: null,
				},
			],
		},
		said(t("Fixed. It stays on one line now.")),
		{ kind: "turn_summary", duration_ms: 6 * 60_000, context_tokens: null },
	];
	return bodies.map((body, ordinal) => ({
		id: String(ordinal),
		agent: "",
		turn: "example",
		parent: null,
		ordinal,
		status: "completed",
		started_at: null,
		completed_at: null,
		...body,
	}));
};

/** The example turn as `shown` leaves it. */
export const stepsExample = (shown: StepsShown): ExampleLine[] => {
	const list = example();
	const state = {
		rows: list.map((item) => item.id),
		items: new Map(list.map((item) => [item.id, item])),
	};
	const turns =
		shown === "all"
			? []
			: turnsOf(state).flatMap((turn) => foldTurn(state, turn, shown, () => {}) ?? []);
	const { rows, folds } = foldedRows(state, turns, new Set());
	return rows.flatMap((id): ExampleLine[] => {
		const fold = folds.get(id);
		if (fold) return [{ id, look: "fold", text: foldWords(fold).line }];
		const item = state.items.get(id);
		const line = item && outputLine(item);
		if (!line) return [];
		const look = line.speaker === "you" || line.speaker === "agent" ? line.speaker : "step";
		return [{ id, look, text: line.text }];
	});
};
