// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's Pictures card, as the desktop shows it: whether its `maxd`
// fits pictures for agents, and for each vendor the long edge and the size
// cap, where Default shows the vendor's own number.

import { useI18n } from "@maxhq/shared/i18n";
import {
	filledPictures,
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

import { Card } from "../../ui/Card";
import { CardBody, Muted } from "../devices/section";
import { type CardProps, isOff, PartNote, PickRow, SwitchRow } from "./device-parts";

export const PicturesCard = ({ lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	const pictures = filledPictures(shown.pictures);
	const off = isOff(why.pictures, lets);
	// The limits do nothing while fitting is off.
	const limitsOff = off || !pictures.fit;
	const pick = (next: Pictures) => void save("pictures", { pictures: next });
	return (
		<Card title={t("Pictures")} note={t("On by default, at each vendor's limits")}>
			<SwitchRow
				label={t("Fit pictures for agents")}
				sub={why.pictures ?? fitDetail()}
				value={pictures.fit}
				off={off}
				onChange={(fit) => pick({ ...pictures, fit })}
			/>
			<PartNote note={noteFor("pictures")} />
			<CardBody>
				<Muted>{limitsDetail()}</Muted>
			</CardBody>
			{PICTURE_VENDORS.map((vendor) => {
				const name = pictureVendorLabel(vendor);
				const limit = pictures[vendor];
				return [
					<PickRow
						key={`${vendor}-edge`}
						label={t("Long edge for {{name}}", { name })}
						sub={pictureVendorDetail(vendor)}
						value={limitValue(limit.long_edge)}
						options={longEdgeOptions(vendor, limit)}
						off={limitsOff}
						onPick={(value) =>
							pick(withLimit(pictures, vendor, "long_edge", limitFrom(value)))
						}
					/>,
					<PickRow
						key={`${vendor}-size`}
						label={t("Size cap for {{name}}", { name })}
						sub={null}
						value={limitValue(limit.size_kb)}
						options={sizeCapOptions(vendor, limit)}
						off={limitsOff}
						onPick={(value) =>
							pick(withLimit(pictures, vendor, "size_kb", limitFrom(value)))
						}
					/>,
				];
			})}
		</Card>
	);
};
