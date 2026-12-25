// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { createInstance, type TOptions } from "i18next";
import { useMemo, useSyncExternalStore } from "react";
import { initReactI18next } from "react-i18next";
import en from "./i18n/words/en";
import { wordingFor, type InterfaceOs, type OsWording } from "./lib/os";

export const LANGUAGES = ["en", "nl", "de", "fr", "es"] as const;
export type Language = (typeof LANGUAGES)[number];
export type LanguageChoice = Language | "system";
export const LANGUAGE_KEY = "maxhq.interface-language";

export const languageChoiceOf = (value: unknown): LanguageChoice =>
	typeof value === "string" && (value === "system" || LANGUAGES.includes(value as Language))
		? (value as LanguageChoice)
		: "system";

export const languageFor = (choice: unknown, systemLanguages: readonly string[]): Language => {
	const selected = languageChoiceOf(choice);
	if (selected !== "system") return selected;
	const base = systemLanguages[0]?.replace(/_/g, "-").split("-")[0]?.toLowerCase();
	return LANGUAGES.includes(base as Language) ? (base as Language) : "en";
};

export const i18n = createInstance();
void i18n.use(initReactI18next).init({
	lng: "en",
	fallbackLng: "en",
	supportedLngs: [...LANGUAGES],
	initAsync: false,
	keySeparator: false,
	nsSeparator: false,
	interpolation: { escapeValue: false },
	// The other languages come through `addLanguage`. English is where a
	// missing word falls back to, so it's always here.
	resources: { en: { translation: en } },
});

/** A language's words, by their keys. */
export type Words = Readonly<Record<string, string>>;

/** Holds a language's words, so picking it changes the text at once. */
export const addLanguage = (language: Language, words: Words): void => {
	i18n.addResourceBundle(language, "translation", words);
	said.clear();
};

const hasLanguage = (language: Language) => i18n.hasResourceBundle(language, "translation");

let load: ((language: Language) => Promise<Words>) | null = null;
let loading: Promise<void> = Promise.resolve();

/** Has a language's words come through `from` the first time it's picked. */
export const loadLanguages = (from: (language: Language) => Promise<Words>): void => {
	load = from;
};

/** Settles once the words of the language picked last are in. */
export const languageReady = (): Promise<void> => loading;

let osWording: OsWording | undefined;

// The text of each key asked for without options. Looking one up takes
// i18next several microseconds, and the sidebar and an open conversation
// ask for hundreds as they draw. It starts over when the words change.
const said = new Map<string, string>();

/**
 * Words the interface for the system the app runs on, once at start-up:
 * text that names the Mac takes its `_windows` or `_linux` form there, and
 * text that names iOS its `_android` form on an Android phone. Text keeps
 * its own words on macOS and iOS, wherever there's no variant, and until
 * this is called. A call that passes its own `context`, even an undefined
 * one, such as text about another device, keeps it.
 */
export const setInterfaceOs = (os: InterfaceOs | null): void => {
	osWording = wordingFor(os);
	said.clear();
};

export const t = (key: string, options?: TOptions): string => {
	if (options !== undefined) return lookUp(key, options);
	const held = said.get(key);
	if (held !== undefined) return held;
	const text = lookUp(key);
	said.set(key, text);
	return text;
};

const lookUp = (key: string, options?: TOptions): string => {
	const values: Record<string, unknown> = Object.fromEntries(
		Object.entries(options ?? {}).map(([name, value]) => [
			name,
			name !== "count" && typeof value === "number" && !key.includes(`{{${name},`)
				? formatNumber(value)
				: value,
		])
	);
	if (osWording && !("context" in values)) values.context = osWording;
	return String(i18n.t(key, values));
};

export type LanguagePreferences = {
	readonly read: () => string | null;
	readonly write: (choice: LanguageChoice) => void;
	readonly systemLanguages: () => readonly string[];
};
let preferences: LanguagePreferences = {
	read: () => null,
	write: () => {},
	systemLanguages: () => ["en"],
};
let choice: LanguageChoice = "system";
const listeners = new Set<() => void>();
// How often the texts were drawn again, which makes each time a new one.
let refreshed = 0;
const notify = () => {
	for (const listener of listeners) listener();
};
i18n.on("languageChanged", () => {
	said.clear();
	notify();
});
/**
 * Draws every text again, for when something in the texts changed besides
 * the language, such as the keys the hints name.
 */
export const refreshTexts = (): void => {
	said.clear();
	refreshed += 1;
	notify();
};

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};
const snapshot = () => `${refreshed}:${choice}:${i18n.resolvedLanguage ?? i18n.language}`;

