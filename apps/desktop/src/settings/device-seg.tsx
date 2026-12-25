// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The row of small buttons that picks the device whose settings show under
// it. With one device there's nothing to pick, so it doesn't show.

import type { DeviceId } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { SEG, SEG_ITEM } from "./controls";

export const DeviceSeg = ({
	devices,
	value,
	onPick,
}: {
	devices: readonly { readonly device: DeviceId; readonly name: string }[];
	value: DeviceId | undefined;
	onPick: (device: DeviceId) => void;
}) => {
	useI18n();
	if (devices.length < 2) return null;
	return (
		<div role="group" aria-label={translate("Device")} className={SEG}>
			{devices.map(({ device, name }) => (
				<button
					key={device}
					type="button"
					aria-pressed={device === value}
					className={SEG_ITEM}
					onClick={() => onPick(device)}
				>
					{name}
				</button>
			))}
		</div>
	);
};
