// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a search of Settings finds, for the left column to list under the
// groups. A group's cards match by their titles and terms, with the
// group's name as one more. The views of their own, such as a login or a
// project, match by their titles and terms too. A device's cards match the
// same, on the device you're looking at when it has the card, and a
// device's name finds the device. The hits come in the order the groups
// show them, each with the place it leads to.

import type { DeviceId } from "@maxhq/shared/bindings";
import type {
	DeviceCardId,
	PageCard,
	SettingsDetail,
	SettingsGroup,
	SettingsPlace,
} from "@maxhq/shared/guide/settings-link";

import { type Found, findIn } from "../search";

/** Where a hit sits in the left column: a group, or the views of their own. */
export type HitGroup = SettingsGroup | "views";

/** A group's card as the search sees it. Its text is already translated. */
export type CardEntry = {
	readonly card: PageCard;
	readonly group: SettingsGroup;
	readonly title: string;
	readonly terms: readonly string[];
};

/** A view of its own, or the keyboard shortcuts, as the search sees it. */
export type DetailEntry = {
	/** One hit at most for each key, from the first entry that has the words. */
	readonly key: string;
	readonly group: HitGroup;
	readonly place: SettingsDetail | { readonly kind: "shortcuts" };
	readonly title: string;
	readonly terms: readonly string[];
};

/** A device and its cards. */
export type DeviceEntry = {
	readonly device: DeviceId;
	readonly name: string;
	readonly cards: readonly {
		readonly id: DeviceCardId;
		readonly title: string;
		readonly terms: readonly string[];
	}[];
};

/** Everything a search looks through. */
export type SearchIndex = {
	readonly groups: readonly { readonly group: SettingsGroup; readonly label: string }[];
	readonly cards: readonly CardEntry[];
	readonly details: readonly DetailEntry[];
	readonly devices: readonly DeviceEntry[];
};

/** One thing the search found. */
export type Hit = {
	readonly key: string;
	readonly group: HitGroup;
	/** Where it leads. */
	readonly place: SettingsPlace;
	readonly found: Found;
	/** The device it's on, when that isn't the one you're looking at. */
	readonly on: string | null;
};

/** What the left column shows for a search. */
export type Results = {
	/** In the order the groups show them. */
	readonly hits: readonly Hit[];
	/** The groups with a hit, or whose own name has the words. */
	readonly groups: ReadonlySet<HitGroup>;
};

/**
 * What `words` find in `index`, looking at `device`, or at the first one
 * with null. With no words, null: the left column shows everything.
 */
export const searchSettings = (
	index: SearchIndex,
	words: readonly string[],
	device: DeviceId | null
): Results | null => {
	if (words.length === 0) return null;
	const label = new Map(index.groups.map((g) => [g.group, g.label]));
	const hits: Hit[] = [];
	for (const { card, group, title, terms } of index.cards) {
		const found = findIn({ title, terms: [...terms, label.get(group) ?? ""] }, words);
		if (found)
			hits.push({ key: card, group, place: { kind: "page", at: card }, found, on: null });
	}
	const seen = new Set<string>();
	for (const { key, group, place, title, terms } of index.details) {
		const found = seen.has(key) ? null : findIn({ title, terms }, words);
		if (!found) continue;
		seen.add(key);
		hits.push({ key, group, place, found, on: null });
	}
	hits.push(...deviceHits(index.devices, words, device));

	const order = new Map<HitGroup, number>(index.groups.map((g, at) => [g.group, at]));
	const rank = (hit: Hit) => order.get(hit.group) ?? order.size;
	// The sort keeps the order hits of one group came in.
	const sorted = hits.sort((a, b) => rank(a) - rank(b));
	const named = index.groups.filter((g) => findIn({ title: g.label, terms: [] }, words));
	return {
		hits: sorted,
		groups: new Set([...named.map((g) => g.group), ...sorted.map((hit) => hit.group)]),
	};
};

// The devices whose names have the words, then each card with them once: on
// the device you're looking at, else on the first other one that has it.
const deviceHits = (
	devices: readonly DeviceEntry[],
	words: readonly string[],
	picked: DeviceId | null
): Hit[] => {
	const current = devices.find(({ device }) => device === picked) ?? devices[0];
	if (!current) return [];
	const named: Hit[] = [];
	const cards = new Map<DeviceCardId, Hit>();
	for (const entry of [current, ...devices.filter((each) => each !== current)]) {
		const { device, name } = entry;
		const itself = findIn({ title: name, terms: [] }, words);
		if (itself) {
			const place: SettingsPlace = { kind: "device", device, card: null };
			named.push({
				key: `device-${device}`,
				group: "devices",
				place,
				found: itself,
				on: null,
			});
			continue;
		}
		for (const { id, title, terms } of entry.cards) {
			// The device's name counts, so "devbox memory" finds devbox's.
			const found = cards.has(id) ? null : findIn({ title, terms: [...terms, name] }, words);
			if (!found) continue;
			cards.set(id, {
				key: `device-${id}`,
				group: "devices",
				place: { kind: "device", device, card: id },
				found,
				on: entry === current ? null : name,
			});
		}
	}
	return [...named, ...cards.values()];
};
