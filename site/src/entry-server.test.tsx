// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import downloadsHistory from "../fixtures/data/downloads/history.json";
import downloadsLatest from "../fixtures/data/downloads/latest.json";
import qualityHistory from "../fixtures/data/quality/history.json";
import qualityLatest from "../fixtures/data/quality/latest.json";
import release from "../fixtures/release.json";
import { fillTemplate, renderPage, sitemapXml } from "./entry-server";
import {
	parseDownloadsHistory,
	parseDownloadsLatest,
	parseQualityHistory,
	parseQualityRecord,
	type SiteData,
	type TypeScriptCoverage,
} from "./lib/data";
import { MISSING } from "./lib/i18n";
import { parseRelease } from "./lib/release";
import { LOCALES, PAGES, urlOf, type Locale, type Route } from "./lib/routes";
import type { Site } from "./lib/site";
import type { Inputs, PageData } from "./model";

const SITE: Site = { repo: "Example-User/MaxHQ", url: "https://example-user.github.io/MaxHQ/" };

const DATA: SiteData = {
	downloadsLatest: parseDownloadsLatest(downloadsLatest),
	downloadsHistory: parseDownloadsHistory(downloadsHistory),
	qualityLatest: parseQualityRecord(qualityLatest),
	qualityHistory: parseQualityHistory(qualityHistory),
};

const EMPTY: SiteData = {
	downloadsLatest: null,
	downloadsHistory: null,
	qualityLatest: null,
	qualityHistory: null,
};

const TYPESCRIPT_COVERAGE: TypeScriptCoverage = {
	lines: 85.4,
	statements: 84.9,
	functions: 80.2,
	branches: 75.1,
};

const INPUTS: Inputs = { release: parseRelease(release, SITE.repo), data: DATA, site: SITE };

const TEMPLATE = [
	'<!doctype html><html lang="en"><head><!--head--></head><body>',
	'<div id="root"><!--app--></div>',
	'<script id="page-data" type="application/json"><!--data--></script>',
	"</body></html>",
].join("");

const render = (route: Route, locale: Locale, inputs: Inputs = INPUTS) => {
	const page = renderPage(route, locale, inputs);
	const html = fillTemplate(TEMPLATE, page);
	const data = JSON.parse(page.data) as PageData;
	return { page, html, data };
};

describe("prerender", () => {
	const all = PAGES.flatMap((route) => LOCALES.map((locale) => [route, locale] as const));

	it.each(all)(
		"%s in %s has its language, address, alternates and every string",
		(route, locale) => {
			const { page, html, data } = render(route, locale);
			expect(html).toContain(`<html lang="${locale}">`);
			expect(html).toContain(
				`<link rel="canonical" href="${urlOf(SITE.url, route, locale)}">`
			);
			for (const other of LOCALES) {
				expect(html).toContain(
					`hreflang="${other}" href="${urlOf(SITE.url, route, other)}"`
				);
			}
			expect(html).toContain(`hreflang="x-default" href="${urlOf(SITE.url, route, "en")}"`);
			expect(html).toContain(`<meta property="og:image" content="${SITE.url}og.png">`);
			expect(html).not.toContain(MISSING);
			expect(page.html).not.toMatch(/\bNaN\b|\bundefined\b|\[object Object\]/);
			expect(page.data).not.toContain("<");
			expect(data).toMatchObject({ route, locale, version: "v1.2.3", site: SITE });
		}
	);

	it("keeps the 404 page out of search results", () => {
		const { html } = render("404", "en");
		expect(html).toContain('<meta name="robots" content="noindex">');
		expect(html).not.toContain('rel="canonical"');
		expect(html).not.toContain(MISSING);
	});

	it("links GitHub through the repository it was built for", () => {
		const { page } = render("home", "en");
		expect(page.html).toContain('href="https://github.com/Example-User/MaxHQ/releases"');
		expect(page.html).toContain(
			'href="https://github.com/Example-User/MaxHQ/releases/download/v1.2.3/MaxHQ_aarch64.dmg"'
		);
	});

	it("marks the systems a Mac-only release lacks as coming soon", () => {
		const macOnly = {
			...release,
			assets: release.assets.filter((a) =>
				["MaxHQ_aarch64.dmg", "MaxHQ_x64.dmg", "SHA256SUMS"].includes(a.name)
			),
		};
		const { page } = render("home", "en", {
			...INPUTS,
			release: parseRelease(macOnly, SITE.repo),
		});
		expect(page.html).toContain("MaxHQ_aarch64.dmg");
		expect(page.html).toContain("Coming soon");
		expect(page.html).not.toContain("releases/download/v1.2.3/MaxHQ_x64-setup.exe");
	});

	it("shows the empty states when there's no data yet", () => {
		const inputs = { ...INPUTS, data: EMPTY };
		expect(render("quality", "en", inputs).page.html).toContain("Not measured yet");
		expect(render("downloads", "en", inputs).page.html).toContain("No downloads counted yet");
		for (const route of PAGES) {
			expect(render(route, "de", inputs).html).not.toContain(MISSING);
		}
	});

	it("leaves out a coverage report link the site data doesn't hold", () => {
		const latest = DATA.qualityLatest!;
		const measured: Inputs = {
			...INPUTS,
			data: {
				...DATA,
				qualityLatest: {
					...latest,
					coverage: { ...latest.coverage, typescript: TYPESCRIPT_COVERAGE },
				},
			},
		};
		const report = "quality/reports/typescript/shared/index.html";
		expect(render("quality", "en", measured).page.html).toContain(`${report}"`);
		const { page } = render("quality", "en", { ...measured, hasReport: () => false });
		expect(page.html).not.toContain(report);
		expect(page.html).toContain("packages/shared");
	});

	it("links the font licenses from the footer", () => {
		expect(render("home", "fr").page.html).toContain('href="/MaxHQ/licenses/fonts.txt"');
	});

	it("lists every page in every language in the sitemap", () => {
		const xml = sitemapXml(SITE);
		expect(xml.match(/<loc>/g)).toHaveLength(PAGES.length * LOCALES.length);
		expect(xml).toContain("<loc>https://example-user.github.io/MaxHQ/de/quality/</loc>");
	});
});
