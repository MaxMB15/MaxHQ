// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { renderToString } from "react-dom/server";
import { App } from "./App";
import de from "./i18n/de.json";
import en from "./i18n/en.json";
import es from "./i18n/es.json";
import fr from "./i18n/fr.json";
import nl from "./i18n/nl.json";
import { loadSiteData } from "./lib/data";
import { headHtml, movedHtml, titleOf } from "./lib/head";
import { translator, type Dict } from "./lib/i18n";
import { loadRelease } from "./lib/release";
import {
	fileOf,
	movedFileOf,
	pathOf,
	urlOf,
	type Locale,
	type Page,
	type Route,
} from "./lib/routes";
import { siteOf } from "./lib/site";
import { buildPage, type Inputs, type PageData } from "./model";

export { sitemapXml } from "./lib/sitemap";
export { BASE, LOCALES, MOVED, PAGES } from "./lib/routes";

export const DICTS: Record<Locale, Dict> = { en, nl, de, fr, es };

/**
 * The page's data as the text of a JSON script tag. Escaping `<` keeps a
 * string in the data from closing the tag early.
 */
export const serializePage = (page: PageData): string =>
	JSON.stringify(page).replace(/</g, "\\u003c");

export type RenderedPage = {
	/** Where the page goes, relative to dist. */
	file: string;
	locale: Locale;
	head: string;
	html: string;
	data: string;
};

export const renderPage = (
	route: Route,
	locale: Locale,
	inputs: Inputs,
	preloads: string[] = []
): RenderedPage => {
	const dict = DICTS[locale];
	const t = translator(dict);
	const page = buildPage(route, locale, inputs, t);
	return {
		file: fileOf(route, locale),
		locale,
		head: headHtml(route, locale, t, inputs.site, preloads),
		html: renderToString(<App page={page} dict={dict} />),
		data: serializePage(page),
	};
};

/** The forwarding page at a moved page's old path, in one language. */
export const renderMoved = (
	segment: string,
	page: Page,
	locale: Locale,
	inputs: Inputs
): { file: string; html: string } => ({
	file: movedFileOf(segment, locale),
	html: movedHtml(
		pathOf(page, locale),
		urlOf(inputs.site.url, page, locale),
		titleOf(page, translator(DICTS[locale])).title,
		locale
	),
});

/**
 * Puts a rendered page into index.html. The replacements are functions so a
 * `$` in the page's text is never read as a replacement pattern.
 */
export const fillTemplate = (template: string, page: RenderedPage): string =>
	template
		.replace('<html lang="en">', () => `<html lang="${page.locale}">`)
		.replace("<!--head-->", () => page.head)
		.replace("<!--app-->", () => page.html)
		.replace("<!--data-->", () => page.data);

export type LoadedInputs = Inputs & { dataDir: string };

/** The checkout's origin remote, or null when git or the remote is missing. */
const originRemote = (cwd: string): string | null => {
	try {
		return execFileSync("git", ["remote", "get-url", "origin"], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
	} catch {
		return null;
	}
};

/**
 * Where the site lives, the release and the site data, from the environment,
 * GitHub and SITE_DATA_DIR, or from the fixtures under `root` (the site
 * folder) when the environment asks for them or names no data directory.
 */
export const loadInputs = async (
	root: string,
	env: Record<string, string | undefined>,
	warn: (message: string) => void = (message) => console.warn(message)
): Promise<LoadedInputs> => {
	const site = siteOf(env, () => originRemote(root));
	const dataDir = env.SITE_DATA_DIR ? resolve(env.SITE_DATA_DIR) : resolve(root, "fixtures/data");
	const [release, data] = await Promise.all([
		loadRelease({
			env,
			repo: site.repo,
			fetch: (url, init) => fetch(url, init),
			readFixture: (path) =>
				readFile(
					path === null ? resolve(root, "fixtures/release.json") : resolve(path),
					"utf8"
				),
			wait: (ms) => new Promise((done) => setTimeout(done, ms)),
		}),
		loadSiteData((path) => readFile(resolve(dataDir, path), "utf8"), warn),
	]);
	// site.yml copies the reports from the site data into the site, so a report
	// that isn't there would be a broken link: leave the link out instead.
	const missing = new Set<string>();
	const hasReport = (path: string) => {
		if (existsSync(resolve(dataDir, path))) return true;
		if (!missing.has(path)) {
			missing.add(path);
			warn(`${path} is missing, so the quality page leaves out its link.`);
		}
		return false;
	};
	return { release, data, site, hasReport, dataDir };
};
