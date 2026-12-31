// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Monaco on the page: one editor for a pane, on the model every pane of the
// file shares. It opens where you were in the file, goes where it's asked to
// go, lays itself out when its pane's size changes, and lets go of
// everything when the pane does.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { type Services, useServices } from "@/app/services";
import { panesOf } from "@/layout/panes";
import { focusNowhere } from "@/lib/focus";
import { registerRawTarget } from "@/raw-clipboard/targets";
import type { FilesAt } from "@maxhq/shared/bindings";
import type { TextBuffer } from "@maxhq/shared/editor/documents";
import { useI18n } from "@maxhq/shared/i18n";

import { modelOf } from "./buffer";
import { visit } from "./history";
import { type editor, monacoNow } from "./monaco";
import { tabSizePref, useLookOptions } from "./prefs";
import { askReveal, type Spot, takeReveal, watchReveals } from "./reveal";
import { keepView, viewOf } from "./views";

/** An editor's own handle. */
export type CodeEditor = editor.IStandaloneCodeEditor;

/** What every editor here has, a diff's two sides too. */
export const baseOptions = (): editor.IEditorOptions & editor.IGlobalEditorOptions => ({
	accessibilitySupport: "auto",
	automaticLayout: false,
	bracketPairColorization: { enabled: true },
	contextmenu: false,
	copyWithSyntaxHighlighting: false,
	fixedOverflowWidgets: true,
	fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono-stack"),
	fontLigatures: false,
	guides: { indentation: true, bracketPairs: "active" },
	lineNumbersMinChars: 4,
	links: true,
	occurrencesHighlight: "singleFile",
	overviewRulerBorder: false,
	padding: { top: 6, bottom: 6 },
	// Nothing here completes words, which would only get in the way of Enter.
	quickSuggestions: false,
	suggestOnTriggerCharacters: false,
	wordBasedSuggestions: "off",
	parameterHints: { enabled: false },
	renderWhitespace: "selection",
	scrollBeyondLastLine: true,
	scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12, useShadows: true },
	smoothScrolling: false,
	stickyScroll: { enabled: true },
	unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
	unusualLineTerminators: "off",
});

// How many frames an editor looks after the focus it was asked to take.
const FOCUS_TRIES = 10;

/** Puts the cursor at a place, or selects what's there, and shows it. */
export const goTo = (code: CodeEditor, { line, column = 1, length = 0 }: Spot): void => {
	const { monaco } = monacoNow();
	const model = code.getModel();
	if (!model) return;
	const start = model.validatePosition({ lineNumber: line, column });
	const end = model.validatePosition({ lineNumber: line, column: column + length });
	code.setSelection(monaco.Range.fromPositions(start, end));
	code.revealRangeInCenterIfOutsideViewport(monaco.Range.fromPositions(start, end), 1);
};

/**
 * Follows what's asked of a file from outside, such as the line a search
 * found: puts the cursor there and takes your keys when the ask says so.
 * Returns a call that stops.
 */
export const followAsks = (
	services: Services,
	pane: string,
	code: CodeEditor,
	at: FilesAt,
	path: string
): (() => void) => {
	let frame = 0;
	// Whether it still has to take your keys.
	let owes = false;
	// A pane that's just opening isn't in the page yet and takes no focus, or
	// loses it as dockview puts it in its place. So this looks for a few frames
	// more, until something else has your keys.
	const focus = (tries: number) => {
		if (!code.hasTextFocus() || focusNowhere()) code.focus();
		owes = tries > 0;
		if (owes)
			frame = requestAnimationFrame(() => {
				owes = code.hasTextFocus() || focusNowhere();
				if (owes) focus(tries - 1);
			});
	};
	const go = () => {
		// A file split over two panes answers in the one you went to.
		if (panesOf(services).api()?.activePanel?.id !== pane) return;
		const ask = takeReveal(at, path);
		if (!ask) return;
		if (ask.spot) goTo(code, ask.spot);
		if (ask.focus) focus(FOCUS_TRIES);
	};
	go();
	const stop = watchReveals(go);
	return () => {
		cancelAnimationFrame(frame);
		stop();
		// The editor that takes its place does what this one couldn't.
		if (owes) askReveal(at, path, { spot: null, focus: true });
	};
};

