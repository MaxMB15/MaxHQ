// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Saving by itself, when you said so in Settings: a moment after you stop
// typing, or as you leave the file.

import { useEffect } from "react";

import { useServices } from "@/app/services";
import type { EditorSession } from "@maxhq/shared/editor/session";

import type { CodeEditor } from "./code-host";
import { autoSavePref } from "./prefs";

/** How long you stop typing before it saves. */
const PAUSE_MS = 1_000;

/** Saves the file at `path` while `code` shows it. */
export const useAutoSave = (
	session: EditorSession | null,
	path: string,
	code: CodeEditor | null
): void => {
	const when = autoSavePref.use(useServices());
	useEffect(() => {
		if (!session || !code || when === "off") return;
		const save = () => {
			const doc = session.documents.store.getState().open.get(path);
			// One that failed or waits for you is yours to save.
			if (doc?.dirty && !doc.conflict && !doc.saving) void session.documents.save(path);
		};
		if (when === "leave") {
			const leaving = code.onDidBlurEditorWidget(save);
			window.addEventListener("blur", save);
			return () => {
				leaving.dispose();
				window.removeEventListener("blur", save);
			};
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const typing = code.onDidChangeModelContent(() => {
			clearTimeout(timer);
			timer = setTimeout(save, PAUSE_MS);
		});
		return () => {
			clearTimeout(timer);
			typing.dispose();
			save();
		};
	}, [session, path, code, when]);
};
