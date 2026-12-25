// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A file's diff through @pierre/diffs, highlighted in a pool of two workers.
// It loads on its own, the first time you open a file change. The portable
// worker carries everything it needs in one file, so it builds as a plain
// script and needs no WebAssembly. With `comments`, a click on a line number
// or a drag across some picks lines, and notes sit under theirs. The diff
// draws in a shadow root of its own, so find's colors go in with it.

import { PatchDiff, WorkerPoolContextProvider } from "@pierre/diffs/react";
import DiffsWorker from "@pierre/diffs/worker/worker-portable.js?worker";
import type { SelectedLineRange, SelectionSide } from "@pierre/diffs";
import { type CSSProperties, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useTheme } from "@/app/theme";
import type { DiffSpot } from "@maxhq/shared/changes/comments";

import type { DiffComments } from "./diff-view";
import findColors from "./find/find.css?inline";

const THEME = { dark: "github-dark-default", light: "github-light-default" };

const POOL = { workerFactory: () => new DiffsWorker(), poolSize: 2 };

const HIGHLIGHTER = {
	theme: THEME,
	preferredHighlighter: "shiki-js" as const,
	tokenizeMaxLineLength: 1000,
};

const OPTIONS = {
	theme: THEME,
	preferredHighlighter: "shiki-js" as const,
	diffIndicators: "classic" as const,
	hunkSeparators: "simple" as const,
	overflow: "scroll" as const,
	disableFileHeader: true,
	tokenizeMaxLineLength: 1000,
	unsafeCSS: findColors,
};

// The app's colors, handed into the diff's shadow root.
const STYLE = {
	"--diffs-dark-bg": "var(--subpanel)",
	"--diffs-dark": "var(--terminal)",
	"--diffs-light-bg": "var(--subpanel)",
	"--diffs-light": "var(--terminal)",
	"--diffs-font-family": "var(--mono-stack)",
	"--diffs-font-size": "11.5px",
	"--diffs-line-height": "19px",
	"--diffs-bg-context-override": "var(--subpanel)",
	"--diffs-bg-separator-override": "var(--subpanel)",
	"--diffs-fg-number-override": "var(--subtle-foreground)",
	"--diffs-bg-addition-override": "color-mix(in srgb, var(--status-ready) 8%, transparent)",
	"--diffs-bg-deletion-override": "color-mix(in srgb, var(--destructive) 8%, transparent)",
	"--diffs-addition-color-override": "var(--diff-added)",
	"--diffs-deletion-color-override": "var(--diff-removed)",
	"--diffs-modified-color-override": "var(--primary)",
	"--diffs-bg-selection-override": "color-mix(in srgb, var(--primary) 40%, var(--subpanel))",
	"--diffs-bg-selection-number-override":
		"color-mix(in srgb, var(--primary) 50%, var(--subpanel))",
} as CSSProperties;

const SIDES = { old: "deletions", new: "additions" } as const;

const spotOf = (line: number, side: SelectionSide | undefined): DiffSpot => ({
	side: side === "deletions" ? "old" : "new",
	line,
});

/** One file's diff, highlighted in the app's theme, in one column or side by side. */
const PierreDiff = ({
	patch,
	comments,
	split = false,
	onDrawn,
}: {
	patch: string;
	comments?: DiffComments;
	split?: boolean;
	onDrawn?: () => void;
}) => {
	const theme = useTheme();
	// The options keep their functions, since new ones draw the whole diff
	// again, so those read what to call from here.
	const latest = useRef(comments);
	const drawn = useRef(onDrawn);
	useLayoutEffect(() => {
		latest.current = comments;
		drawn.current = onDrawn;
	});
	// The lines under a drag, until it ends.
	const [dragged, setDragged] = useState<SelectedLineRange | null>(null);
	const takes = comments !== undefined;
	const options = useMemo(() => {
		const base = {
			...OPTIONS,
			themeType: theme,
			diffStyle: split ? ("split" as const) : ("unified" as const),
			onPostRender: () => drawn.current?.(),
		};
		if (!takes) return base;
		const pick = (range: SelectedLineRange | null) => {
			setDragged(null);
			if (range)
				latest.current?.onSelect(
					spotOf(range.start, range.side),
					spotOf(range.end, range.endSide ?? range.side)
				);
		};
		return {
			...base,
			enableLineSelection: true,
			lineHoverHighlight: "number" as const,
			enableGutterUtility: true,
			onGutterUtilityClick: pick,
			onLineSelectionStart: setDragged,
			onLineSelectionChange: setDragged,
			onLineSelectionEnd: pick,
		};
	}, [theme, takes, split]);
	const notes = comments?.notes;
	const annotations = useMemo(
		() =>
			notes?.map(({ key, at }) => ({
				side: SIDES[at.side],
				lineNumber: at.line,
				metadata: key,
			})),
		[notes]
	);
	const selected = comments?.selected;
	const lines = useMemo(
		() =>
			selected
				? {
						start: selected.start.line,
						side: SIDES[selected.start.side],
						end: selected.end.line,
						endSide: SIDES[selected.end.side],
					}
				: null,
		[selected]
	);
	return (
		<WorkerPoolContextProvider poolOptions={POOL} highlighterOptions={HIGHLIGHTER}>
			{comments ? (
				<PatchDiff
					patch={patch}
					options={options}
					style={STYLE}
					selectedLines={dragged ?? lines}
					lineAnnotations={annotations}
					renderAnnotation={({ metadata }) => comments.renderNote(metadata)}
				/>
			) : (
				<PatchDiff patch={patch} options={options} style={STYLE} />
			)}
		</WorkerPoolContextProvider>
	);
};

export default PierreDiff;
