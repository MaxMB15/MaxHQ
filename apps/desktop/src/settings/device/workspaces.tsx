// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New workspaces card of a device that makes containers, and the Skill
// library card, which moves the library to the device you turn it on for.

import { useServices } from "@/app/services";
import { Switch } from "@/components/ui/switch";

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useAction } from "@maxhq/shared/lib/use-action";
import { nameOptions } from "@maxhq/shared/settings/device-settings";
import { skillLibrary } from "@maxhq/shared/skills/library";
import { deviceName } from "@maxhq/shared/view/select";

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

/** Whether the device holds the skill library, which only one does. */
export const LibraryCard = ({ device, name, live, view }: DeviceCardProps) => {
	useI18n();
	const { source } = useServices();
	const { note, busy, run } = useAction();
	const holder = skillLibrary(view)?.device ?? null;
	const move = () =>
		run(translate("Moving"), () => source.moveSkillLibrary(device), {
			done: translate("Moved"),
			failed: translate("Couldn't move it. Try again."),
		});
	return (
		<Section
			title={translate("Skill library")}
			id={deviceCardId("library")}
			label={translate("Skill library for {{name}}", { name: name })}
			hint={translate("One device holds it at a time")}
		>
			<Row
				title={translate("Holds the skill library")}
				sub={
					holder === device
						? translate(
								"{{name}} holds the skill library. To move it, turn this on for another device.",
								{ name: name }
							)
						: holder
							? translate(
									"{{deviceName}} holds it now. Turning this on moves it and its sources to {{name}}.",
									{ deviceName: deviceName(view, holder), name: name }
								)
							: translate(
									"No device holds it yet. Turning this on makes {{name}} hold it.",
									{ name: name }
								)
				}
				note={note}
			>
				<Switch
					aria-label={translate("Holds the skill library")}
					checked={holder === device}
					disabled={!live || busy || holder === device}
					onCheckedChange={(on) => {
						if (on) void move();
					}}
				/>
			</Row>
		</Section>
	);
};
