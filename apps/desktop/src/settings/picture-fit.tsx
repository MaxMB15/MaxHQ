// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The rows of a device's Pictures card: whether its `maxd` fits pictures
// for agents, and for each vendor the long edge and the size cap, where
// Default shows the vendor's own number.

import { Switch } from "@/components/ui/switch";

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import {
	fitDetail,
	limitFrom,
	limitsDetail,
	limitValue,
	longEdgeOptions,
	PICTURE_VENDORS,
	type Pictures,
	pictureVendorDetail,
	pictureVendorLabel,
	sizeCapOptions,
	withLimit,
} from "@maxhq/shared/settings/pictures";
import type { PartSave } from "@maxhq/shared/settings/use-device-save";

import { Row } from "./controls";
import { SettingPicker } from "./setting-picker";

/** The words Settings search finds the card by. */
export const pictureTerms = (): [string, ...string[]] => [
	translate("Pictures"),
	translate("Fit pictures for agents"),
	translate("Each vendor's limits"),
	...PICTURE_VENDORS.map(pictureVendorLabel),
];

// The columns of the two pickers, which the headings over them share.
const COLUMNS = "grid grid-cols-[160px_160px] gap-2.5";

/** The switch, then a row for each vendor with its two pickers under one pair of headings. */
export const PictureRows = ({
	pictures,
	why,
	saver,
}: {
	pictures: Pictures;
	/** Whether they can't change now, and why. */
	why: SettingBlock;
	saver: PartSave<"pictures">;
}) => {
	useI18n();
	// The limits do nothing while fitting is off.
	const off = why.off || !pictures.fit;
	return (
		<>
			<Row
				title={translate("Fit pictures for agents")}
				sub={why.reason ?? fitDetail()}
				note={saver.noteFor("fit")}
			>
				<Switch
					aria-label={translate("Fit pictures for agents")}
					checked={pictures.fit}
					disabled={why.off}
					onCheckedChange={(fit) => saver.save({ ...pictures, fit }, "fit")}
				/>
			</Row>
			<Row title={translate("Each vendor's limits")} sub={limitsDetail()} />
			<div
				aria-hidden
				className="flex items-center gap-4 border-t border-sidebar-border px-4 py-2 text-[11.5px] text-muted-foreground"
			>
				<span className="min-w-0 flex-1">{translate("Agent")}</span>
				<span className={COLUMNS}>
					<span>{translate("Long edge")}</span>
					<span>{translate("Size cap")}</span>
				</span>
			</div>
			{PICTURE_VENDORS.map((vendor) => {
				const name = pictureVendorLabel(vendor);
				const limit = pictures[vendor];
				return (
					<Row
						key={vendor}
						title={name}
						sub={pictureVendorDetail(vendor)}
						note={saver.noteFor(vendor)}
					>
						<div className={COLUMNS}>
							<SettingPicker
								label={translate("Long edge for {{name}}", { name })}
								value={limitValue(limit.long_edge)}
								options={longEdgeOptions(vendor, limit)}
								onChange={(value) =>
									saver.save(
										withLimit(pictures, vendor, "long_edge", limitFrom(value)),
										vendor
									)
								}
								disabled={off}
								className="w-full"
							/>
							<SettingPicker
								label={translate("Size cap for {{name}}", { name })}
								value={limitValue(limit.size_kb)}
								options={sizeCapOptions(vendor, limit)}
								onChange={(value) =>
									saver.save(
										withLimit(pictures, vendor, "size_kb", limitFrom(value)),
										vendor
									)
								}
								disabled={off}
								className="w-full"
							/>
						</div>
					</Row>
				);
			})}
		</>
	);
};
