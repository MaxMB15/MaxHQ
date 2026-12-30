// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import {
	currentOf,
	fileOf,
	LOCALES,
	MOVED,
	movedFileOf,
	pageOfPath,
	PAGES,
	pathOf,
	sectionOf,
	urlOf,
} from "./routes";

describe("routes", () => {
	it("puts English at the root and every other language under its code", () => {
		expect(pathOf("home", "en")).toBe("/MaxHQ/");
		expect(pathOf("features", "en")).toBe("/MaxHQ/features/");
		expect(pathOf("how", "nl")).toBe("/MaxHQ/nl/how-it-works/");
		expect(pathOf("security", "en")).toBe("/MaxHQ/security/");
		// The apps and both stores link to it.
		expect(pathOf("privacy", "en")).toBe("/MaxHQ/privacy/");
		expect(pathOf("security", "fr")).toBe("/MaxHQ/fr/security/");
		expect(pathOf("download", "de")).toBe("/MaxHQ/de/download/");
		expect(pathOf("coverage", "fr")).toBe("/MaxHQ/fr/quality/coverage/");
		expect(pathOf("downloads", "es")).toBe("/MaxHQ/es/quality/downloads/");
		expect(urlOf("https://example.org/MaxHQ/", "how", "en")).toBe(
			"https://example.org/MaxHQ/how-it-works/"
		);
		expect(fileOf("download", "de")).toBe("de/download/index.html");
		expect(fileOf("security", "es")).toBe("es/security/index.html");
		expect(fileOf("404", "en")).toBe("404.html");
	});

	it("reads back every page in every language from its path", () => {
		for (const page of PAGES) {
			for (const locale of LOCALES) {
				expect(pageOfPath(pathOf(page, locale))).toEqual({ page, locale });
			}
		}
		expect(pageOfPath("/MaxHQ/en/")).toBeNull();
		expect(pageOfPath("/MaxHQ/downloads/")).toBeNull();
		expect(pageOfPath("/elsewhere/")).toBeNull();
	});

	it("forwards download stats from its old path, which no page uses now", () => {
		expect(MOVED).toEqual([{ segment: "downloads/", page: "downloads" }]);
		expect(movedFileOf("downloads/", "en")).toBe("downloads/index.html");
		expect(movedFileOf("downloads/", "nl")).toBe("nl/downloads/index.html");
		const files = PAGES.flatMap((page) => LOCALES.map((locale) => fileOf(page, locale)));
		for (const locale of LOCALES) {
			expect(files).not.toContain(movedFileOf("downloads/", locale));
		}
	});

	it("marks Quality as the section of each Quality page", () => {
		expect(sectionOf("coverage")).toBe("quality");
		expect(sectionOf("downloads")).toBe("quality");
		expect(sectionOf("features")).toBe("features");
		expect(sectionOf("security")).toBe("security");
		expect(sectionOf("404")).toBeNull();
		expect(currentOf("quality", "quality")).toBe("page");
		expect(currentOf("coverage", "quality")).toBe("true");
		expect(currentOf("coverage", "coverage")).toBe("page");
		expect(currentOf("features", "quality")).toBeUndefined();
		expect(currentOf("404", "home")).toBeUndefined();
	});
});
