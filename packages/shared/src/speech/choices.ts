// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The speech models the dialog offers, in the order that fits you: the ones
// that know the language you use the app in first, and of those the ones
// already on this computer before a download. A file of your own comes last.

import type { FoundSpeechModel, SpeechChoices, SpeechOffer } from "../bindings";

export type SpeechChoice =
	| { readonly kind: "found"; readonly id: string; readonly model: FoundSpeechModel }
	| { readonly kind: "offer"; readonly id: string; readonly offer: SpeechOffer }
	/** A model file you pick yourself. */
	| { readonly kind: "file"; readonly id: "file" };

/** Whether a model knows `language`. One that doesn't say might. */
const speaks = (languages: readonly string[], language: string): boolean =>
	languages.length === 0 || languages.includes(language);

/** What the dialog offers somebody who uses the app in `language`, the best first. */
export const speechChoicesFor = (
	{ found, offers }: SpeechChoices,
	language: string
): readonly SpeechChoice[] => {
	// One that's here already needs no download, at whatever precision it is.
	const here = new Set(found.flatMap(({ model }) => (model === null ? [] : [model])));
	const models: readonly SpeechChoice[] = [
		...found.map((model) => ({ kind: "found", id: model.path, model }) as const),
		...offers
			.filter((offer) => !here.has(offer.id))
			.map((offer) => ({ kind: "offer", id: offer.id, offer }) as const),
	];
	const knows = (choice: SpeechChoice): boolean =>
		choice.kind !== "file" &&
		speaks(choice.kind === "found" ? choice.model.languages : choice.offer.languages, language);
	return [
		...models.filter(knows),
		...models.filter((choice) => !knows(choice)),
		{ kind: "file", id: "file" },
	];
};
