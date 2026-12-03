// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { LOCALES, PAGES, urlOf } from "./routes";
import type { Site } from "./site";

/** Every page in every language, each listing its other languages, as search engines ask. */
export const sitemapXml = (site: Site): string => {
	const entries = PAGES.flatMap((page) =>
		LOCALES.map((locale) => {
			const alternates = [
				...LOCALES.map(
					(other) =>
						`\t\t<xhtml:link rel="alternate" hreflang="${other}" href="${urlOf(site.url, page, other)}"/>`
				),
				`\t\t<xhtml:link rel="alternate" hreflang="x-default" href="${urlOf(site.url, page, "en")}"/>`,
			];
			return [
				`\t<url>`,
				`\t\t<loc>${urlOf(site.url, page, locale)}</loc>`,
				...alternates,
				`\t</url>`,
			].join("\n");
		})
	);
	return [
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">`,
		...entries,
		`</urlset>`,
		"",
	].join("\n");
};
