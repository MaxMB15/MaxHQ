// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Devices group: the device to set up on top, this Mac first, and the
// tabs of its settings under it, which both stay in view as you scroll.
// The tab you're on stays as you go from device to device, so two compare
// with one click. Only that tab renders.

import { Tabs } from "@base-ui/react/tabs";

import { useServices, useViewOf } from "@/app/services";
import { DEVICE_TABS, type DeviceTab, tabOf } from "@maxhq/shared/guide/settings-link";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { accountDevices } from "@maxhq/shared/settings/accounts";

import { DeviceSeg } from "../device-seg";
import { deviceCards } from "../device/cards";
import { DEVICE_KINDS, DeviceSettings } from "../device-settings";
import { showDevice, showTab, useSettings } from "../store";

/** What each tab of a device's settings is called, as its key. */
export const TAB_LABEL: Readonly<Record<DeviceTab, string>> = {
	overview: "Overview",
	agents: "Agents",
	files: "Files",
	resources: "Resources",
	network: "Network",
	"test-machines": "Test machines",
};

const TAB =
	"-mb-px border-b-2 border-transparent pb-1.5 text-[12.5px] whitespace-nowrap text-secondary-foreground hover:text-foreground data-active:border-primary data-active:text-foreground-strong";

/** The device you picked, its tabs and the one that shows. */
export const DevicesGroup = () => {
	useI18n();
	const services = useServices();
	const view = useViewOf(DEVICE_KINDS);
	const picked = useSettings((s) => s.device);
	const wanted = useSettings((s) => s.tab);
	const devices = accountDevices(view);
	// A device that's gone, or none picked, shows this Mac, listed first.
	const shown = devices.find(({ device }) => device === picked) ?? devices[0];
	if (!shown) {
		return (
			<p className="text-[12.5px] text-muted-foreground">
				{translate("No device is linked yet.")}
			</p>
		);
	}
	const { device, name } = shown;
	const has = new Set(deviceCards(view, device).map(({ id }) => tabOf(id)));
	// A device without the tab you were on shows its first, and the next one
	// that has it shows it again.
	const tab = has.has(wanted) ? wanted : "overview";
	return (
		<Tabs.Root
			value={tab}
			onValueChange={(next: DeviceTab) => showTab(services, next)}
			className="flex flex-col gap-3"
		>
			<div
				data-stays
				className="sticky top-0 z-[2] -mx-1 flex flex-col gap-2.5 bg-background px-1 pt-1"
			>
				<DeviceSeg
					devices={devices}
					value={device}
					onPick={(next) => showDevice(services, next)}
				/>
				<Tabs.List
					aria-label={translate("Settings for {{name}}", { name })}
					className="flex flex-wrap gap-x-5 border-b border-border"
				>
					{DEVICE_TABS.filter((each) => has.has(each)).map((each) => (
						<Tabs.Tab key={each} value={each} className={TAB}>
							{translate(TAB_LABEL[each])}
						</Tabs.Tab>
					))}
				</Tabs.List>
			</div>
			<Tabs.Panel value={tab} className="flex flex-col gap-3 outline-none">
				<DeviceSettings key={device} device={device} name={name} tab={tab} />
			</Tabs.Panel>
		</Tabs.Root>
	);
};
