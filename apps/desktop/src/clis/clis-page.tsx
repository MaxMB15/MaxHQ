// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Agent CLIs page of Settings: how every device's CLIs stand in a line,
// with Check now and Update all for all of them, then a card for each
// device, this computer's first.

import { useEffect } from "react";

import { useServices, useViewOf } from "@/app/services";
import { SECONDARY, StatusNote } from "@/settings/controls";
import type { DeviceId } from "@maxhq/shared/bindings";
import { cliDevices, clisLine } from "@maxhq/shared/fleet/clis";
import { checkClis, updateClis } from "@maxhq/shared/fleet/use-clis";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useAction } from "@maxhq/shared/lib/use-action";
import type { EntityKind } from "@maxhq/shared/view/replica";

import { cliCardId, DeviceCliCard } from "./device-clis";

/** The page's headings and labels, for the settings search. */
export const CLIS_TERMS: readonly string[] = [
	"Update all",
	"Check now",
	"Automatic",
	"Ask",
	"Off",
	"Roll back",
	"Restart idle agents on a new version after",
];

// What a device's CLIs and their settings read from the view.
const KINDS: readonly EntityKind[] = [
	"device",
	"device_link",
	"device_settings",
	"device_tools",
	"workspace",
];

/** The page, scrolled to `device`'s card when it's given. */
export const ClisSettingsPage = ({ device }: { device?: DeviceId }) => {
	useI18n();
	const { source } = useServices();
	const view = useViewOf(KINDS);
	const action = useAction();
	const devices = cliDevices(view);

	useEffect(() => {
		if (device) document.getElementById(cliCardId(device))?.scrollIntoView?.();
	}, [device]);

	if (devices.length === 0)
		return (
			<p className="text-[12.5px] text-muted-foreground">
				{translate("No device reports its CLIs yet")}
			</p>
		);
	return (
		<>
			<div className="flex min-h-[30px] items-center gap-2.5">
				<p role="status" className="min-w-0 flex-1 text-[12.5px] text-foreground">
					{clisLine(view)}
				</p>
				<StatusNote note={action.note} />
				<button
					type="button"
					className={SECONDARY}
					disabled={action.busy || !devices.some((d) => d.canCheck)}
					onClick={() =>
						void action.run(
							translate("Sending"),
							() => checkClis(source, devices),
							translate("Checked")
						)
					}
				>
					{translate("Check now")}
				</button>
				{devices.some((d) => d.updatable.length > 0) ? (
					<button
						type="button"
						className={SECONDARY}
						disabled={action.busy}
						onClick={() =>
							void action.run(translate("Sending"), () => updateClis(source, devices))
						}
					>
						{translate("Update all")}
					</button>
				) : null}
			</div>
			{devices.map((each) => (
				<DeviceCliCard
					key={each.device}
					device={each.device}
					name={each.name}
					view={view}
				/>
			))}
		</>
	);
};