const apply = (): Promise<void> => {
	let system: readonly string[] = [];
	try {
		system = preferences.systemLanguages();
	} catch {
		/* Use English when the platform has no locale. */
	}
	const language = languageFor(choice, system);
	if (load && !hasLanguage(language)) {
		// The text changes once the words are in, to the language picked by then.
		loading = load(language)
			.then((words) => addLanguage(language, words))
			.catch((error: unknown) => {
				// English under the language's own numbers and dates.
				console.warn(`Couldn't load the words for ${language}`, error);
				addLanguage(language, {});
			})
			.then(apply);
	} else {
		loading = Promise.resolve();
		void i18n.changeLanguage(language);
	}
	notify();
	return loading;
};

export const configureLanguage = (adapter: LanguagePreferences): (() => void) => {
	preferences = adapter;
	try {
		choice = languageChoiceOf(adapter.read());
	} catch {
		choice = "system";
	}
	void apply();
	return () => {
		if (preferences === adapter)
			preferences = { read: () => null, write: () => {}, systemLanguages: () => ["en"] };
	};
};

export const setLanguageChoice = (value: LanguageChoice): void => {
	choice = languageChoiceOf(value);
	try {
		preferences.write(choice);
	} catch {
		/* Keep the choice for this session. */
	}
	void apply();
};

export const refreshLanguage = (): void => void apply();

/**
 * MaxHQ's `language` in the platform's `region`, such as "nl-US" for Dutch
 * on a phone set to the United States, for a native picker that names
 * months and days in MaxHQ's language and writes a date the region's way.
 * Just the language when there's no region.
 */
export const regionalLocale = (language: Language, region: string | null | undefined): string =>
	region && /^(?:[A-Za-z]{2}|\d{3})$/.test(region)
		? `${language}-${region.toUpperCase()}`
		: language;

// Where each language's times are on a 24-hour clock, as MaxHQ writes them.
const CLOCK_REGION: Record<Language, string> = { en: "GB", nl: "NL", de: "DE", fr: "FR", es: "ES" };

/** MaxHQ's `language` where a native time picker shows the 24-hour clock MaxHQ writes. */
export const clockLocale = (language: Language): string =>
	regionalLocale(language, CLOCK_REGION[language]);

export const useI18n = () => {
	const revision = useSyncExternalStore(subscribe, snapshot, snapshot);
	const translate = useMemo(() => {
		void revision;
		return (key: string, options?: TOptions) => t(key, options);
	}, [revision]);
	return {
		t: translate,
		language: (i18n.language ?? "en") as Language,
		choice,
		setLanguageChoice,
	};
};

const locale = () => i18n.language ?? "en";

// Making a formatter takes far longer than using one, and a status dot
// formats a few dates each time it renders, in every pane while an agent
// streams. So each language and set of options keeps its formatter. The
// set starts over once a minute, which keeps it small and picks up a new
// time zone on the device, which a date formatter fixes when it's made.
const FORMATTERS_FOR_MS = 60_000;
const formatters = new Map<string, unknown>();
let formattersSince = 0;

const formatter = <T>(kind: string, at: string, options: object | undefined, make: () => T): T => {
	const now = Date.now();
	if (now - formattersSince > FORMATTERS_FOR_MS) {
		formatters.clear();
		formattersSince = now;
	}
	const key = `${kind} ${at} ${options ? JSON.stringify(options) : ""}`;
	const held = formatters.get(key) as T | undefined;
	if (held !== undefined) return held;
	const made = make();
	formatters.set(key, made);
	return made;
};

export const formatNumber = (value: number, options?: Intl.NumberFormatOptions): string => {
	const at = locale();
	return formatter("number", at, options, () => new Intl.NumberFormat(at, options)).format(value);
};
/** A date formatter in the interface language, to reuse for many dates. */
export const dateFormatter = (options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
	const at = locale();
	return formatter("date", at, options, () => new Intl.DateTimeFormat(at, options));
};
export const formatDate = (
	value: Date | number | string,
	options?: Intl.DateTimeFormatOptions
): string => dateFormatter(options).format(typeof value === "string" ? new Date(value) : value);
export const formatRelativeTime = (
	value: number,
	unit: Intl.RelativeTimeFormatUnit,
	options?: Intl.RelativeTimeFormatOptions
): string => {
	const at = locale();
	return formatter(
		"relative",
		at,
		options,
		() => new Intl.RelativeTimeFormat(at, options)
	).format(value, unit);
};
/** A language's own name in the interface language, such as "Dutch" for `nl`. */
export const languageName = (code: string): string => {
	const at = locale();
	return (
		formatter(
			"language",
			at,
			undefined,
			() => new Intl.DisplayNames([at], { type: "language" })
		).of(code) ?? code
	);
};
export const formatList = (values: readonly string[], options?: Intl.ListFormatOptions): string => {
	const at = locale() === "en" ? "en-GB" : locale();
	return formatter("list", at, options, () => new Intl.ListFormat(at, options)).format(values);
};
