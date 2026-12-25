// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device row's right-click menu in the sidebar: try its link again, its
// settings, its SSH command, a new name, a restart of its maxd, and Remove
// for a device you added, which asks first as its page does.

import { Copy, Pencil, RefreshCw, RotateCw, Settings, Trash2 } from "lucide-react";

import { type Services, useServices } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { MenuItem } from "@/components/ui/menu";
import { showDeviceCard } from "@/settings/store";
import type { DeviceLink } from "@maxhq/shared/bindings";
import { failureFrom } from "@maxhq/shared/data/failure";
import type { CommandResult } from "@maxhq/shared/data/source";
import { t, useI18n } from "@maxhq/shared/i18n";
import { removeDeviceQuestion, sshCommand } from "@maxhq/shared/status/device-page";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";

import { noticesOf } from "./notices";

// Runs what a menu's item does. The menu is gone by the time it answers, so
// what went wrong shows in the sidebar's notice.
const send = async (services: Services, call: () => Promise<CommandResult>): Promise<void> => {
	const why = await failureFrom(call, (_, error) => {
		console.warn("A device's menu got no answer", error);
		return t("Couldn't reach it. Try again.");
	});
	if (why !== null) showFailure(noticesOf(services), why);
};

/** Gives the device a new name, or says in the sidebar why it kept the old one. */
export const renameDevice = (services: Services, link: DeviceLink, draft: string): void => {
	const name = draft.trim();
	if (name !== "" && name !== link.name)
		void send(services, () => services.source.renameDevice(link.id, name));
};

export const DeviceMenuItems = ({ link, onRename }: { link: DeviceLink; onRename: () => void }) => {
	useI18n();
	const services = useServices();
	const { source } = services;
	const { device } = link;
	const ssh = sshCommand(link.route);
	const remove = async () => {
		if (await requestConfirm(services, removeDeviceQuestion(link.name)))
			await send(services, () => source.removeDevice(link.id));
	};
	return (
		<>
			<MenuItem
				icon={RefreshCw}
				label={t("Try now")}
				onClick={() => void send(services, () => source.refreshLinks(link.id))}
			/>
			{device ? (
				<MenuItem
					icon={Settings}
					label={t("Device settings…")}
					onClick={() => showDeviceCard(services, device, null)}
				/>
			) : null}
			{ssh === null ? null : (
				<MenuItem
					icon={Copy}
					label={t("Copy SSH command")}
					onClick={() => void navigator.clipboard.writeText(ssh)}
				/>
			)}
			<MenuItem icon={Pencil} label={t("Rename")} onClick={onRename} />
			<MenuItem
				icon={RotateCw}
				label={t("Restart maxd")}
				onClick={() => void send(services, () => source.restartMaxd(link.id))}
			/>
			{link.route.type === "local" ? null : (
				<MenuItem
					danger
					icon={Trash2}
					label={t("Remove device…")}
					onClick={() => void remove()}
				/>
			)}
		</>
	);
};
