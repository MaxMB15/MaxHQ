// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import downloadsHistory from "../fixtures/data/downloads/history.json";
import downloadsLatest from "../fixtures/data/downloads/latest.json";
import qualityHistory from "../fixtures/data/quality/history.json";
import qualityLatest from "../fixtures/data/quality/latest.json";
import release from "../fixtures/release.json";
import { DICTS, fillTemplate, renderMoved, renderPage, sitemapXml } from "./entry-server";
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

	it("says which systems a Mac-only release lacks, and Android is coming", () => {
		const macOnly = {
			...release,
			assets: release.assets.filter((a) =>
				["MaxHQ_aarch64.dmg", "MaxHQ_x64.dmg", "SHA256SUMS"].includes(a.name)
			),
		};
		const { page } = render("download", "en", {
			...INPUTS,
			release: parseRelease(macOnly, SITE.repo),
		});
		expect(page.html).toContain("MaxHQ_aarch64.dmg");
		expect(page.html).toContain("Coming soon");
		expect(page.html).toContain("The latest release has no files for Windows.");
		expect(page.html).toContain("The latest release has no files for Linux.");
		expect(page.html).not.toContain("releases/download/v1.2.3/MaxHQ_x64-setup.exe");
		expect(page.html).not.toMatch(/arrive[s]? with the next release/);
		expect(page.html).toContain(
			'href="https://github.com/Example-User/MaxHQ#build-from-source"'
		);
	});

	it("offers every file of a full release on the download page", () => {
		const { page } = render("download", "en");
		for (const name of [
			"MaxHQ_aarch64.dmg",
			"MaxHQ_x64-setup.exe",
			"MaxHQ_aarch64.msi",
			"MaxHQ_x64.AppImage",
			"MaxHQ_aarch64.rpm",
			"MaxHQ.apk",
			"maxd_aarch64.pkg",
			"maxd-x86_64-unknown-linux-musl",
			"maxd-aarch64-pc-windows-msvc",
		]) {
			expect(page.html).toContain(`releases/download/v1.2.3/${name}"`);
		}
		expect(page.html).not.toContain("Coming soon");
		expect(page.html).toContain("macOS · Apple silicon");
		expect(page.html).toContain("open the .pkg");
	});

	it("says nothing of a .pkg when the release has none", () => {
		const without = {
			...release,
			assets: release.assets.filter((a) => !a.name.endsWith(".pkg")),
		};
		const { page } = render("download", "en", {
			...INPUTS,
			release: parseRelease(without, SITE.repo),
		});
		expect(page.html).toContain("maxd-x86_64-unknown-linux-musl");
		expect(page.html).not.toContain("open the .pkg");
	});

	it("keeps the home page's download short and sends the rest to the download page", () => {
		const { page } = render("home", "en");
		// Before the script knows the system, the band offers the Apple silicon DMG.
		expect(page.html).toContain(
			'href="https://github.com/Example-User/MaxHQ/releases/download/v1.2.3/MaxHQ_aarch64.dmg"'
		);
		expect(page.html).toContain('href="/MaxHQ/download/"');
		expect(page.html).toContain('href="/MaxHQ/features/"');
		expect(page.html).toContain('href="/MaxHQ/quality/coverage/"');
		expect(page.html).not.toContain('href="#download"');
		expect(page.html).not.toContain('role="tablist"');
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

	it.each(LOCALES)("gives every page in %s the same header and footer links", (locale) => {
		const prefix = locale === "en" ? "/MaxHQ/" : `/MaxHQ/${locale}/`;
		const repo = "https://github.com/Example-User/MaxHQ";
		for (const route of [...PAGES, "404"] as const) {
			const html = render(route, locale).page.html;
			for (const href of [
				prefix,
				`${prefix}features/`,
				`${prefix}how-it-works/`,
				`${prefix}security/`,
				`${prefix}privacy/`,
				`${prefix}download/`,
				`${prefix}quality/`,
				`${prefix}quality/coverage/`,
				`${prefix}quality/downloads/`,
				repo,
				`${repo}/releases`,
				`${repo}/tree/main/guide`,
				`${repo}/blob/main/guide/getting-started.md`,
				`${repo}/blob/main/CONTRIBUTING.md`,
				`${repo}/blob/main/LICENSE`,
				`${repo}/security/policy`,
			]) {
				expect(html, `${route} in ${locale} links ${href}`).toContain(`href="${href}"`);
			}
			expect(html).toContain(`<summary aria-label="${DICTS[locale]["Menu"]}">`);
		}
	});

	it("marks the current page in the header, and Quality on each Quality page", () => {
		const current = (route: Route) =>
			[...render(route, "en").page.html.matchAll(/<nav aria-label="Main"[^]*?<\/nav>/g)]
				.join("")
				.match(/<a [^>]*aria-current="[^"]+"[^>]*>[^<]*/g)
				?.map((a) => a.replace(/.*>/, ""));
		expect(current("features")).toEqual(["Features"]);
		expect(current("how")).toEqual(["How it works"]);
		expect(current("security")).toEqual(["Security"]);
		expect(current("quality")).toEqual(["Quality"]);
		expect(current("coverage")).toEqual(["Quality"]);
		expect(current("downloads")).toEqual(["Quality"]);
		expect(current("home")).toBeUndefined();
		expect(render("coverage", "en").page.html).toMatch(
			/href="\/MaxHQ\/quality\/coverage\/" aria-current="page">Test coverage/
		);
	});

	it("names each page in its title", () => {
		const titles: [Route, string][] = [
			["features", "Features · MaxHQ"],
			["how", "How it works · MaxHQ"],
			["security", "Security · MaxHQ"],
			["privacy", "Privacy · MaxHQ"],
			["download", "Download · MaxHQ"],
			["quality", "Code quality · MaxHQ"],
			["coverage", "Test coverage · MaxHQ"],
			["downloads", "Download stats · MaxHQ"],
		];
		for (const [route, title] of titles) {
			expect(render(route, "en").page.head).toContain(`<title>${title}</title>`);
		}
		expect(render("features", "de").page.head).toContain("<title>Funktionen · MaxHQ</title>");
		expect(render("security", "de").page.head).toContain("<title>Sicherheit · MaxHQ</title>");
	});

	it("gives each part of the security page an anchor, and ways to report a problem", () => {
		const { page } = render("security", "en");
		for (const id of [
			"no-middleman",
			"ssh",
			"local-socket",
			"phones",
			"agents",
			"secrets",
			"updates",
			"open-source",
			"limits",
			"report",
		]) {
			expect(page.html).toContain(`id="${id}"`);
			expect(page.html).toContain(`href="#${id}"`);
		}
		const repo = "https://github.com/Example-User/MaxHQ";
		for (const href of [
			`${repo}/security/advisories/new`,
			`${repo}/security/policy`,
			`${repo}/blob/main/guide/permissions.md`,
			`${repo}/blob/main/guide/updates.md`,
			`${repo}#build-from-source`,
			"/MaxHQ/quality/",
			"/MaxHQ/quality/coverage/",
		]) {
			expect(page.html, href).toContain(`href="${href}"`);
		}
		expect(page.html).toContain("restrict");
		expect(page.html).toContain("/.local/bin/maxd proxy");
	});

	it("sends the home page and how it works to the security page from their own text", () => {
		// Every page links it from the header, the menu and the footer.
		const links = (route: Route) =>
			render(route, "nl").page.html.match(/href="\/MaxHQ\/nl\/security\/"/g)?.length ?? 0;
		expect(links("features")).toBe(3);
		expect(links("home")).toBe(4);
		expect(links("how")).toBe(4);
	});

	it("gives each feature area an anchor and a guide page", () => {
		const { page } = render("features", "en");
		for (const id of ["agents", "devices", "phone", "dispatcher", "usage"]) {
			expect(page.html).toContain(`id="${id}"`);
			expect(page.html).toContain(`href="#${id}"`);
		}
		expect(page.html).toContain(
			'href="https://github.com/Example-User/MaxHQ/blob/main/guide/phones.md"'
		);
	});

	it("forwards the old download stats path in every language", () => {
		const moved = renderMoved("downloads/", "downloads", "de", INPUTS);
		expect(moved.file).toBe("de/downloads/index.html");
		expect(moved.html).toContain('content="0; url=/MaxHQ/de/quality/downloads/"');
		expect(moved.html).toContain(
			'<link rel="canonical" href="https://example-user.github.io/MaxHQ/de/quality/downloads/">'
		);
	});

	it("lists every page in every language in the sitemap", () => {
		const xml = sitemapXml(SITE);
		expect(xml.match(/<loc>/g)).toHaveLength(PAGES.length * LOCALES.length);
		expect(xml).toContain("<loc>https://example-user.github.io/MaxHQ/de/quality/</loc>");
	});
});
