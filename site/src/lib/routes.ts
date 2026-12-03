// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

export const LOCALES = ["en", "nl", "de", "fr", "es"] as const;
export type Locale = (typeof LOCALES)[number];

/** Each language's own name, so a reader finds theirs whatever page they're on. */
export const LANGUAGE_NAMES: Record<Locale, string> = {
	en: "English",
	nl: "Nederlands",
	de: "Deutsch",
	fr: "Français",
	es: "Español",
};

export const PAGES = ["home", "quality", "downloads"] as const;
export type Page = (typeof PAGES)[number];
/** A page, or the one GitHub Pages serves for a path it doesn't have. */
export type Route = Page | "404";

/** Pages serves the repository's site under its name. */
export const BASE = "/MaxHQ/";

const SEGMENTS: Record<Page, string> = { home: "", quality: "quality/", downloads: "downloads/" };

const localePrefix = (locale: Locale): string => (locale === "en" ? "" : `${locale}/`);

/** The page's path on the site, English at the root and the others under their code. */
export const pathOf = (page: Page, locale: Locale): string =>
	`${BASE}${localePrefix(locale)}${SEGMENTS[page]}`;

/**
 * The page's full address under the site's, for links that leave the site:
 * canonical, hreflang, the sitemap.
 */
export const urlOf = (siteUrl: string, page: Page, locale: Locale): string =>
	`${siteUrl}${localePrefix(locale)}${SEGMENTS[page]}`;

/** The file the build writes the page to, relative to dist. */
export const fileOf = (route: Route, locale: Locale): string =>
	route === "404" ? "404.html" : `${localePrefix(locale)}${SEGMENTS[route]}index.html`;

/** A file the build copies next to the pages, by its path on the site. */
export const assetPath = (path: string): string => `${BASE}${path}`;

/** Which page a path asks for, for the dev server. Null for anything else. */
export const pageOfPath = (pathname: string): { page: Page; locale: Locale } | null => {
	if (!pathname.startsWith(BASE)) return null;
	const parts = pathname
		.slice(BASE.length)
		.replace(/index\.html$/, "")
		.split("/")
		.filter(Boolean);
	let locale: Locale = "en";
	const first = parts[0];
	// English lives at the root only, so /en/ isn't a page.
	if (first && first !== "en" && (LOCALES as readonly string[]).includes(first)) {
		locale = first as Locale;
		parts.shift();
	}
	const segment = parts.length ? `${parts.join("/")}/` : "";
	const page = PAGES.find((p) => SEGMENTS[p] === segment);
	return page ? { page, locale } : null;
};
