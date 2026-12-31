// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The bars in a file's margin: green for lines the last commit doesn't have,
// blue for ones it has another way, and a red mark where some went. A click
// on one opens what was there, with a button that puts it back.

import { ChevronDown, ChevronUp, X } from "lucide-react";
import { type ReactPortal, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button, IconButton } from "@/components/ui/button";
import type { LineEdit } from "@maxhq/shared/bindings";
import { editsBetween, linesOf } from "@maxhq/shared/editor/lines";
import { useI18n } from "@maxhq/shared/i18n";

import { modelEdits } from "./buffer";
import { type CodeEditor, goTo } from "./code-host";
import type { Committed } from "./committed";
import { type editor, monacoNow } from "./monaco";

/** Lines that differ from the last commit. */
export type Change = {
	/** Its first and last line in the file, counted from 1. Where lines only went, the one after them. */
	readonly first: number;
	readonly last: number;
	/** The lines the commit has there. */
	readonly before: readonly string[];
	readonly kind: "added" | "changed" | "removed";
};

// Past this a compare would show as a stutter while you type.
const MOST_LINES = 50_000;
// How long you stop typing before the margin catches up.
const PAUSE_MS = 200;
// The most lines a peek shows without scrolling.
const PEEK_LINES = 12;

/** What differs between a commit's text and the file's now. */
export const changesBetween = (before: string, now: string): Change[] => {
	const old = linesOf(before);
	let moved = 0;
	return editsBetween(before, now).map(({ from, to, lines }) => {
		const first = from + moved + 1;
		moved += lines.length - (to - from);
		return {
			first,
			last: Math.max(first, first + lines.length - 1),
			before: old.slice(from, to),
			kind: lines.length === 0 ? "removed" : to === from ? "added" : "changed",
		};
	});
};

/** The edit that puts a change back to what the commit has. */
export const undoChange = ({ first, last, before, kind }: Change): LineEdit => ({
	from: first - 1,
	to: kind === "removed" ? first - 1 : last,
	lines: [...before],
});

const COLOR = {
	added: "diffEditorOverview.insertedForeground",
	changed: "focusBorder",
	removed: "diffEditorOverview.removedForeground",
} as const;

const decorationsOf = (changes: readonly Change[]): editor.IModelDeltaDecoration[] => {
	const { monaco } = monacoNow();
	return changes.map(({ first, last, kind }) => ({
		range: new monaco.Range(first, 1, last, 1),
		options: {
			isWholeLine: true,
			linesDecorationsClassName: `editor-line-${kind}`,
			overviewRuler: {
				color: { id: COLOR[kind] },
				position: monaco.editor.OverviewRulerLane.Left,
			},
		},
	}));
};

const changeAt = (changes: readonly Change[], line: number): number =>
	changes.findIndex(({ first, last }) => line >= first && line <= last);

/** What a peek shows. */
const Peek = ({
	change,
	at,
	of,
	readOnly,
	onStep,
	onRevert,
	onClose,
}: {
	change: Change;
	at: number;
	of: number;
	readOnly: boolean;
	onStep: (by: 1 | -1) => void;
	onRevert: () => void;
	onClose: () => void;
}) => {
	const { t } = useI18n();
	return (
		<section
			aria-label={t("What the last commit has here")}
			onKeyDown={(event) => {
				event.stopPropagation();
				if (event.key !== "Escape") return;
				event.preventDefault();
				onClose();
			}}
			className="flex h-full flex-col border-y border-primary/50 bg-card font-sans text-[11.5px]"
		>
			<header className="flex h-[26px] shrink-0 items-center gap-1 border-b border-border px-2 text-muted-foreground">
				<span className="min-w-0 flex-1 truncate">
					{t("Change {{at, number}} of {{of, number}}", { at: at + 1, of })}
				</span>
				{readOnly ? null : (
					<Button size="sm" className="h-5" onClick={onRevert}>
						{t("Revert these lines")}
					</Button>
				)}
				<IconButton
					icon={ChevronUp}
					label={t("Previous change")}
					className="size-5"
					onClick={() => onStep(-1)}
				/>
				<IconButton
					icon={ChevronDown}
					label={t("Next change")}
					className="size-5"
					onClick={() => onStep(1)}
				/>
				<IconButton icon={X} label={t("Close")} className="size-5" onClick={onClose} />
			</header>
			{change.before.length === 0 ? (
				<p className="px-3 py-1.5 text-muted-foreground">
					{t("The last commit doesn't have these lines.")}
				</p>
			) : (
				<pre
					// Focus lets the keys scroll it.
					tabIndex={0}
					className="min-h-0 flex-1 overflow-auto bg-(--diff-removed)/10 px-3 py-1 font-mono whitespace-pre text-foreground outline-none select-text"
				>
					{change.before.join("\n")}
				</pre>
			)}
		</section>
	);
};

