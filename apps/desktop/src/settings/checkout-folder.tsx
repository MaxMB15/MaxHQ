// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The folder a move makes a checkout in, when an agent's project isn't on the
// device it goes to. It's typed, so it has a Save of its own, and empty means
// the folder most checkouts on the device are in.

import { cn } from "@/lib/utils";
import { PathField } from "@/paths/path-field";

import type { DeviceId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import { useCheckoutFolder } from "@maxhq/shared/settings/use-worktrees";

import { FIELD, PRIMARY, SECONDARY, Section, StatusNote } from "./controls";
import type { Note } from "./result";
import { deviceCardId } from "./store";

/** The card for the folder a device makes new checkouts in. */
export const CheckoutsCard = ({
	device,
	name,
	kept,
	why,
	note,
	onSave,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	/** The folder the device keeps, or null for the default. */
	kept: string | null;
	/** Whether they can't change now, and why. */
	why: SettingBlock;
	note: Note | null;
	onSave: (folder: string | null) => void;
}) => {
	const { t } = useI18n();
	const off = why.off;
	const field = useCheckoutFolder(kept, onSave);
	return (
		<Section
			title={t("New checkouts")}
			id={deviceCardId("checkouts")}
			label={t("New checkouts on {{name}}", { name })}
			// The folder's suggestions hang out of the card.
			className="overflow-visible"
		>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (!off) field.save();
				}}
				className="flex flex-col gap-2 px-4 pt-1.5 pb-3"
			>
				<PathField
					device={device}
					value={field.folder}
					onChange={field.type}
					label={t("Folder for new checkouts")}
					title={t("Choose the folder for new checkouts")}
					placeholder={t("Where your other checkouts are")}
					keepsHome
					disabled={off}
					className={cn(FIELD, "text-xs")}
				/>
				<p className="selectable text-xs text-muted-foreground">
					{why.reason ??
						t(
							"When a move makes a checkout of the agent's project here, it goes in this folder. The move's card names it, and nothing is made before you approve."
						)}
				</p>
				<div className="flex items-center justify-end gap-2.5">
					<StatusNote note={note} />
					<button
						type="button"
						className={SECONDARY}
						disabled={off || !field.resets}
						onClick={field.reset}
					>
						{t("Reset to default")}
					</button>
					<button type="submit" className={PRIMARY} disabled={off || !field.changed}>
						{t("Save")}
					</button>
				</div>
			</form>
		</Section>
	);
};
