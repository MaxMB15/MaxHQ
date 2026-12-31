// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The menu a right click opens over a file's text. Monaco has one of its
// own, whose Paste can't read the clipboard in the app's webview, so this one
// takes its place and goes through the app's clipboard.

import {
	ClipboardPaste,
	Copy,
	CopyPlus,
	FolderTree,
	MessageSquarePlus,
	Scissors,
	Search,
	Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";

import { useServices } from "@/app/services";
import { MenuItem, MenuSeparator } from "@/components/ui/menu";
import { keyHint, SHORTCUTS, type Shortcut } from "@/layout/shortcuts";
import { readClipboardText, writeClipboardText } from "@/native/clipboard";
import type { FilesAt } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";

import { askAboutLines, commentOnLines } from "./ask";
import type { CodeEditor } from "./code-host";
import { showInExplorer } from "./column-store";
import { monacoNow } from "./monaco";
import { RevealItem } from "./reveal-item";

// Monaco's own keys, which the menu only shows.
const own = (label: string, more: Partial<Shortcut> = {}): string =>
	keyHint({ label, code: "", ...more });

/** Puts the picked text on the clipboard, or the cursor's whole line. */
const copy = async (code: CodeEditor, cut: boolean): Promise<void> => {
	const model = code.getModel();
	const picked = code.getSelections() ?? [];
	if (!model || picked.length === 0) return;
	const { monaco } = monacoNow();
	const ranges = picked.map((one) =>
		one.isEmpty() ? new monaco.Range(one.startLineNumber, 1, one.startLineNumber + 1, 1) : one
	);
	await writeClipboardText(ranges.map((one) => model.getValueInRange(one)).join(""));
	if (!cut) return;
	code.pushUndoStop();
	code.executeEdits(
		"cut",
		ranges.map((range) => ({ range, text: "" }))
	);
	code.pushUndoStop();
};

const paste = async (code: CodeEditor): Promise<void> => {
	const text = await readClipboardText();
	if (text) code.trigger("menu", "paste", { text, pasteOnNewLine: false });
};

export const FileMenuItems = ({
	at,
	path,
	absolute,
	code,
	secret,
}: {
	at: FilesAt;
	path: string;
	/** Its path on the device, once that's known. */
	absolute: string | null;
	code: CodeEditor;
	secret: boolean;
}): ReactNode => {
	const { t } = useI18n();
	const services = useServices();
	const readOnly = code.getOption(monacoNow().monaco.editor.EditorOption.readOnly);
	const then = (run: () => unknown) => () => {
		code.focus();
		Promise.resolve(run()).catch(console.error);
	};
	return (
		<>
			<MenuItem
				icon={Sparkles}
				label={t("Ask an agent about this")}
				keys={keyHint(SHORTCUTS.editorAsk)}
				onClick={() => void askAboutLines(services, at, path, code, secret)}
			/>
			<MenuItem
				icon={MessageSquarePlus}
				label={t("Comment for the agent")}
				onClick={() => void commentOnLines(services, at, path, code, secret)}
			/>
			<MenuSeparator />
			<MenuItem
				icon={Scissors}
				label={t("Cut")}
				keys={own("X")}
				disabled={readOnly}
				onClick={then(() => copy(code, true))}
			/>
			<MenuItem
				icon={Copy}
				label={t("Copy")}
				keys={own("C")}
				onClick={then(() => copy(code, false))}
			/>
			<MenuItem
				icon={ClipboardPaste}
				label={t("Paste")}
				keys={own("V")}
				disabled={readOnly}
				onClick={then(() => paste(code))}
			/>
			<MenuSeparator />
			<MenuItem
				icon={Search}
				label={t("Find")}
				keys={own("F")}
				onClick={then(() => code.getAction("actions.find")?.run())}
			/>
			<MenuItem
				icon={CopyPlus}
				label={t("Change all occurrences")}
				keys={own("L", { shift: true })}
				disabled={readOnly}
				onClick={then(() => code.getAction("editor.action.selectHighlights")?.run())}
			/>
			<MenuSeparator />
			<MenuItem
				icon={FolderTree}
				label={t("Show in the Explorer")}
				onClick={() => showInExplorer(services, at, path)}
			/>
			<RevealItem at={at} path={absolute} />
			<MenuItem
				icon={Copy}
				label={t("Copy path")}
				disabled={absolute === null}
				onClick={then(() => absolute && writeClipboardText(absolute))}
			/>
			<MenuItem
				icon={Copy}
				label={t("Copy relative path")}
				onClick={then(() => writeClipboardText(path))}
			/>
		</>
	);
};
