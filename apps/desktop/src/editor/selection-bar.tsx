// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The two buttons by what you select in a file: ask an agent about it, or
// comment on it.

import { MessageSquarePlus, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { useServices } from "@/app/services";
import { Button } from "@/components/ui/button";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import type { FilesAt } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";

import { askAboutLines, commentOnLines } from "./ask";
import type { CodeEditor } from "./code-host";
import { monacoNow } from "./monaco";

/** How long a selection holds still before the buttons come. */
const SETTLE_MS = 250;

let bars = 0;

/** A box Monaco keeps by the selection, while there's one and you're in the text. */
const useBarAt = (code: CodeEditor): HTMLElement | null => {
	const [box, setBox] = useState<HTMLElement | null>(null);
	useEffect(() => {
		const { monaco } = monacoNow();
		const { ABOVE, BELOW } = monaco.editor.ContentWidgetPositionPreference;
		const node = document.createElement("div");
		// Over the lines, and under what the editor opens itself.
		node.style.zIndex = "30";
		const id = `maxhq.selection.${(bars += 1)}`;
		let shown = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const widget = {
			allowEditorOverflow: true,
			suppressMouseDown: true,
			getId: () => id,
			getDomNode: () => node,
			getPosition: () => {
				const picked = code.getSelection();
				return picked
					? { position: picked.getStartPosition(), preference: [ABOVE, BELOW] }
					: null;
			},
		};
		const hide = () => {
			clearTimeout(timer);
			if (!shown) return;
			shown = false;
			code.removeContentWidget(widget);
			setBox(null);
		};
		const show = () => {
			const picked = code.getSelections() ?? [];
			const [only] = picked;
			if (picked.length !== 1 || !only || only.isEmpty() || !code.hasTextFocus())
				return hide();
			if (shown) return code.layoutContentWidget(widget);
			shown = true;
			code.addContentWidget(widget);
			setBox(node);
		};
		const changed = () => {
			hide();
			if (code.getSelection()?.isEmpty() === false) timer = setTimeout(show, SETTLE_MS);
		};
		const listening = [
			code.onDidChangeCursorSelection(changed),
			code.onDidBlurEditorText(() => {
				// A press on the buttons themselves takes the focus too.
				if (!node.contains(document.activeElement)) hide();
			}),
			code.onDidChangeModelContent(hide),
		];
		return () => {
			hide();
			for (const one of listening) one.dispose();
		};
	}, [code]);
	return box;
};

export const SelectionBar = ({
	at,
	path,
	code,
	secret,
}: {
	at: FilesAt;
	path: string;
	code: CodeEditor;
	secret: boolean;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const box = useBarAt(code);
	if (!box) return null;
	return createPortal(
		<div
			role="toolbar"
			aria-label={t("The selected lines")}
			onPointerDown={(event) => event.preventDefault()}
			className="mb-1 flex items-center gap-0.5 rounded-[7px] border border-input bg-popover p-0.5 font-sans whitespace-nowrap text-foreground shadow-md"
		>
			<Button
				tone="ghost"
				size="sm"
				title={t("Put these lines in the agent's message")}
				onClick={() => void askAboutLines(services, at, path, code, secret)}
			>
				<Sparkles aria-hidden size={12} strokeWidth={1.9} className="text-primary" />
				{t("Ask")}
				<kbd aria-hidden className="font-mono text-[10.5px] text-muted-foreground">
					{keyHint(SHORTCUTS.editorAsk)}
				</kbd>
			</Button>
			<Button
				tone="ghost"
				size="sm"
				title={t("Comment on these lines, to send with your other comments")}
				onClick={() => void commentOnLines(services, at, path, code, secret)}
			>
				<MessageSquarePlus aria-hidden size={12} strokeWidth={1.9} />
				{t("Comment")}
			</Button>
		</div>,
		box
	);
};
