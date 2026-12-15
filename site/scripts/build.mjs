// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Builds the whole site into site/dist:
//   1. the browser bundle, whose index.html is the template for every page,
//   2. a server bundle of the same React tree,
//   3. every page in every language, rendered into the template,
//   4. the data files the stats pages link to, the fonts' licenses and the
//      sitemap.
// The release comes from GitHub's API unless SITE_RELEASE_FIXTURE asks for a
// fixture, and the data from SITE_DATA_DIR, or site/fixtures/data when it's
// unset. The repository is GITHUB_REPOSITORY's, or the origin remote's, and
// the address its Pages site unless SITE_URL names another. A release that
// can't be loaded fails the build, so Pages keeps the site it has rather than
// publish one without downloads.

import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

const root = resolve(import.meta.dirname, "..");
const dist = join(root, "dist");
const ssrDir = join(dist, ".ssr");

// The faces the first screen uses. Preloading them saves a round trip after
// the stylesheet arrives.
const PRELOAD = [
	/^archivo-latin-wdth-normal-.*\.woff2$/,
	/^geist-mono-latin-wght-normal-.*\.woff2$/,
];

const DATA_FILES = [
	"downloads/latest.json",
	"downloads/history.json",
	"quality/latest.json",
	"quality/history.json",
	"quality/files.json",
];

// The fonts are under the SIL Open Font License, which travels with every
// copy. The font files keep their copyright line but not the license text, so
// licenses/fonts.txt carries both, and the footer links it.
const FONTS = ["archivo", "geist-mono"];

const exists = (path) =>
	readFile(path).then(
		() => true,
		() => false
	);

const main = async () => {
	await build({ root, logLevel: "warn" });
	await build({
		root,
		logLevel: "warn",
		build: {
			ssr: "src/entry-server.tsx",
			outDir: ssrDir,
			emptyOutDir: true,
			copyPublicDir: false,
		},
	});

	const entry = await import(pathToFileURL(join(ssrDir, "entry-server.js")).href);
	const inputs = await entry.loadInputs(root, process.env, (message) =>
		console.warn(`site: ${message}`)
	);

	const template = await readFile(join(dist, "index.html"), "utf8");
	const fonts = await readdir(join(dist, "assets"));
	const preloads = PRELOAD.flatMap((pattern) => fonts.filter((name) => pattern.test(name))).map(
		(name) => `${entry.BASE}assets/${name}`
	);

	const pages = [
		...entry.PAGES.flatMap((page) => entry.LOCALES.map((locale) => [page, locale])),
		["404", "en"],
	];
	for (const [route, locale] of pages) {
		const page = entry.renderPage(route, locale, inputs, preloads);
		const file = join(dist, page.file);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, entry.fillTemplate(template, page));
	}

	// A page that moved keeps a forwarding page at its old path.
	for (const { segment, page: moved } of entry.MOVED) {
		for (const locale of entry.LOCALES) {
			const page = entry.renderMoved(segment, moved, locale, inputs);
			const file = join(dist, page.file);
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, page.html);
		}
	}

	// The raw JSON the stats pages link to. A file the data folder lacks is
	// left out, and its page shows an empty state.
	for (const name of DATA_FILES) {
		const from = join(inputs.dataDir, name);
		if (!(await exists(from))) continue;
		const to = join(dist, "data", name);
		await mkdir(dirname(to), { recursive: true });
		await copyFile(from, to);
	}

	const licenses = await Promise.all(
		FONTS.map((font) =>
			readFile(join(root, "node_modules", "@fontsource-variable", font, "LICENSE"), "utf8")
		)
	);
	await mkdir(join(dist, "licenses"), { recursive: true });
	await writeFile(
		join(dist, "licenses", "fonts.txt"),
		licenses.map((text) => text.trimEnd()).join(`\n\n${"-".repeat(72)}\n\n`) + "\n"
	);

	await writeFile(join(dist, "sitemap.xml"), entry.sitemapXml(inputs.site));
	await rm(ssrDir, { recursive: true, force: true });
	console.log(`site: ${pages.length} pages for ${inputs.release.tag} at ${inputs.site.url}`);
};

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exit(1);
});
