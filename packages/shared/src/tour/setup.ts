// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where each agent CLI stands on a device, for someone who hasn't started
// an agent yet: ready to use, signed out, or not installed. The first
// screen lists them with a button for what's missing, and the first tour
// waits here until one is ready.

import type { Account, DeviceId, ToolInfo } from "../bindings";
import { TOOL_NAME } from "../fleet/update-view";
import { installProgress } from "../hosts/tools";
import { t } from "../i18n";
import { installed } from "../settings/accounts";
import { loggedOut } from "../settings/cli-sign-in";
import { accountName } from "../status/usage";
import { all, type ViewState } from "../view/replica";

/** The CLIs the first screen lists, in its order. */
export const SETUP_VENDORS = ["claude", "codex", "cursor"] as const;

export type SetupVendor = (typeof SETUP_VENDORS)[number];

export type SetupState = "ready" | "signed_out" | "not_installed" | "installing";

export type SetupRow = {
	readonly vendor: SetupVendor;
	readonly name: string;
	readonly state: SetupState;
	/** Who it's signed in as, how far an install is, or why it can't be used yet. */
	readonly detail: string;
	/** Whether `detail` says an install failed. */
	readonly failed: boolean;
	/** The device's own login, when it has one, signed in or not. */
	readonly account: Account | null;
};

const toolOf = (view: ViewState, device: DeviceId, vendor: SetupVendor): ToolInfo | undefined =>
	view.tables.device_tools
		.get(device)
		?.tools.find(
			(tool) =>
				tool.place.type === "host" &&
				tool.kind.type === "agent" &&
				tool.kind.tool === vendor
		);

const rowOf = (view: ViewState, device: DeviceId, vendor: SetupVendor): SetupRow => {
	const tool = toolOf(view, device, vendor);
	const account =
		all(view, "account").find(
			(one) =>
				one.device === device &&
				one.vendor === vendor &&
				(one.login ?? "config_dir") === "config_dir"
		) ?? null;
	const row = (state: SetupState, detail: string, failed = false): SetupRow => ({
		vendor,
		name: TOOL_NAME[vendor],
		state,
		detail,
		failed,
		account,
	});
	const progress = tool && installProgress(tool);
	if (progress) return row("installing", progress.text);
	// A device that hasn't told which CLIs it has yet reads by its logins.
	if (installed(view, device, vendor, true) === false) {
		return tool?.state.type === "failed"
			? row("not_installed", tool.state.reason, true)
			: row("not_installed", t("Not installed"));
	}
	if (!account || loggedOut(account)) return row("signed_out", t("Not signed in"));
	return row(
		"ready",
		account.email ? `${account.email} · ${accountName(account)}` : accountName(account)
	);
};

/** Each CLI's row on `device`, in the first screen's order. */
export const setupRows = (view: ViewState, device: DeviceId): SetupRow[] =>
	SETUP_VENDORS.map((vendor) => rowOf(view, device, vendor));

/** Whether an agent can start on `device` with one of its own logins. */
export const canStart = (view: ViewState, device: DeviceId | null): boolean =>
	device !== null && setupRows(view, device).some((row) => row.state === "ready");

/** Whether MaxHQ never ran an agent anywhere, so this is someone's first look. */
export const neverStarted = (view: ViewState): boolean =>
	all(view, "agent").every((agent) => agent.control !== "held");
