// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether the window's settings are open, and where. Settings shows one
// group at a time, a device's settings under tabs, and a few views of their
// own that show in place of the group with a Back button. The header's
// button and Cmd+, open it where you left it. Nothing a form holds lives
// here, so a secret typed into one never reaches this store.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { shortcutListOf } from "@/shortcut-list/store";
import type { DeviceId } from "@maxhq/shared/bindings";
import {
	type DeviceCardId,
	type DeviceTab,
	foldOf,
	groupOf,
	type PageCard,
	SETTINGS_GROUPS,
	type SettingsDetail,
	type SettingsFold,
	type SettingsGroup,
	type SettingsPlace,
	type SettingsProjectTab,
	tabOf,
} from "@maxhq/shared/guide/settings-link";
import type { LoginPage as Login } from "@maxhq/shared/settings/login-steps";

/** A login the settings walk you through. */
export type LoginPage = Login;

/** A tab of a project's settings. */
export type ProjectTab = SettingsProjectTab;

/** The settings' state. */
export type SettingsState = {
	readonly open: boolean;
	/** Counts each opening, so the forms start fresh every time. */
	readonly opened: number;
	/** The view of its own that shows in place of the group, if any. */
	readonly detail: SettingsDetail | null;
	/** The group that shows. */
	readonly group: SettingsGroup;
	/** The device the Devices group shows, or null for this Mac. */
	readonly device: DeviceId | null;
	/** The tab of a device's settings, which stays as you go from device to device. */
	readonly tab: DeviceTab;
	/** The folds you or a link opened or closed. Any other is as it starts. */
	readonly folds: Partial<Readonly<Record<SettingsFold, boolean>>>;
	/** The element of the card to scroll to once it shows, which then goes back to null. */
	readonly reveal: string | null;
	/** The row in that card to scroll to instead and mark, by its name. */
	readonly setting: string | null;
};

const stores = new WeakMap<Services, StoreApi<SettingsState>>();

// Where what shows was scrolled, so Back and a new opening of the same
// window land there again. Kept apart from the store: nothing draws it.
const scrolls = new WeakMap<Services, number>();

/** This window's settings, made on first use. */
export const settingsOf = (services: Services): StoreApi<SettingsState> => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<SettingsState>(() => ({
			open: false,
			opened: 0,
			detail: null,
			group: "general",
			device: null,
			tab: "overview",
			folds: {},
			reveal: null,
			setting: null,
		}));
		stores.set(services, store);
	}
	return store;
};

/** The element ID of a group's card. */
export const pageCardId = (card: PageCard): string => `settings-card-${card}`;

/** The element ID of a card of a device's settings. Only one device shows at a time. */
export const deviceCardId = (card: DeviceCardId): string => `device-card-${card}`;

const isGroup = (at: string): at is SettingsGroup =>
	(SETTINGS_GROUPS as readonly string[]).includes(at);

/** The group whose cards lead to a view of its own, for the ones not under More. */
export const LISTED_IN: Partial<Readonly<Record<SettingsDetail["kind"], SettingsGroup>>> = {
	login: "accounts",
	project: "projects",
};

// The state that shows a place, from the state before.
const placed = (place: SettingsPlace, before: SettingsState): Partial<SettingsState> => {
	const card = (at: PageCard | DeviceCardId, reveal: string) => {
		const fold = foldOf(at);
		return { reveal, ...(fold && { folds: { ...before.folds, [fold]: true } }) };
	};
	switch (place.kind) {
		case "page":
			return isGroup(place.at)
				? { detail: null, group: place.at, reveal: null }
				: {
						detail: null,
						group: groupOf(place.at),
						...card(place.at, pageCardId(place.at)),
					};
		case "device":
			return {
				detail: null,
				group: "devices",
				device: place.device,
				...(place.card
					? { tab: tabOf(place.card), ...card(place.card, deviceCardId(place.card)) }
					: { reveal: null }),
			};
		case "shortcuts":
			return {};
		default: {
			// Opened from elsewhere, Back leads to the group that lists it.
			const group = before.open ? undefined : LISTED_IN[place.kind];
			return { detail: place, reveal: null, ...(group && { group }) };
		}
	}
};

/**
 * Shows a place while the settings are open, at the row named `setting`
 * when it has one. A group you go to starts at its top.
 */
export const showPlace = (
	services: Services,
	place: SettingsPlace,
	setting: string | null = null
): void => {
	if (place.kind === "shortcuts") {
		settingsOf(services).setState({ open: false });
		shortcutListOf(services).setState({ open: true });
		return;
	}
	const store = settingsOf(services);
	const before = store.getState();
	const next = placed(place, before);
	// A view of its own leaves the group where it is, for Back.
	if (next.detail === null || (next.group && next.group !== before.group))
		scrolls.delete(services);
	store.setState({ ...next, setting: next.reveal ? setting : null });
};

/**
 * Opens the settings at a place, or where you left them. The keyboard
 * shortcuts show over any view, so opening them closes the settings.
 */
export const openSettings = (services: Services, place?: SettingsPlace | null): void => {
	if (place) showPlace(services, place);
	if (place?.kind === "shortcuts") return;
	settingsOf(services).setState((s) => ({ open: true, opened: s.opened + 1 }));
};

/** Shows another device's settings, on the same tab and scrolled the same, to compare the two. */
export const showDevice = (services: Services, device: DeviceId): void =>
	settingsOf(services).setState({ device });

/** Shows another tab of the device's settings, from its top. */
export const showTab = (services: Services, tab: DeviceTab): void => {
	scrolls.delete(services);
	settingsOf(services).setState({ tab });
};

/** Opens or closes a fold. */
export const setFold = (services: Services, fold: SettingsFold, open: boolean): void =>
	settingsOf(services).setState((s) => ({ folds: { ...s.folds, [fold]: open } }));

/** Leaves a view of its own for the group, scrolled where it was. */
export const back = (services: Services): void => settingsOf(services).setState({ detail: null });

/** Closes the settings. */
export const closeSettings = (services: Services): void =>
	settingsOf(services).setState({ open: false });

/**
 * What Esc does: leaves a view of its own for the group first, and closes
 * the settings from there. True when it went back, so the window stays.
 */
export const escapeSettings = (services: Services): boolean => {
	if (settingsOf(services).getState().detail === null) {
		closeSettings(services);
		return false;
	}
	back(services);
	return true;
};

/**
 * Opens the settings on a device's tab, scrolled to one of its cards, or
 * on the tab you were on with none.
 */
export const showDeviceCard = (
	services: Services,
	device: DeviceId,
	card: DeviceCardId | null
): void => openSettings(services, { kind: "device", device, card });

/** Forgets the card to scroll to, once it has. */
export const revealed = (services: Services): void =>
	settingsOf(services).setState({ reveal: null, setting: null });

/** Remembers where what shows is scrolled. */
export const keepScroll = (services: Services, top: number): void => {
	scrolls.set(services, top);
};

/** Where what shows was scrolled, or its top. */
export const scrollOf = (services: Services): number => scrolls.get(services) ?? 0;

/** Reads the settings' state. */
export const useSettings = <T>(selector: (state: SettingsState) => T): T =>
	useStore(settingsOf(useServices()), selector);
