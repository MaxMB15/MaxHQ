// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The folder a move makes a checkout in, when an agent's project isn't on the
// device it goes to. It's typed, so it has a Save of its own, and empty means
// the folder most checkouts on the device are in.

import { cn } from "@/lib/utils";
import { PathField } from "@/paths/path-field";
import type { DeviceId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { useCheckoutFolder } from "@maxhq/shared/settings/use-worktrees";

import { FIELD, PRIMARY, SECONDARY, StatusNote } from "./controls";
import type { Note } from "./result";

export const CheckoutFolderRow = ({
	device,
	kept,
	why,
	note,
	onSave,
}: {
	device: DeviceId;
	/** The folder the device keeps, or null for the default. */
	kept: string | null;
	/** Why it can't change now, such as the device being offline. */
	why: string | null;
	note: Note | null;
	onSave: (folder: string | null) => void;
}) => {
	const { t } = useI18n();
	const off = why !== null;
	const field = useCheckoutFolder(kept, onSave);
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				if (!off) field.save();
			}}
			className="flex flex-col gap-2 px-4 pt-1.5 pb-3"
		>
			<span className="text-[13px] font-medium text-foreground">
				{t("Folder for new checkouts")}
			</span>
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
				{why ??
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
	);
};
