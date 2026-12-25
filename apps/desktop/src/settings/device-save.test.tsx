// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { mockSource } from "@/data/mock-source";
import type { DataSource } from "@maxhq/shared/data/source";
import { type DeviceFields, deviceSettingsOf } from "@maxhq/shared/settings/device-settings";
import { useDeviceSave } from "@maxhq/shared/settings/use-device-save";
import { device, entities } from "@maxhq/shared/test/build";
import { applySnapshot, type ViewState } from "@maxhq/shared/view/replica";

const DEVICE = "dev-box";
const bare = applySnapshot({ seq: 1, entities: entities({ devices: [device({ id: DEVICE })] }) });
const OLD = deviceSettingsOf(bare, DEVICE);

/** The view once the device has `fields`. */
const having = (fields: DeviceFields): ViewState => ({
	...bare,
	tables: {
		...bare.tables,
		device_settings: new Map([[DEVICE, { device: DEVICE, ...fields }]]),
	} as unknown as ViewState["tables"],
});

it("shows and saves what the device has once someone turned your pick back", async () => {
	const source: DataSource = mockSource({ tick: false });
	const sent = vi.spyOn(source, "setDeviceSettings").mockResolvedValue({ status: "ok" } as never);
	const { result, rerender } = renderHook(({ view }) => useDeviceSave(source, view, DEVICE), {
		initialProps: { view: having(OLD) },
	});
	await act(() => result.current.save("auto_settle_days", { auto_settle_days: 9 }));
	// It stays on your pick until the device's own settings come in.
	expect(result.current.shown.auto_settle_days).toBe(9);
	rerender({ view: having({ ...OLD, auto_settle_days: 9 }) });
	expect(result.current.shown.auto_settle_days).toBe(9);

	// Someone turns it back on a phone, so the device is where it was.
	rerender({ view: having(OLD) });
	expect(result.current.shown.auto_settle_days).toBe(OLD.auto_settle_days);
	await act(() => result.current.save("placement", { placement: "prefer" }));
	expect(sent).toHaveBeenLastCalledWith({ device: DEVICE, ...OLD, placement: "prefer" });
});
