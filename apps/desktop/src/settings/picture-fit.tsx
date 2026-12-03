// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The rows of a device's Pictures card: whether its `maxd` fits pictures
// for agents, and for each vendor the long edge and the size cap, where
// Default shows the vendor's own number.

import { Switch } from "@/components/ui/switch";
import { Picker } from "@/new-agent/picker";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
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

import { Row, StatusNote } from "./controls";
import type { Note } from "./result";

/** The words Settings search finds the card by. */
export const pictureTerms = (): string[] => [
	translate("Pictures"),
	translate("Fit pictures for agents"),
	translate("Each vendor's limits"),
	...PICTURE_VENDORS.map(pictureVendorLabel),
];

/** The switch, then a row for each vendor with its two pickers. */
export const PictureRows = ({
	pictures,
	why,
	note,
	onChange,
}: {
	pictures: Pictures;
	/** Why they can't change now, or null when they can. */
	why: string | null;
	note: Note | null;
	onChange: (pictures: Pictures) => void;
}) => {
	useI18n();
	// The limits do nothing while fitting is off.
	const off = why !== null || !pictures.fit;
	return (
		<>
			<Row title={translate("Fit pictures for agents")} sub={why ?? fitDetail()}>
				<StatusNote note={note} />
				<Switch
					aria-label={translate("Fit pictures for agents")}
					checked={pictures.fit}
					disabled={why !== null}
					onCheckedChange={(fit) => onChange({ ...pictures, fit })}
				/>
			</Row>
			<Row title={translate("Each vendor's limits")} sub={limitsDetail()} />
			{PICTURE_VENDORS.map((vendor) => {
				const name = pictureVendorLabel(vendor);
				const limit = pictures[vendor];
				return (
					<Row key={vendor} title={name} sub={pictureVendorDetail(vendor)}>
						<Picker
							label={translate("Long edge for {{name}}", { name })}
							value={limitValue(limit.long_edge)}
							options={longEdgeOptions(vendor, limit)}
							onChange={(value) =>
								onChange(withLimit(pictures, vendor, "long_edge", limitFrom(value)))
							}
							disabled={off}
						/>
						<Picker
							label={translate("Size cap for {{name}}", { name })}
							value={limitValue(limit.size_kb)}
							options={sizeCapOptions(vendor, limit)}
							onChange={(value) =>
								onChange(withLimit(pictures, vendor, "size_kb", limitFrom(value)))
							}
							disabled={off}
						/>
					</Row>
				);
			})}
		</>
	);
};
