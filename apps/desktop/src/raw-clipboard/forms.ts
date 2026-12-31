// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether the usual copy, cut and paste keys keep formatting or work as raw
// text, set in Settings for copy and cut together and for paste. The keys
// in keys.ts do the other one. This is the one place that says what a key
// does: the keys themselves, the menus, the Keyboard card and the shortcut
// list all read it here.

import { t as translate } from "@maxhq/shared/i18n";

import type { Chord } from "@/keys/chord";
import { onMac } from "@/native/platform";

import type { ClipboardEdit } from "./keys";

/** With its formatting, pills and visuals, or as raw text. */
export type Form = "formatted" | "raw";

/** What the usual keys do. Cut goes with copy. */
export type UsualForms = { readonly copy: Form; readonly paste: Form };

/** The usual keys work as raw text, so what you copy from an agent is what it wrote. */
export const DEFAULT_FORMS: UsualForms = { copy: "raw", paste: "raw" };

/** The form the usual key works in. */
export const usualForm = (edit: ClipboardEdit, forms: UsualForms): Form =>
	edit === "paste" ? forms.paste : forms.copy;

/** The form the other key works in, the one set in Settings. */
export const otherForm = (edit: ClipboardEdit, forms: UsualForms): Form =>
	usualForm(edit, forms) === "raw" ? "formatted" : "raw";

/** The words for an edit in a form that isn't the usual key's. */
export const editLabel = (edit: ClipboardEdit, form: Form): string => {
	switch (edit) {
		case "copy":
			return form === "raw"
				? translate("Copy as raw text")
				: translate("Copy with formatting");
		case "cut":
			return form === "raw" ? translate("Cut as raw text") : translate("Cut with formatting");
		case "paste":
			return form === "raw"
				? translate("Paste as raw text")
				: translate("Paste with formatting");
	}
};

/** What the other key does, in words. */
export const otherLabel = (edit: ClipboardEdit, forms: UsualForms): string =>
	editLabel(edit, otherForm(edit, forms));

const USUAL_CODES: Readonly<Record<ClipboardEdit, string>> = {
	copy: "KeyC",
	cut: "KeyX",
	paste: "KeyV",
};

/** The usual key: Command and C, X or V on a Mac, and Control with it elsewhere. */
export const usualKey = (edit: ClipboardEdit): Chord => ({
	code: USUAL_CODES[edit],
	control: !onMac(),
	alt: false,
	shift: false,
	meta: onMac(),
});

// Bump when the saved shape changes, so old settings read as the defaults.
const VERSION = 1;

/** Saves the forms as text. */
export const writeForms = (forms: UsualForms): string =>
	JSON.stringify({ version: VERSION, ...forms });

const formFrom = (value: unknown, fallback: Form): Form =>
	value === "formatted" || value === "raw" ? value : fallback;

/** Reads saved forms, each one that doesn't check out as its default. */
export const readForms = (raw: string | null): UsualForms => {
	let saved: unknown;
	try {
		saved = raw === null ? null : JSON.parse(raw);
	} catch {
		return DEFAULT_FORMS;
	}
	if (typeof saved !== "object" || saved === null) return DEFAULT_FORMS;
	const { version, copy, paste } = saved as Record<string, unknown>;
	if (version !== VERSION) return DEFAULT_FORMS;
	return {
		copy: formFrom(copy, DEFAULT_FORMS.copy),
		paste: formFrom(paste, DEFAULT_FORMS.paste),
	};
};
