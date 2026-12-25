// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The keys that work on a changed file and in its lines: where they are,
// what a screen reader hears as they move, and the line under the list that
// names them while they work.

import type { DrawnLine } from "@/agent-view/diff-lines";
import { plainHint } from "@/layout/shortcuts";
import type { DiffRange, DiffSpot } from "@maxhq/shared/changes/comments";
import { t, useI18n } from "@maxhq/shared/i18n";

/** The lines the keys are on: the one they started from, and the one they're at. */
export type Cursor = {
	readonly path: string;
	readonly anchor: DiffSpot;
	readonly head: DiffSpot;
};

// One range for each cursor, so a row that didn't change isn't drawn again.
const ranges = new WeakMap<Cursor, DiffRange>();

/** The cursor's lines as the diff marks them. */
export const cursorRange = (cursor: Cursor): DiffRange => {
	const known = ranges.get(cursor);
	if (known) return known;
	const range = { start: cursor.anchor, end: cursor.head };
	ranges.set(cursor, range);
	return range;
};

/** A line as a screen reader hears it, such as "Line 15, added: if entry.at.elapsed()". */
export const spokenLine = ({ spot, change, element }: DrawnLine): string => {
	const text = element.textContent?.trim() ?? "";
	const { line } = spot;
	if (change === "added") return t("Line {{line}}, added: {{text}}", { line, text });
	if (change === "removed") return t("Line {{line}}, removed: {{text}}", { line, text });
	return t("Line {{line}}: {{text}}", { line, text });
};

// A row that hides its second line, so a key shows with its words or not at all.
const Hint = ({ keys }: { keys: readonly (readonly [string, string])[] }) => (
	<p
		data-key-hint
		data-drops=""
		className="flex h-7 shrink-0 flex-wrap content-start gap-x-3.5 overflow-hidden border-t border-border px-3 text-[11.5px] whitespace-nowrap text-muted-foreground"
	>
		{keys.map(([key, what]) => (
			<span key={key} className="inline-flex h-7 items-center gap-1.5">
				<kbd className="font-sans text-secondary-foreground">{key}</kbd>
				{what}
			</span>
		))}
	</p>
);

const UP_DOWN = "↑↓";

/** The keys that work on a file's name. */
export const FileKeys = () => {
	useI18n();
	return (
		<Hint
			keys={[
				[UP_DOWN, t("File")],
				["→", t("Its lines")],
				[plainHint({ mac: "⏎", other: "Enter" }), t("Fold")],
				["V", t("Viewed")],
			]}
		/>
	);
};

/** The keys that work in a file's lines. */
export const LineKeys = ({ comments }: { comments: boolean }) => {
	useI18n();
	return (
		<Hint
			keys={[
				[UP_DOWN, t("Line")],
				...(comments
					? ([
							[plainHint(UP_DOWN, { shift: true }), t("Pick more")],
							["C", t("Comment")],
						] as const)
					: []),
				["Esc", t("Back to the file")],
			]}
		/>
	);
};
