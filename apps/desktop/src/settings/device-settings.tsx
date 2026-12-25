// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One tab of a device's settings: its cards in order, which are in device/,
// and behind Advanced the ones most people never change. While the device
// doesn't answer, the top says so once, and each card shows what the device
// last had with its controls off.

import { useServices, useViewOf } from "@/app/services";

import type { DeviceId } from "@maxhq/shared/bindings";
import { type DeviceTab, foldOf, tabOf } from "@maxhq/shared/guide/settings-link";
import { formatList, t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { settingsBlocks } from "@maxhq/shared/settings/device-settings";
import { useDeviceSave } from "@maxhq/shared/settings/use-device-save";
import { deviceLive } from "@maxhq/shared/test-hosts/place";
import type { EntityKind } from "@maxhq/shared/view/replica";

import type { DeviceCardProps } from "./device/card";
import { deviceCards } from "./device/cards";
import { OfflineNote } from "./device/offline";
import { AllDevices } from "./device/overview";
import { Fold } from "./page/fold";

/** What a device's settings read from the view. */
export const DEVICE_KINDS: readonly EntityKind[] = [
	"device",
	"device_settings",
	"device_tools",
	"device_link",
	"network",
	"account",
	"network_access",
	"phone_session",
	"phone",
	"phone_book",
	"skill_library",
	"test_host",
	"test_lease",
	"credential",
];

/** The cards on `tab` of `device`'s settings. */
export const DeviceSettings = ({
	device,
	name,
	tab,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	tab: DeviceTab;
}) => {
	useI18n();
	const { source } = useServices();
	const view = useViewOf(DEVICE_KINDS);
	const now = useNow(5000);
	const live = deviceLive(view, device, now);
	const saver = useDeviceSave(source, view, device);
	const card: DeviceCardProps = {
		device,
		name,
		os: view.tables.device.get(device)?.os,
		live,
		view,
		saver,
		why: settingsBlocks(view, device, name, live),
	};
	const cards = deviceCards(view, device).filter(({ id }) => tabOf(id) === tab);
	const folded = cards.filter(({ id }) => foldOf(id) !== null);
	const drawn = (from: typeof cards) => from.map(({ id, Body }) => <Body key={id} {...card} />);
	return (
		<>
			{live ? null : <OfflineNote device={device} name={name} view={view} now={now} />}
			{tab === "overview" ? <AllDevices current={device} /> : null}
			{drawn(cards.filter(({ id }) => foldOf(id) === null))}
			{folded.length > 0 ? (
				<Fold
					fold={tab}
					title={translate("Advanced")}
					hint={formatList(folded.map(({ words }) => words(view, device)[0]))}
				>
					{drawn(folded)}
				</Fold>
			) : null}
		</>
	);
};
