// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import {
	configureLanguage,
	i18n,
	type Language,
	LANGUAGE_KEY,
	loadLanguages,
	refreshLanguage,
	type Words,
} from "@maxhq/shared/i18n";

// Each language is a file of its own in the build, since a window shows one
// of them and all five took longer to load than the rest of the app.
const WORDS: Record<Language, () => Promise<{ readonly default: Words }>> = {
	en: () => import("@maxhq/shared/i18n/words/en"),
	nl: () => import("@maxhq/shared/i18n/words/nl"),
	de: () => import("@maxhq/shared/i18n/words/de"),
	fr: () => import("@maxhq/shared/i18n/words/fr"),
	es: () => import("@maxhq/shared/i18n/words/es"),
};

/** Loads the interface language and follows changes in other windows. */
export const watchLanguage = (): (() => void) => {
	loadLanguages(async (language) => (await WORDS[language]()).default);
	const adapter = {
		read: () => localStorage.getItem(LANGUAGE_KEY),
		write: (choice: string) => localStorage.setItem(LANGUAGE_KEY, choice),
		systemLanguages: () =>
			navigator.languages.length ? navigator.languages : [navigator.language],
	};
	const stop = configureLanguage(adapter);
	const paint = () => {
		document.documentElement.lang = i18n.resolvedLanguage ?? "en";
	};
	const onStorage = (event: StorageEvent) => {
		if (event.key === LANGUAGE_KEY || event.key === null) configureLanguage(adapter);
	};
	window.addEventListener("storage", onStorage);
	window.addEventListener("languagechange", refreshLanguage);
	i18n.on("languageChanged", paint);
	paint();
	return () => {
		stop();
		window.removeEventListener("storage", onStorage);
		window.removeEventListener("languagechange", refreshLanguage);
		i18n.off("languageChanged", paint);
	};
};
