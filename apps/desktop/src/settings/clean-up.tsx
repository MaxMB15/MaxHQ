// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card for cleaning up after finished work on a device: how much goes
// by itself, how long it waits, when it says so, and the button that opens
// the list of what it found.

import { useState } from "react";

import { useServices } from "@/app/services";
import type { DeviceId } from "@maxhq/shared/bindings";
import { waitingText, workText } from "@maxhq/shared/clean-up/clean-up";
import { type CleanUp, cleanUpRows, filledCleanUp } from "@maxhq/shared/clean-up/settings";
import { useCleanUp } from "@maxhq/shared/clean-up/use-clean-up";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import type { PartSave } from "@maxhq/shared/settings/use-device-save";

import { CleanUpList } from "./clean-up-list";
import { Row, SECONDARY, Section } from "./controls";
import { SettingPicker } from "./setting-picker";
import { deviceCardId } from "./store";

/** The card's heading and labels, for the settings search and the guide. */
export const cleanUpTerms = (): [string, ...string[]] => [
	translate("Finished work"),
	...cleanUpRows(filledCleanUp(undefined)).map((row) => row.label),
	translate("Ready to go"),
];

/** What the device found, and the button that opens the list. */
const FoundNow = ({
	device,
	name,
	shown,
	off,
}: {
	device: DeviceId;
	name: string;
	shown: CleanUp;
	off: boolean;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const [open, setOpen] = useState(false);
	const look = useCleanUp(source, device, !off);
	const { list, error } = look;
	return (
		<Row
			title={t("Ready to go")}
			sub={
				error ??
				(list ? (workText(list.working) ?? waitingText(list)) : off ? null : t("Looking"))
			}
		>
			<button
				type="button"
				className={SECONDARY}
				disabled={off || !list}
				onClick={() => setOpen(true)}
			>
				{t("Show the list…")}
			</button>
			<CleanUpList name={name} shown={shown} look={look} open={open} onOpenChange={setOpen} />
		</Row>
	);
};

/** The card on a device's tab. */
export const CleanUpCard = ({
	device,
	name,
	shown,
	why,
	saver,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	shown: CleanUp;
	/** Whether they can't change now, and why. */
	why: SettingBlock;
	saver: PartSave<"clean_up">;
}) => {
	const { t } = useI18n();
	const { off } = why;
	return (
		<Section
			title={t("Finished work")}
			id={deviceCardId("clean-up")}
			label={t("Finished work on {{name}}", { name })}
		>
			{cleanUpRows(shown).map((row) => (
				<Row
					key={row.key}
					title={row.label}
					sub={row.key === "mode" ? (why.reason ?? row.sub) : row.sub}
					note={saver.noteFor(row.key)}
				>
					<SettingPicker
						label={row.label}
						value={row.value}
						options={row.options}
						onChange={(value) => saver.save(row.with(value), row.key)}
						disabled={off || (row.key !== "mode" && shown.mode === "off")}
					/>
				</Row>
			))}
			<FoundNow device={device} name={name} shown={shown} off={off || shown.mode === "off"} />
		</Section>
	);
};
