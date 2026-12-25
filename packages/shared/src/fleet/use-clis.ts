// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One device's agent CLIs as you change them, the same on every client:
// its rows with what you just picked, the picks' saves and their notes, and
// the calls behind Check now, Update and Roll back.

import type { CliUpdateMode, DeviceId } from "../bindings";
import type { Note } from "../data/failure";
import type { ActionResult, DataSource } from "../data/source";
import type { ModedCli } from "../settings/cli-updates";
import { useDeviceSave } from "../settings/use-device-save";
import type { ViewState } from "../view/replica";
import { type CliDevice, cliDevice, cliModeChange, restartIdleChange } from "./clis";

/** What a save was about: a CLI's mode, or when idle agents move. */
export type CliSetting = ModedCli | "idle";

/** One device's CLIs, and what you can do with them. */
export type DeviceClis = {
	readonly clis: CliDevice;
	readonly pickMode: (tool: ModedCli, mode: CliUpdateMode) => void;
	/** Picks the idle minutes after which an agent on an old CLI moves to the new one. */
	readonly pickIdle: (minutes: number) => void;
	/** How the last save went, beside what it changed. */
	readonly noteFor: (at: CliSetting) => Note | null;
};

/** The CLIs on `device`, called `name`, with their settings to change. */
export const useDeviceClis = (
	source: DataSource,
	view: ViewState,
	device: DeviceId,
	name: string
): DeviceClis => {
	const { shown, save, noteFor } = useDeviceSave<CliSetting>(source, view, device);
	const clis = cliDevice(view, device, name, shown);
	return {
		clis,
		noteFor,
		pickMode: (tool, mode) =>
			void save(tool, cliModeChange(shown, clis.updates !== null, tool, mode)),
		pickIdle: (minutes) => void save("idle", restartIdleChange(shown, minutes)),
	};
};

/** Looks up the newest versions on each device that can, all at once. */
export const checkClis = async (
	source: Pick<DataSource, "checkTools">,
	devices: readonly CliDevice[]
): Promise<ActionResult> =>
	worst(
		await Promise.all(devices.filter((d) => d.canCheck).map((d) => source.checkTools(d.device)))
	);

/** Updates what Update all covers on each device. */
export const updateClis = async (
	source: Pick<DataSource, "updateTools">,
	devices: readonly CliDevice[]
): Promise<ActionResult> =>
	worst(
		await Promise.all(
			devices
				.filter((d) => d.updatable.length > 0)
				.map((d) => source.updateTools(d.device, [...d.updatable]))
		)
	);

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

/** The first result that isn't done, since one button's note says one thing. */
const worst = (results: readonly ActionResult[]): ActionResult =>
	results.find((result) => result.status === "error" || result.data.status !== "done") ?? DONE;
