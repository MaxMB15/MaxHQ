// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { FoundSpeechModel, SpeechOffer } from "../bindings";
import { speechChoicesFor } from "./choices";

const offer = (id: string, languages: string[]): SpeechOffer => ({
	id,
	name: id,
	maker: "Maker",
	license: "License",
	license_url: "https://example.com/license",
	languages,
	bytes: 700_000_000,
});

const found = (path: string, model: string | null, languages: string[]): FoundSpeechModel => ({
	name: model ?? path,
	model,
	quant: null,
	languages,
	path,
	bytes: 700_000_000,
	place: "Hugging Face cache",
});

const ENGLISH = offer("english", ["en"]);
const MANY = offer("many", ["en", "nl", "de", "fr", "es"]);

const ids = (choices: ReturnType<typeof speechChoicesFor>) => choices.map(({ id }) => id);

describe("the speech models the dialog offers", () => {
	it("puts the one you have first, and doesn't offer to download it again", () => {
		const here = found("/cache/english.gguf", "english", ["en"]);
		const choices = speechChoicesFor({ found: [here], offers: [ENGLISH, MANY] }, "en");
		expect(ids(choices)).toEqual(["/cache/english.gguf", "many", "file"]);
	});

	it("puts a model that knows your language before one you have that doesn't", () => {
		const here = found("/cache/english.gguf", "english", ["en"]);
		const choices = speechChoicesFor({ found: [here], offers: [ENGLISH, MANY] }, "nl");
		expect(ids(choices)).toEqual(["many", "/cache/english.gguf", "file"]);
	});

	it("takes a model that doesn't say its languages at its word", () => {
		const other = found("/models/other.gguf", null, []);
		const choices = speechChoicesFor({ found: [other], offers: [ENGLISH, MANY] }, "de");
		expect(ids(choices)).toEqual(["/models/other.gguf", "many", "english", "file"]);
	});

	it("always takes a file of your own", () => {
		expect(ids(speechChoicesFor({ found: [], offers: [] }, "en"))).toEqual(["file"]);
	});
});
