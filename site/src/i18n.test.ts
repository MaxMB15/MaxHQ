// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { translationErrors } from "../../scripts/check-translations.mjs";
import { DICTS } from "./entry-server";
import { LOCALES } from "./lib/routes";

/**
 * Every string the source passes to t(). Keys are the English text and must be
 * string literals, so this finds all of them.
 */
const keysInSource = (): Set<string> => {
	const dir = import.meta.dirname;
	const keys = new Set<string>();
	for (const file of readdirSync(dir, { recursive: true }) as string[]) {
		if (!/\.tsx?$/.test(file) || /\.test\./.test(file)) continue;
		const text = readFileSync(join(dir, file), "utf8");
		for (const match of text.matchAll(/(?<!\w)t\(\s*("(?:[^"\\]|\\.)*")/g)) {
			keys.add(JSON.parse(match[1]!) as string);
		}
	}
	return keys;
};

const bolds = (text: string) => (text.match(/<b>.*?<\/b>/g) ?? []).length;

describe("translations", () => {
	const en = DICTS.en;

	it("has an English string for every t() in the source, and none it doesn't use", () => {
		const used = keysInSource();
		expect([...used].filter((key) => !(key in en))).toEqual([]);
		expect(Object.keys(en).filter((key) => !used.has(key))).toEqual([]);
		expect(Object.entries(en).filter(([key, text]) => key !== text)).toEqual([]);
	});

	it.each(LOCALES.filter((l) => l !== "en"))(
		"%s has every string, with the same placeholders",
		(locale) => {
			const dict = DICTS[locale];
			expect(translationErrors(en, dict)).toEqual([]);
			expect(Object.keys(dict).filter((key) => !(key in en))).toEqual([]);
			expect(Object.keys(en).filter((key) => bolds(key) !== bolds(dict[key] ?? ""))).toEqual(
				[]
			);
		}
	);
});
