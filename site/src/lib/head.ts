// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { Translate } from "./i18n";
import { BASE, LOCALES, urlOf, type Locale, type Route } from "./routes";
import type { Site } from "./site";

const OG_LOCALES: Record<Locale, string> = {
	en: "en_US",
	nl: "nl_NL",
	de: "de_DE",
	fr: "fr_FR",
	es: "es_ES",
};

export const escapeHtml = (text: string): string =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The page a moved page's old path serves: it sends the reader to the new
 * path at once, tells search engines where the page lives now, and keeps a
 * link for a browser that doesn't follow the refresh.
 */
export const movedHtml = (path: string, url: string, title: string, locale: Locale): string =>
	[
		"<!doctype html>",
		`<html lang="${locale}">`,
		'<meta charset="utf-8">',
		`<title>${escapeHtml(title)}</title>`,
		'<meta name="robots" content="noindex">',
		`<link rel="canonical" href="${escapeHtml(url)}">`,
		`<meta http-equiv="refresh" content="0; url=${escapeHtml(path)}">`,
		`<p><a href="${escapeHtml(path)}">${escapeHtml(title)}</a></p>`,
		"</html>",
		"",
	].join("\n");

/** The page's title and description, in its language. */
export const titleOf = (route: Route, t: Translate): { title: string; description: string } => {
	switch (route) {
		case "home":
			return {
				title: `MaxHQ · ${t("Any agent. Any machine.")} ${t("One window.")}`,
				description: t(
					"Claude Code, Codex, Cursor and any ACP agent, on your computer, your Linux servers, their containers and WSL. Watch them on macOS, Windows or Linux, and answer from your phone when you're away."
				),
			};
		case "features":
			return {
				title: `${t("Features")} · MaxHQ`,
				description: t(
					"Everything MaxHQ does: agents on every device, containers, phones, the dispatcher, pull requests, limits and more."
				),
			};
		case "how":
			return {
				title: `${t("How it works")} · MaxHQ`,
				description: t(
					"One small daemon on every device, reached over your own SSH. No MaxHQ server, no account, no relay."
				),
			};
		case "security":
			return {
				title: `${t("Security")} · MaxHQ`,
				description: t(
					"How MaxHQ reaches your devices, what each key may do, what agents ask you first, and the limits. No MaxHQ server, account or relay."
				),
			};
		case "privacy":
			return {
				title: `${t("Privacy")} · MaxHQ`,
				description: t(
					"MaxHQ never collects data about you. What it can tell us, only after you say yes, what happens to it, and who else the app talks to."
				),
			};
		case "download":
			return {
				title: `${t("Download")} · MaxHQ`,
				description: t(
					"MaxHQ for macOS, Windows and Linux, with maxd for your servers. Signed updates, checksums for every file."
				),
			};
		case "coverage":
			return {
				title: `${t("Test coverage")} · MaxHQ`,
				description: t(
					"Line, function and branch coverage for every package, folder and file, measured on each merge to main."
				),
			};
		case "quality":
			return {
				title: `${t("Code quality")} · MaxHQ`,
				description: t(
					"Coverage, tests, lint and dependency checks for each merge, with the trend since the first public release. Full coverage reports open from each package."
				),
			};
		case "downloads":
			return {
				title: `${t("Download stats")} · MaxHQ`,
				description: t(
					"GitHub counts every release file. A daily job reads the counts, sorts them into installs, updates and daemon downloads, and keeps one snapshot a day."
				),
			};
		case "404":
			return { title: `${t("Page not found")} · MaxHQ`, description: "" };
	}
};

/**
 * Everything the page's <head> holds besides the styles and scripts Vite
 * adds: title, description, links to each language's copy, and the cards
 * chat apps and social sites show for a shared link.
 */
export const headHtml = (
	route: Route,
	locale: Locale,
	t: Translate,
	site: Site,
	preloads: string[] = []
): string => {
	const { title, description } = titleOf(route, t);
	const lines = [`<title>${escapeHtml(title)}</title>`];
	const meta = (attr: "name" | "property", key: string, value: string) =>
		lines.push(`<meta ${attr}="${key}" content="${escapeHtml(value)}">`);
	if (route === "404") {
		meta("name", "robots", "noindex");
	} else {
		const url = urlOf(site.url, route, locale);
		meta("name", "description", description);
		lines.push(`<link rel="canonical" href="${url}">`);
		for (const other of LOCALES) {
			lines.push(
				`<link rel="alternate" hreflang="${other}" href="${urlOf(site.url, route, other)}">`
			);
		}
		lines.push(
			`<link rel="alternate" hreflang="x-default" href="${urlOf(site.url, route, "en")}">`
		);
		meta("property", "og:type", "website");
		meta("property", "og:site_name", "MaxHQ");
		meta("property", "og:title", title);
		meta("property", "og:description", description);
		meta("property", "og:url", url);
		meta("property", "og:locale", OG_LOCALES[locale]);
		for (const other of LOCALES) {
			if (other !== locale) meta("property", "og:locale:alternate", OG_LOCALES[other]);
		}
		meta("property", "og:image", `${site.url}og.png`);
		meta("property", "og:image:width", "1200");
		meta("property", "og:image:height", "630");
		meta("property", "og:image:alt", t("Any agent. Any machine. One window."));
		meta("name", "twitter:card", "summary_large_image");
		meta("name", "twitter:title", title);
		meta("name", "twitter:description", description);
		meta("name", "twitter:image", `${site.url}og.png`);
	}
	lines.push(`<link rel="icon" href="${BASE}favicon.svg" type="image/svg+xml">`);
	lines.push(`<link rel="apple-touch-icon" href="${BASE}apple-touch-icon.png">`);
	for (const href of preloads) {
		lines.push(`<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`);
	}
	return lines.join("\n\t\t");
};
