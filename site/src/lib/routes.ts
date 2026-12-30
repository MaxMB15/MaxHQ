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

export const PAGES = [
	"home",
	"features",
	"how",
	"security",
	"privacy",
	"download",
	"quality",
	"coverage",
	"downloads",
] as const;
export type Page = (typeof PAGES)[number];

/** The pages under Quality, which share its tab bar. */
export const QUALITY_PAGES = [
	"quality",
	"coverage",
	"downloads",
] as const satisfies readonly Page[];
export type QualityPage = (typeof QUALITY_PAGES)[number];
/** A page, or the one GitHub Pages serves for a path it doesn't have. */
export type Route = Page | "404";

/**
 * The page whose link the header marks for a route: Quality for each of its
 * pages, and nothing for the 404 page.
 */
export const sectionOf = (route: Route): Page | null =>
	route === "404" ? null : (QUALITY_PAGES as readonly Page[]).includes(route) ? "quality" : route;

/**
 * How a link to a page marks where the reader is: "page" on the page it
 * opens, "true" on the Quality link from the other Quality pages.
 */
export const currentOf = (route: Route, page: Page): "page" | "true" | undefined =>
	route === page ? "page" : sectionOf(route) === page ? "true" : undefined;

/** Pages serves the repository's site under its name. */
export const BASE = "/MaxHQ/";

const SEGMENTS: Record<Page, string> = {
	home: "",
	features: "features/",
	how: "how-it-works/",
	security: "security/",
	privacy: "privacy/",
	download: "download/",
	quality: "quality/",
	coverage: "quality/coverage/",
	downloads: "quality/downloads/",
};

const localePrefix = (locale: Locale): string => (locale === "en" ? "" : `${locale}/`);

/**
 * Paths a page had before it moved, each with the page it moved to. The build
 * writes a small page at each old path, in every language, that sends the
 * reader on, since GitHub Pages can't redirect.
 */
export const MOVED: { segment: string; page: Page }[] = [
	{ segment: "downloads/", page: "downloads" },
];

/** The file the build writes a moved page's forwarding page to, relative to dist. */
export const movedFileOf = (segment: string, locale: Locale): string =>
	`${localePrefix(locale)}${segment}index.html`;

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
