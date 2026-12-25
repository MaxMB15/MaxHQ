// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where agents run: whether new agents nobody placed go to the device, and
// how much room it wants before an agent moves there.

import type { Placement } from "@maxhq/shared/fleet/wire";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { PLACEMENT_OPTIONS } from "@maxhq/shared/settings/device-settings";
import { moveLimitRows, moveLimitsHint, takesWork } from "@maxhq/shared/settings/move-limits";

import { Part as CardPart, Row, Section } from "../controls";
import { SettingPicker } from "../setting-picker";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** Which new agents the device takes, and the room for ones that move there. */
export const PlacementCard = ({ device, name, live, view, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	return (
		<Section
			title={translate("Placement")}
			id={deviceCardId("placement")}
			label={translate("Placement for {{name}}", { name: name })}
			hint={translate("Normal by default")}
		>
			<Row
				title={translate("New agents you don't place")}
				sub={translate(
					"When more than one device could run a new agent, MaxHQ picks the one with the most free CPU and memory. Prefer makes {{name}} count twice.",
					{ name: name }
				)}
				note={noteFor("placement")}
			>
				<SettingPicker
					label={translate("Placement")}
					value={shown.placement}
					options={PLACEMENT_OPTIONS}
					onChange={(placement) =>
						void save("placement", { placement: placement as Placement })
					}
					disabled={!live}
				/>
			</Row>
			<CardPart
				title={translate("Agents that move here")}
				label={translate("Room for agents that move to {{name}}", { name })}
			>
				<Row
					title={translate("Room an agent needs")}
					sub={why.moves.reason ?? moveLimitsHint(name)}
				/>
				{moveLimitRows(shown.move_limits, takesWork(view, device)).map((row) => (
					<Row key={row.key} title={row.label} note={noteFor(`move_limits.${row.key}`)}>
						<SettingPicker
							label={row.label}
							value={String(shown.move_limits[row.key])}
							options={row.options}
							onChange={(value) =>
								void save(`move_limits.${row.key}`, {
									move_limits: {
										...shown.move_limits,
										[row.key]: Number(value),
									},
								})
							}
							disabled={why.moves.off}
						/>
					</Row>
				))}
			</CardPart>
		</Section>
	);
};
