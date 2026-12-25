// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the apps say of a device's disk that runs short of space. The device
// says which of its disks do and how short they are, once for each level,
// and stops when there's room again. A nearly full one stays in the bell's
// Now until then, since agents and builds are about to fail there. A push
// or a notification about one opens what helps: the device's finished work.

import type { Device, DeviceId, LowDisk } from "../bindings";
import { formatSize } from "../agent-view/format";
import { t } from "../i18n";
import { all, type ViewState } from "../view/replica";
import { deviceName } from "../view/select";

import type { InboxRow } from "./inbox";

/** How maxd names a low disk where a push names an agent: `low-disk:<device>`. */
const LOW_DISK_PUSH = "low-disk:";

/** The device a push about a low disk names, or null for a push about anything else. */
export const lowDiskOfPush = (about: string): DeviceId | null =>
	about.startsWith(LOW_DISK_PUSH) ? about.slice(LOW_DISK_PUSH.length) || null : null;

/** How short a disk is, such as "Nearly out of disk space, with 3.2 GB free". */
export const lowDiskText = ({ level, free }: Pick<LowDisk, "level" | "free">): string =>
	level === "full"
		? t("Nearly out of disk space, with {{free}} free", { free: formatSize(free) })
		: t("Getting low on disk space, with {{free}} free", { free: formatSize(free) });

/** What a low disk means for the device, and what helps. */
export const lowDiskHelp = (level: LowDisk["level"]): string =>
	level === "full"
		? t("Builds and agents there fail once it's full.")
		: t("The next large build or update may not fit.");

/** A disk that's nearly full, and whose it is. */
type FullDisk = { readonly device: Device; readonly disk: LowDisk };

/** Every device's disks that are nearly full, which the bell's Now and the badge count. */
export const fullDisks = (view: ViewState): FullDisk[] =>
	all(view, "device").flatMap((device) =>
		(device.low_disks ?? [])
			.filter((disk) => disk.level === "full")
			.map((disk) => ({ device, disk }))
	);

/** A Now row for each disk that's nearly full. */
export const fullDiskRows = (view: ViewState): InboxRow[] =>
	fullDisks(view).map(({ device, disk }) => ({
		key: `low-disk:${device.id}:${disk.at ?? ""}`,
		agent: null,
		title: deviceName(view, device.id),
		place: disk.at ?? "",
		what: lowDiskText(disk),
		at: disk.alerted_at,
		unread: true,
		dismissible: false,
		stays: t("Stays until there's room again"),
		gone: false,
		kind: "low_disk",
		device: device.id,
	}));

/** Whether a disk is one that Now shows, so its notice doesn't show too. */
export const showsInNow = (view: ViewState, device: DeviceId, disk: LowDisk): boolean =>
	(view.tables.device.get(device)?.low_disks ?? []).some(
		(low) => low.level === "full" && low.at === disk.at
	);

/**
 * Whether a click on a notification that names the device is about its low
 * disk rather than its last restart: the newer of the two.
 */
export const lowDiskClicked = (view: ViewState, device: DeviceId): boolean => {
	const found = view.tables.device.get(device);
	const newest = Math.max(0, ...(found?.low_disks ?? []).map((disk) => disk.alerted_at));
	return newest > (found?.restart?.at ?? 0);
};
