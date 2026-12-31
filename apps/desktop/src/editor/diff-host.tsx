// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Two versions of a file side by side, or one over the other in a narrow
// pane: another text on the left, and on the right the file's own, which you
// can type in.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useServices } from "@/app/services";
import type { FilesAt } from "@maxhq/shared/bindings";
import type { TextBuffer } from "@maxhq/shared/editor/documents";
import { useI18n } from "@maxhq/shared/i18n";

import { colorModel, modelOf } from "./buffer";
import { baseOptions, type CodeEditor, followAsks, useLayout, useRawTarget } from "./code-host";
import { createModel, type editor, monacoNow } from "./monaco";
import { useLookOptions } from "./prefs";
import { placeAt } from "./sessions";

/** Shows `before` against the file's text. */
export const DiffHost = ({
	pane,
	at,
	path,
	before,
	side,
	beforeLabel,
	buffer,
	readOnly,
	onEditor,
}: {
	/** The pane's ID. */
	pane: string;
	at: FilesAt;
	path: string;
	before: string;
	side: "committed" | "disk";
	/** What a screen reader calls the left side. */
	beforeLabel: string;
	buffer: TextBuffer;
	readOnly: boolean;
	/** Hears of the side you type in once it's up, and null as it goes. */
	onEditor: (code: CodeEditor | null) => void;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const box = useRef<HTMLDivElement>(null);
	const [diff, setDiff] = useState<editor.IStandaloneDiffEditor | null>(null);
	const look = useLookOptions();
	const first = useRef({ path, look, before, beforeLabel, readOnly });
	const heard = useRef(onEditor);
	useEffect(() => {
		heard.current = onEditor;
	});

	useLayoutEffect(() => {
		const { monaco } = monacoNow();
		const { path, look, before, beforeLabel, readOnly } = first.current;
		const old = createModel(before, { ...placeAt(services, at, path), side });
		void colorModel(old, path).catch(() => {});
		const made = monaco.editor.createDiffEditor(box.current!, {
			...baseOptions(),
			...look,
			minimap: { enabled: false },
			diffAlgorithm: "advanced",
			originalAriaLabel: beforeLabel,
			modifiedAriaLabel: path,
			originalEditable: false,
			readOnly,
			renderGutterMenu: false,
			renderMarginRevertIcon: !readOnly,
			renderOverviewRuler: true,
			renderSideBySide: true,
			useInlineViewWhenSpaceIsLimited: true,
			renderSideBySideInlineBreakpoint: 720,
			hideUnchangedRegions: { enabled: false },
		});
		made.setModel({ original: old, modified: modelOf(buffer) });
		const code = made.getModifiedEditor() as CodeEditor;
		const stopAsks = followAsks(services, pane, code, at, path);
		// The first change shows once they're compared.
		const compared = made.onDidUpdateDiff(() => {
			compared.dispose();
			made.revealFirstDiff();
		});
		setDiff(made);
		heard.current(code);
		return () => {
			stopAsks();
			compared.dispose();
			heard.current(null);
			setDiff(null);
			made.setModel(null);
			made.dispose();
			old.dispose();
		};
		// Its texts and options follow below. Making it again would lose your place.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [buffer]);

	useEffect(() => {
		const old = diff?.getModel()?.original;
		if (old && old.getValue() !== before) old.setValue(before);
	}, [diff, before]);
	useEffect(() => {
		diff?.updateOptions({ fontSize: look.fontSize, lineHeight: look.lineHeight, readOnly });
		diff?.updateOptions({ wordWrap: look.wordWrap });
	}, [diff, look.fontSize, look.lineHeight, look.wordWrap, readOnly]);
	useLayout(box, diff);
	useRawTarget((diff?.getModifiedEditor() as CodeEditor | undefined) ?? null);
	return (
		<div
			ref={box}
			role="group"
			aria-label={t("Changes in {{path}}", { path })}
			className="absolute inset-0 overflow-hidden"
		/>
	);
};
