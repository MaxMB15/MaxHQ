// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The places in Settings the command palette lists, from the index the
// search in Settings looks through. A device's tab has many cards, so each
// card is an entry of the device's, and the first that matches is the one
// the palette opens.

import type { SearchIndex } from "@/settings/page/find";
import { t } from "@maxhq/shared/i18n";
import type { SettingsPlace } from "@maxhq/shared/guide/settings-link";
import type { Entry } from "@maxhq/shared/palette/entries";

const entry = (
	key: string,
	title: string,
	detail: string,
	terms: readonly string[],
	place: SettingsPlace
): Entry => ({ key: `setting:${key}`, title, detail, terms, target: { kind: "setting", place } });

/** Every card, device card and view of its own in Settings. */
export const settingEntries = (index: SearchIndex): Entry[] => {
	const label = new Map<string, string>(index.groups.map((g) => [g.group, g.label]));
	label.set("views", t("Settings"));
	const within = (group: string): string => label.get(group) ?? "";
	return [
		...index.cards.map(({ card, group, title, terms }) =>
			entry(card, title, within(group), terms, { kind: "page", at: card })
		),
		...index.details.map(({ key, group, title, terms, place }) =>
			entry(key, title, within(group), terms, place)
		),
		...index.devices.flatMap(({ device, name, cards }) =>
			[{ id: null, terms: [] }, ...cards].map(({ id, terms }) =>
				entry(`device-${device}`, name, within("devices"), terms, {
					kind: "device",
					device,
					card: id,
				})
			)
		),
		...index.phones.map(({ card, title, terms }) =>
			entry(`phones-${card}`, title, within("devices"), terms, { kind: "phones", card })
		),
	];
};
