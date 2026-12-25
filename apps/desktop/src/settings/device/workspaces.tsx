// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New workspaces card of a device that makes containers.

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { nameOptions } from "@maxhq/shared/settings/device-settings";

import { Row, Section } from "../controls";
import { SettingPicker } from "../setting-picker";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** What Incus gives each container MaxHQ makes on the device. */
export const WorkspacesCard = ({ device, name, live, view, saver }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	const host = view.tables.device.get(device)?.workspace_host;
	if (!host) return null;
	return (
		<Section
			title={translate("New workspaces")}
			id={deviceCardId("workspaces")}
			label={translate("Workspace settings for {{name}}", { name: name })}
			hint={translate("What Incus gives each container MaxHQ makes here")}
		>
			<Row
				title={translate("Network")}
				sub={translate(
					"The Incus network new workspaces join. Pick one with a guard that keeps containers off your network."
				)}
				note={noteFor("workspace_network")}
			>
				<SettingPicker
					label={translate("Network")}
					value={shown.workspace_network ?? ""}
					options={nameOptions(host.networks)}
					onChange={(network) =>
						void save("workspace_network", { workspace_network: network })
					}
					disabled={!live}
				/>
			</Row>
			<Row
				title={translate("Storage pool")}
				sub={translate("The Incus storage pool new workspaces live on.")}
				note={noteFor("workspace_pool")}
			>
				<SettingPicker
					label={translate("Storage pool")}
					value={shown.workspace_pool ?? ""}
					options={nameOptions(host.pools)}
					onChange={(pool) => void save("workspace_pool", { workspace_pool: pool })}
					disabled={!live}
				/>
			</Row>
		</Section>
	);
};
