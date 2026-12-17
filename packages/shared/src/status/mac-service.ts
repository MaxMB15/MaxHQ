// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When a Mac's maxd starts, for a Mac set up over SSH with no app on it:
// after you log in at its screen, or with the Mac. Either change takes one
// command you run there as an admin, and its text comes from the bindings,
// so nothing a device says ends up in a command you paste. A Mac that runs
// the MaxHQ app has the app's maxd, which the app starts and updates.

import { MAC_START_COMMANDS, MAC_UNINSTALL_COMMANDS } from "../bindings";
import type { DeviceId, MacService, MacStart } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

/** The first macOS whose disk you can unlock over SSH. */
const SSH_UNLOCK_SINCE = 26;

const at = (commands: readonly string[], starts: MacStart): string =>
	commands[starts === "login" ? 0 : 1]!;

/** The service that runs a Mac's maxd, or null off a Mac and from an older maxd. */
export const macServiceOf = (view: ViewState, device: DeviceId): MacService | null =>
	view.tables.device.get(device)?.mac_service ?? null;

/** Whether a device is a Mac whose maxd its own MaxHQ app starts and updates. */
export const runByItsApp = (service: MacService | null | undefined): boolean =>
	service?.desktop === true;

/** Whether a device is a Mac set up as a server, with no MaxHQ app on it. */
export const isMacServer = (service: MacService | null | undefined): boolean =>
	service?.desktop === false;

/** The command that has a Mac's maxd start at `starts`. */
export const startCommand = (starts: MacStart): string => at(MAC_START_COMMANDS, starts);

/** The command that takes maxd off a Mac where it starts at `starts`. */
export const macUninstallCommand = (starts: MacStart): string => at(MAC_UNINSTALL_COMMANDS, starts);

/** What running a start command on `name` means, beside the command. */
export const adminNote = (name: string): string =>
	t(
		"Run it on {{name}}. It runs maxd there once as an admin, so sudo asks for a password, which MaxHQ never sees.",
		{ name }
	);

/** When maxd starts on `name` now. */
export const startsText = (starts: MacStart, name: string): string =>
	starts === "login"
		? t("maxd starts once you log in at {{name}}'s screen, and stops when you log out.", {
				name,
			})
		: t("maxd starts with {{name}}, before anyone logs in.", { name });

/**
 * What doesn't work before anyone logs in at a Mac's screen, as Apple says.
 * The last line names what nobody has tried yet.
 */
export const beforeLogin = (): readonly string[] => [
	t(
		"macOS keeps the login keychain locked, where Claude Code and Cursor keep their logins. Have Claude use a setup-token instead, under Claude setup-tokens in this device's settings."
	),
	t("Nothing can show on the screen, so nobody can answer when macOS asks about a folder."),
	t(
		"Not tested yet: Claude with a setup-token, Codex logins, Simulators, VMs and keeping the Mac awake."
	),
];

/** What FileVault means for a restart of `name`, or null while it's off or unknown. */
export const filevaultNote = (service: MacService, name: string): string | null => {
	if (service.filevault !== true) return null;
	return (service.macos ?? 0) >= SSH_UNLOCK_SINCE
		? t(
				"FileVault is on, so after a restart nothing starts on {{name}} until someone unlocks its disk with a password, at its screen or over SSH.",
				{ name }
			)
		: t(
				"FileVault is on, so after a restart nothing starts on {{name}} until someone unlocks its disk with a password at its screen.",
				{ name }
			);
};
