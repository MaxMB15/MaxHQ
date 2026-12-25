// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The disks of a device that run short of space, on its page: how much is
// free, what that means, and the way to the finished work that can go.

import { useServices } from "@/app/services";
import { cn } from "@/lib/utils";
import { SECONDARY } from "@/settings/controls";
import { showDeviceCard } from "@/settings/store";
import type { DeviceId, LowDisk } from "@maxhq/shared/bindings";
import { t, useI18n } from "@maxhq/shared/i18n";
import { lowDiskHelp, lowDiskText } from "@maxhq/shared/notices/low-disk";

export const LowDisks = ({ device, disks }: { device: DeviceId; disks: readonly LowDisk[] }) => {
	useI18n();
	const services = useServices();
	return disks.map((disk) => {
		const full = disk.level === "full";
		return (
			<div
				key={disk.at ?? ""}
				role="status"
				aria-label={t("Disk space")}
				className={cn(
					"flex items-center gap-4 rounded-[11px] border px-4 py-3",
					full
						? "border-status-error/40 bg-status-error/10"
						: "border-status-connecting/40 bg-status-connecting/10"
				)}
			>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span
						className={cn(
							"text-[13px] font-[650]",
							full ? "text-status-error-text" : "text-status-connecting-text"
						)}
					>
						{lowDiskText(disk)}
					</span>
					<span className="selectable text-xs text-secondary-foreground">
						{disk.at ? `${disk.at}. ` : ""}
						{lowDiskHelp(disk.level)}
					</span>
				</div>
				<button
					type="button"
					className={SECONDARY}
					onClick={() => showDeviceCard(services, device, "clean-up")}
				>
					{t("Show finished work")}
				</button>
			</div>
		);
	});
};
