// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Closing a file with changes that aren't saved, one tab of it or the whole
// window: it asks to save them, drop them or stay.

import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

import type { Services } from "@/app/services";
import { requestAnswer } from "@/components/confirm";
import type { FilesAt } from "@maxhq/shared/bindings";
import { nameOf } from "@maxhq/shared/folders/path";
import { t } from "@maxhq/shared/i18n";

import { panesShowing, sessionAt, unsavedFiles, watchUnsaved } from "./sessions";

/** Asks about a file's unsaved changes before its last tab closes. Resolves with whether it may. */
export const mayClose = async (services: Services, at: FilesAt, path: string): Promise<boolean> => {
	const documents = sessionAt(services, at)?.documents;
	const doc = documents?.store.getState().open.get(path);
	if (!documents || !doc?.dirty || panesShowing(services, at, path) > 1) return true;
	const answer = await requestAnswer(services, {
		title: t("Save the changes to {{name}}?", { name: nameOf(path) }),
		detail: t("They're lost if you don't."),
		action: t("Save"),
		safe: true,
		alternative: t("Don't save"),
	});
	if (answer === "alternative") return true;
	return answer === "action" && (await documents.save(path));
};

// Asks about every unsaved file at once. Resolves with whether the window may close.
const mayCloseAll = async (services: Services): Promise<boolean> => {
	const files = unsavedFiles(services);
	if (files.length === 0) return true;
	const answer = await requestAnswer(services, {
		title: t("Save the changes to {{count, number}} files?", { count: files.length }),
		detail: t("They're lost if you don't."),
		action: t("Save all"),
		safe: true,
		alternative: t("Don't save"),
		lines: {
			label: t("Not saved yet"),
			items: files.map((file) => file.path),
			note: "",
		},
	});
	if (answer === "alternative") return true;
	if (answer !== "action") return false;
	const saved = await Promise.all(files.map(({ session, path }) => session.documents.save(path)));
	return saved.every(Boolean);
};

const askInBrowser = (event: BeforeUnloadEvent) => event.preventDefault();

/**
 * Has the window ask before it closes, while there are unsaved files. It
 * listens only then, since a window with a listener waits for the page to
 * let it close. Returns a call that stops.
 */
export const watchWindowClose = (services: Services): (() => void) => {
	let stop: (() => void) | null = null;
	const listen = (): (() => void) => {
		if (!isTauri()) {
			window.addEventListener("beforeunload", askInBrowser);
			return () => window.removeEventListener("beforeunload", askInBrowser);
		}
		const own = getCurrentWindow();
		const listening = own.onCloseRequested(async (event) => {
			event.preventDefault();
			if (await mayCloseAll(services)) await own.destroy();
		});
		listening.catch(console.error);
		return () => void listening.then((off) => off()).catch(() => {});
	};
	const stopWatching = watchUnsaved(services, (any) => {
		stop?.();
		stop = any ? listen() : null;
	});
	return () => {
		stopWatching();
		stop?.();
	};
};
