// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Language } from "../i18n";

import { suggestLevel } from "./phrases";

const level = (before: string, language: Language = "en") => suggestLevel(before, language).level;

describe("suggestLevel in English", () => {
	it("suggests Control after a phrase that messages or steers", () => {
		expect(suggestLevel("Take over ", "en")).toEqual({
			level: "control",
			hit: "take over",
			negated: false,
		});
		expect(suggestLevel("please take control of ", "en").hit).toBe("take control of");
		expect(level("Stop ")).toBe("control");
		expect(level("Then interrupt ")).toBe("control");
	});

	it("reads asking as messaging", () => {
		expect(level("Ask ")).toBe("control");
	});

	it("stays at Read without a phrase", () => {
		expect(suggestLevel("Summarise what ", "en")).toEqual({
			level: "read",
			hit: null,
			negated: false,
		});
		expect(level("Look at the output of ")).toBe("read");
		expect(level("")).toBe("read");
	});

	it("skips filler words before the pill", () => {
		expect(level("Stop this ")).toBe("control");
		expect(level("tell the agent ")).toBe("control");
		expect(level("ping that agent now ")).toBe("control");
	});

	it("keeps Read after a negation", () => {
		expect(suggestLevel("Don't take over ", "en")).toEqual({
			level: "read",
			hit: "take over",
			negated: true,
		});
		expect(level("do not stop ")).toBe("read");
		expect(level("never interrupt ")).toBe("read");
		expect(level("Don’t ping ")).toBe("read");
	});

	it("reads only the last clause", () => {
		expect(level("Stop. Then summarise ")).toBe("read");
		expect(level("Don't touch it; ask ")).toBe("control");
	});
});

describe("suggestLevel in Dutch", () => {
	it("suggests Control after a Dutch phrase", () => {
		expect(suggestLevel("Neem de controle over ", "nl").hit).toBe("neem de controle over");
		expect(suggestLevel("neem over ", "nl").hit).toBe("neem over");
		expect(level("Stuur een bericht naar ", "nl")).toBe("control");
		expect(level("Vraag ", "nl")).toBe("control");
	});

	it("skips Dutch filler words", () => {
		expect(level("Onderbreek de agent nu ", "nl")).toBe("control");
		expect(level("stop even ", "nl")).toBe("control");
	});

	it("keeps Read after niet, nooit or geen", () => {
		expect(suggestLevel("Neem niet de controle over ", "nl")).toMatchObject({
			level: "read",
			negated: true,
		});
		expect(level("nooit onderbreken ", "nl")).toBe("read");
		expect(level("Lees alleen, geen controle over ", "nl")).toBe("read");
	});

	it("stays at Read without a phrase", () => {
		expect(level("Vat samen wat ", "nl")).toBe("read");
	});
});

describe("suggestLevel in German", () => {
	it("suggests Control after a German phrase, with or without its umlaut", () => {
		expect(suggestLevel("Übernimm ", "de").hit).toBe("übernimm");
		expect(level("Ubernimm ", "de")).toBe("control");
		expect(suggestLevel("Übernimm die Kontrolle über ", "de").hit).toBe(
			"übernimm die kontrolle über"
		);
		expect(level("Frag ", "de")).toBe("control");
	});

	it("skips German filler words", () => {
		expect(level("Unterbrich bitte den Agenten ", "de")).toBe("control");
		expect(level("stopp mal ", "de")).toBe("control");
	});

	it("keeps Read after nicht, nie or ohne", () => {
		expect(suggestLevel("Übernimm nicht die Kontrolle über ", "de")).toMatchObject({
			level: "read",
			negated: true,
		});
		expect(level("nie unterbrechen ", "de")).toBe("read");
		expect(level("Lies den Bericht, aber ohne Kontrolle über ", "de")).toBe("read");
	});

	it("stays at Read without a phrase", () => {
		expect(level("Fasse zusammen, was ", "de")).toBe("read");
	});
});

describe("suggestLevel in French", () => {
	it("suggests Control after a French phrase, with or without accents", () => {
		expect(suggestLevel("Prends le contrôle de ", "fr").hit).toBe("prends le contrôle");
		expect(level("prends le controle de ", "fr")).toBe("control");
		expect(level("Arrête ", "fr")).toBe("control");
		expect(level("Demande à ", "fr")).toBe("control");
	});

	it("skips French filler words and elisions", () => {
		expect(level("Arrête l'agent ", "fr")).toBe("control");
		expect(level("interromps maintenant ", "fr")).toBe("control");
		expect(level("Prenez le contrôle d'", "fr")).toBe("control");
	});

	it("keeps Read after ne … pas", () => {
		expect(suggestLevel("Ne prends pas le contrôle de ", "fr")).toMatchObject({
			level: "read",
			negated: true,
		});
		expect(level("N'arrête pas ", "fr")).toBe("read");
		expect(level("n’interromps jamais l’agent ", "fr")).toBe("read");
		expect(level("sans arrêter ", "fr")).toBe("read");
	});

	it("stays at Read without a phrase", () => {
		expect(level("Résume ce que fait ", "fr")).toBe("read");
	});
});

describe("suggestLevel in Spanish", () => {
	it("suggests Control after a Spanish phrase", () => {
		expect(suggestLevel("Toma el control de ", "es").hit).toBe("toma el control");
		expect(level("Detén a ", "es")).toBe("control");
		expect(level("deten al agente ", "es")).toBe("control");
		expect(level("¿Puedes preguntarle algo? Pregúntale a ", "es")).toBe("control");
	});

	it("skips Spanish filler words", () => {
		expect(level("Interrumpe ahora a este agente ", "es")).toBe("control");
		expect(level("mueve por favor ", "es")).toBe("control");
	});

	it("keeps Read after no, nunca or sin", () => {
		expect(suggestLevel("No tomes el control de ", "es")).toMatchObject({
			level: "read",
			negated: true,
		});
		expect(level("No detengas a ", "es")).toBe("read");
		expect(level("nunca interrumpas a ", "es")).toBe("read");
		expect(level("Lee todo sin interrumpir a ", "es")).toBe("read");
	});

	it("stays at Read without a phrase", () => {
		expect(level("Resume lo que hace ", "es")).toBe("read");
		expect(level("Un informe para ", "es")).toBe("read");
	});
});

describe("suggestLevel across languages", () => {
	it("reads English in another interface language", () => {
		expect(level("Take over ", "nl")).toBe("control");
		expect(level("Don't take over ", "de")).toBe("read");
	});

	it("reads another language in an English interface", () => {
		expect(level("Neem de controle over ", "en")).toBe("control");
		expect(level("No detengas a ", "en")).toBe("read");
	});
});