/**
 * Marks the lines that differ from `committed` in the editor's margin, and
 * gives the peek a click on one opens, to draw anywhere.
 */
export const useChangedLines = (
	code: CodeEditor | null,
	committed: Committed | null,
	readOnly: boolean
): ReactPortal | null => {
	const [changes, setChanges] = useState<readonly Change[]>([]);
	const latest = useRef(changes);
	const [open, setOpen] = useState<number | null>(null);
	// Where the peek draws, while it's open.
	const [node, setNode] = useState<HTMLElement | null>(null);
	const text = committed?.known ? committed.text : null;

	useEffect(() => {
		const model = code?.getModel();
		if (!code || !model || text === null) return;
		const marks = code.createDecorationsCollection();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const look = () => {
			if (model.isDisposed()) return;
			const found =
				model.getLineCount() > MOST_LINES ? [] : changesBetween(text, model.getValue(1));
			latest.current = found;
			setChanges(found);
			marks.set(decorationsOf(found));
		};
		look();
		const { MouseTargetType } = monacoNow().monaco.editor;
		const listening = [
			model.onDidChangeContent(() => {
				clearTimeout(timer);
				timer = setTimeout(look, PAUSE_MS);
			}),
			code.onMouseDown(({ target, event }) => {
				if (target.type !== MouseTargetType.GUTTER_LINE_DECORATIONS || !event.leftButton)
					return;
				if (!target.element?.className.includes("editor-line-")) return;
				const at = changeAt(latest.current, target.position.lineNumber);
				if (at >= 0) setOpen((was) => (was === at ? null : at));
			}),
		];
		return () => {
			clearTimeout(timer);
			for (const one of listening) one.dispose();
			marks.clear();
			latest.current = [];
			setChanges([]);
			setOpen(null);
		};
	}, [code, text]);

	const change = open === null ? undefined : changes[open];
	useEffect(() => {
		if (!code || !change) return;
		const { monaco } = monacoNow();
		const line = code.getOption(monaco.editor.EditorOption.lineHeight);
		const shown = Math.min(PEEK_LINES, Math.max(1, change.before.length));
		const node = document.createElement("div");
		// Over the lines, so its keys and presses are its own.
		node.style.zIndex = "10";
		let zone = "";
		code.changeViewZones((zones) => {
			zone = zones.addZone({
				afterLineNumber: change.kind === "removed" ? change.first - 1 : change.last,
				heightInPx: 26 + 10 + shown * line,
				domNode: node,
				suppressMouseDown: false,
			});
			setNode(node);
		});
		code.revealLineInCenterIfOutsideViewport(change.first, 1);
		// A zone is as wide as the longest line, and this only what you see.
		const fit = () => {
			node.style.maxWidth = `${code.getLayoutInfo().contentWidth}px`;
		};
		fit();
		const listening = [
			code.onDidLayoutChange(fit),
			code.onKeyDown((event) => {
				if (event.keyCode !== monaco.KeyCode.Escape) return;
				event.preventDefault();
				setOpen(null);
			}),
		];
		return () => {
			for (const one of listening) one.dispose();
			code.changeViewZones((zones) => zones.removeZone(zone));
			setNode(null);
		};
	}, [code, change]);

	if (!code || !change || open === null || !node) return null;
	const close = () => {
		setOpen(null);
		code.focus();
	};
	return createPortal(
		<Peek
			change={change}
			at={open}
			of={changes.length}
			readOnly={readOnly}
			onClose={close}
			onStep={(by) => {
				const next = (open + by + changes.length) % changes.length;
				setOpen(next);
				goTo(code, { line: changes[next]!.first });
			}}
			onRevert={() => {
				const model = code.getModel();
				if (!model) return;
				code.pushUndoStop();
				code.executeEdits(
					"revert",
					modelEdits([undoChange(change)], model.getLineCount(), (line) =>
						model.getLineLength(line)
					)
				);
				code.pushUndoStop();
				close();
			}}
		/>,
		node
	);
};