/** Lays an editor out whenever its box changes size. */
export const useLayout = (
	box: React.RefObject<HTMLElement | null>,
	code: { readonly layout: (size: editor.IDimension) => void } | null
): void =>
	useLayoutEffect(() => {
		const at = box.current;
		if (!at || !code) return;
		const sizes = new ResizeObserver(([entry]) => {
			const { width = 0, height = 0 } = entry?.contentRect ?? {};
			// A pane behind another has no size, and keeps its look till it shows.
			if (width > 0 && height > 0) code.layout({ width, height });
		});
		sizes.observe(at);
		return () => sizes.disconnect();
	}, [box, code]);

/** Lets the app's own copy, cut and paste work on an editor's text. */
export const useRawTarget = (code: CodeEditor | null): void =>
	useEffect(() => {
		const element = code?.getDomNode();
		if (!code || !element) return;
		const { monaco } = monacoNow();
		const { readOnly } = monaco.editor.EditorOption;
		return registerRawTarget(element, {
			selected: () => {
				const selections = code.getSelections()?.filter((one) => !one.isEmpty()) ?? [];
				const texts = selections.map((one) => code.getModel()?.getValueInRange(one) ?? "");
				return texts.length > 0 ? texts.join("\n") : null;
			},
			editable: () => !code.getOption(readOnly),
			remove: () =>
				void code.executeEdits(
					"app",
					(code.getSelections() ?? []).map((range) => ({ range, text: "" }))
				),
			insert: (text) => {
				code.focus();
				code.trigger("app", "paste", { text, pasteOnNewLine: false });
			},
		});
	}, [code]);

/** A file's text to type in. */
export const CodeHost = ({
	pane,
	at,
	path,
	buffer,
	readOnly,
	onEditor,
}: {
	/** The pane's ID. */
	pane: string;
	at: FilesAt;
	path: string;
	buffer: TextBuffer;
	readOnly: boolean;
	/** Hears of the editor once it's up, and null as it goes. */
	onEditor: (code: CodeEditor | null) => void;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const box = useRef<HTMLDivElement>(null);
	const [code, setCode] = useState<CodeEditor | null>(null);
	const look = useLookOptions();
	const tabSize = tabSizePref.use(services);
	const name = readOnly ? t("{{path}}, read-only", { path }) : path;
	const first = useRef({ at, path, look, name, readOnly, tabSize });
	const heard = useRef(onEditor);
	useEffect(() => {
		heard.current = onEditor;
	});

	useLayoutEffect(() => {
		const { monaco } = monacoNow();
		const { at, path, look, name, readOnly, tabSize } = first.current;
		const model = modelOf(buffer);
		// The file's own indents win over the setting.
		model.detectIndentation(true, tabSize);
		const made = monaco.editor.create(box.current!, {
			...baseOptions(),
			...look,
			ariaLabel: name,
			model,
			readOnly,
			readOnlyMessage: { value: t("You can't write this file here.") },
			tabSize,
		});
		const view = viewOf(at, path);
		if (view) made.restoreViewState(view);
		const stopAsks = followAsks(services, pane, made, at, path);
		const keep = () => keepView(at, path, made.saveViewState());
		const here = () => {
			const spot = made.getPosition();
			if (spot && made.hasTextFocus())
				visit(services, { at, path, line: spot.lineNumber, column: spot.column });
		};
		const listening = [
			made.onDidBlurEditorWidget(keep),
			made.onDidFocusEditorText(here),
			made.onDidChangeCursorPosition(here),
			// The app's menu opens on a right click, which leaves the cursor alone.
			made.onContextMenu(({ target }) => {
				const at = target.position;
				if (!at || made.getSelections()?.some((one) => one.containsPosition(at))) return;
				made.setPosition(at);
			}),
		];
		window.addEventListener("pagehide", keep);
		setCode(made);
		heard.current(made);
		return () => {
			keep();
			window.removeEventListener("pagehide", keep);
			for (const one of listening) one.dispose();
			stopAsks();
			heard.current(null);
			setCode(null);
			// The model belongs to the file, not to this pane.
			made.setModel(null);
			made.dispose();
		};
		// Its options follow below. Making the editor again would lose your place.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [buffer]);

	useEffect(() => {
		code?.updateOptions({ ...look, ariaLabel: name, readOnly });
		// `look` is new with each draw, so its parts say when it changed.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [code, name, readOnly, look.fontSize, look.minimap.enabled, look.wordWrap]);
	useLayout(box, code);
	useRawTarget(code);
	return <div ref={box} className="absolute inset-0 overflow-hidden" />;
};
