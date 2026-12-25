// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The parts of a device's page every client words the same: the chips
// under its name, the SSH command to copy, a failed check split into what
// failed and why, and the windows a wind down offers.

import { t } from "../i18n";

import type { Route } from "../bindings";
import type { DeviceNode } from "../view/select";

import { routeText } from "./connection";
import { networkAddress } from "./routes";

/** Each operating system's name, by the name Rust gives it. */
export const OS_NAME: Readonly<Record<string, string>> = {
	linux: "Linux",
	macos: "macOS",
	windows: "Windows",
	freebsd: "FreeBSD",
};

/** The chips under the device's name. */
export const deviceChips = (node: DeviceNode): string[] => {
	const { link, device, network } = node.ctx;
	const chips: string[] = [];
	if (network?.kind.type === "tailscale") chips.push(t("Needs Tailscale"));
	chips.push(routeText(link, node.ctx.machine));
	if (device) {
		chips.push(OS_NAME[device.os] ?? device.os);
		chips.push(
			node.look === "live"
				? t("maxd {{maxd_version}}", { maxd_version: device.maxd_version })
				: t("maxd {{maxd_version}} when last seen", { maxd_version: device.maxd_version })
		);
	}
	return chips;
};

/**
 * The command that opens a route's SSH session, or null for a route with
 * none: this Mac, a WSL distro, or a phone's route to a device's network
 * access, which no SSH command reaches.
 */
export const sshCommand = (route: Route): string | null =>
	route.type === "ssh" && networkAddress(route.host) === null ? `ssh ${route.host}` : null;

/** A failed check's detail split into the finding and the reason behind it. */
export const splitDetail = (detail: string): [string, string | undefined] => {
	const at = detail.indexOf(". ");
	return at < 0 ? [detail, undefined] : [detail.slice(0, at), detail.slice(at + 2)];
};

/**
 * How long busy agents get to finish before a restart, in minutes. `maxd
 * host quiesce` gives 20 unless told otherwise.
 */
export const WIND_DOWN_MINUTES: readonly number[] = [2, 5, 10, 20, 30, 60];
export const DEFAULT_WIND_DOWN_MINUTES = 20;

/** The question before MaxHQ forgets a device you added. */
export const removeDeviceQuestion = (name: string) => ({
	title: t("Remove {{name}} and cut its link on every device?", { name }),
	detail: t(
		"Your other devices stop what {{name}} started on them. Nothing on {{name}} is deleted.",
		{ name }
	),
	action: t("Remove device"),
});
