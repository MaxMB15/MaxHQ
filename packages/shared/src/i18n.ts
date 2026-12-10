// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { createInstance, type TOptions } from "i18next";
import { useMemo, useSyncExternalStore } from "react";
import { initReactI18next } from "react-i18next";
import enShared from "./i18n/locales/en/shared.json";
import enDesktop from "./i18n/locales/en/desktop.json";
import enSettings from "./i18n/locales/en/settings.json";
import enMobile from "./i18n/locales/en/mobile.json";
import nlShared from "./i18n/locales/nl/shared.json";
import nlDesktop from "./i18n/locales/nl/desktop.json";
import nlSettings from "./i18n/locales/nl/settings.json";
import nlMobile from "./i18n/locales/nl/mobile.json";
import deShared from "./i18n/locales/de/shared.json";
import deDesktop from "./i18n/locales/de/desktop.json";
import deSettings from "./i18n/locales/de/settings.json";
import deMobile from "./i18n/locales/de/mobile.json";
import frShared from "./i18n/locales/fr/shared.json";
import frDesktop from "./i18n/locales/fr/desktop.json";
import frSettings from "./i18n/locales/fr/settings.json";
import frMobile from "./i18n/locales/fr/mobile.json";
import esShared from "./i18n/locales/es/shared.json";
import esDesktop from "./i18n/locales/es/desktop.json";
import esSettings from "./i18n/locales/es/settings.json";
import esMobile from "./i18n/locales/es/mobile.json";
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
	resources: {
		en: { translation: { ...enShared, ...enDesktop, ...enSettings, ...enMobile } },
		nl: { translation: { ...nlShared, ...nlDesktop, ...nlSettings, ...nlMobile } },
		de: { translation: { ...deShared, ...deDesktop, ...deSettings, ...deMobile } },
		fr: { translation: { ...frShared, ...frDesktop, ...frSettings, ...frMobile } },
		es: { translation: { ...esShared, ...esDesktop, ...esSettings, ...esMobile } },
	},
});

let osWording: OsWording | undefined;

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
};

export const t = (key: string, options?: TOptions): string => {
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
const notify = () => {
	for (const listener of listeners) listener();
};
i18n.on("languageChanged", notify);
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};
const snapshot = () => `${choice}:${i18n.resolvedLanguage ?? i18n.language}`;

const apply = () => {
	let system: readonly string[] = [];
	try {
		system = preferences.systemLanguages();
	} catch {
		/* Use English when the platform has no locale. */
	}
	void i18n.changeLanguage(languageFor(choice, system));
	notify();
};

export const configureLanguage = (adapter: LanguagePreferences): (() => void) => {
	preferences = adapter;
	try {
		choice = languageChoiceOf(adapter.read());
	} catch {
		choice = "system";
	}
	apply();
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
	apply();
};

export const refreshLanguage = (): void => apply();

/**
 * MaxHQ's `language` in the platform's `region`, such as "nl-US" for Dutch
 * on a phone set to the United States, for a native picker that names
 * months and days in MaxHQ's language and keeps the region's ways, such as
 * a 12 or 24 hour clock. Just the language when there's no region.
 */
export const regionalLocale = (language: Language, region: string | null | undefined): string =>
	region && /^(?:[A-Za-z]{2}|\d{3})$/.test(region)
		? `${language}-${region.toUpperCase()}`
		: language;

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
export const formatList = (values: readonly string[], options?: Intl.ListFormatOptions): string => {
	const at = locale() === "en" ? "en-GB" : locale();
	return formatter("list", at, options, () => new Intl.ListFormat(at, options)).format(values);
};
