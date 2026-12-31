// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The line under a file: where the cursor is, how it's indented, its
// encoding, line endings and language, and what an agent just changed in it.

import { Lock } from "lucide-react";
import { useCallback, useRef, useSyncExternalStore } from "react";

import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import type { FileFacts } from "@maxhq/shared/bindings";
import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import type { CodeEditor } from "./code-host";
import { editorLanguage, LANGUAGE_NAMES } from "./languages";
import type { editor, IDisposable } from "./monaco";
import { TAB_SIZES } from "./prefs";

// A value of the editor's as React state, kept while it's the same text.
const useEditorText = (
	code: CodeEditor,
	on: (code: CodeEditor, changed: () => void) => IDisposable[],
	read: (code: CodeEditor) => string
): string => {
	const subscribe = useCallback(
		(changed: () => void) => {
			const listening = on(code, changed);
			return () => listening.forEach((one) => one.dispose());
		},
		[code, on]
	);
	return useSyncExternalStore(subscribe, () => read(code));
};

const onCursor = (code: CodeEditor, changed: () => void) => [
	code.onDidChangeCursorSelection(changed),
	code.onDidChangeModel(changed),
];

// The cursor and the selection as numbers: line, column, characters, cursors.
const cursorOf = (code: CodeEditor): string => {
	const at = code.getPosition();
	const picked = code.getSelections() ?? [];
	const model = code.getModel();
	const chars = model
		? picked.reduce((sum, one) => sum + model.getValueLengthInRange(one), 0)
		: 0;
	return [at?.lineNumber ?? 1, at?.column ?? 1, chars, picked.length].join(" ");
};

const onIndent = (code: CodeEditor, changed: () => void) => {
	const model = code.getModel();
	return model ? [model.onDidChangeOptions(changed)] : [];
};

const indentOf = (code: CodeEditor): string => {
	const options: editor.TextModelResolvedOptions | undefined = code.getModel()?.getOptions();
	return `${options?.insertSpaces === false ? "tabs" : "spaces"} ${options?.tabSize ?? 4}`;
};

const PART =
	"inline-flex h-full shrink-0 items-center gap-1 rounded-[3px] px-1.5 outline-none tabular-nums";
const PRESS = cn(
	PART,
	"hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-foreground"
);

const Cursor = ({ code }: { code: CodeEditor }) => {
	const { t } = useI18n();
	const [line, column, chars, cursors] = useEditorText(code, onCursor, cursorOf)
		.split(" ")
		.map(Number) as [number, number, number, number];
	const plain = (n: number) => formatNumber(n, { useGrouping: false });
	return (
		<button
			type="button"
			className={PRESS}
			title={t("Go to a line")}
			onClick={() => {
				code.focus();
				void code.getAction("editor.action.gotoLine")?.run();
			}}
		>
			{cursors > 1
				? t("{{count, number}} cursors", { count: cursors })
				: t("Ln {{line}}, Col {{column}}", { line: plain(line), column: plain(column) })}
			{chars > 0 ? <span>{t("({{count, number}} selected)", { count: chars })}</span> : null}
		</button>
	);
};

const Indent = ({ code }: { code: CodeEditor }) => {
	const { t } = useI18n();
	const now = useEditorText(code, onIndent, indentOf);
	const [kind, size] = now.split(" ") as ["tabs" | "spaces", string];
	const said = (one: string, width: string | number) =>
		one === "tabs"
			? t("Tab size: {{size}}", { size: width })
			: t("Spaces: {{size}}", { size: width });
	const picked = useRef(false);
	return (
		<Menu>
			<MenuTrigger className={PRESS} title={t("How a new line indents")}>
				{said(kind, size)}
			</MenuTrigger>
			<MenuPopup
				side="top"
				align="end"
				width="sm"
				finalFocus={() => {
					if (picked.current) code.focus();
					return !picked.current;
				}}
			>
				<MenuRadioGroup
					value={now}
					onValueChange={(next: string) => {
						const [one, width] = next.split(" ");
						picked.current = true;
						code.getModel()?.updateOptions({
							insertSpaces: one === "spaces",
							tabSize: Number(width),
							indentSize: Number(width),
						});
					}}
				>
					{(["spaces", "tabs"] as const).flatMap((one) =>
						TAB_SIZES.map((width) => (
							<MenuRadioItem
								key={`${one} ${width}`}
								value={`${one} ${width}`}
								label={said(one, width)}
								closeOnClick
							/>
						))
					)}
				</MenuRadioGroup>
			</MenuPopup>
		</Menu>
	);
};

const ENCODINGS: Readonly<Record<FileFacts["encoding"], string>> = {
	utf8: "UTF-8",
	utf8_bom: "UTF-8 BOM",
	utf16_le: "UTF-16 LE",
	utf16_be: "UTF-16 BE",
	windows1252: "Windows 1252",
};

const ENDINGS: Readonly<Record<FileFacts["endings"], string>> = {
	lf: "LF",
	crlf: "CRLF",
	cr: "CR",
	mixed: "LF + CRLF",
};

/** The line itself. `note` says what just happened to the file. */
export const StatusLine = ({
	code,
	path,
	facts,
	saving,
	note,
}: {
	code: CodeEditor | null;
	path: string;
	facts: FileFacts | null;
	saving: boolean;
	note: string | null;
}) => {
	const { t } = useI18n();
	const language = editorLanguage(path);
	return (
		<footer className="flex h-[22px] shrink-0 items-center gap-0.5 overflow-hidden border-t border-border px-1.5 text-[11px] whitespace-nowrap text-muted-foreground">
			<span role="status" className="min-w-0 flex-1 truncate px-1 text-(--pill-agent-text)">
				{saving ? t("Saving…") : note}
			</span>
			{facts?.read_only ? (
				<span className={PART}>
					<Lock aria-hidden size={10} strokeWidth={2} />
					{t("Read-only")}
				</span>
			) : null}
			{code ? <Cursor code={code} /> : null}
			{code ? <Indent code={code} /> : null}
			{facts ? (
				<>
					<span className={PART} title={t("The file's encoding")}>
						{ENCODINGS[facts.encoding]}
					</span>
					<span className={PART} title={t("How its lines end")}>
						{ENDINGS[facts.endings]}
					</span>
				</>
			) : null}
			<span className={PART}>{language ? LANGUAGE_NAMES[language] : t("Plain text")}</span>
		</footer>
	);
};
