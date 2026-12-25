// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Terminals and Claude setup-tokens cards of a device's tab.

import { useServices } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { Switch } from "@/components/ui/switch";

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { wordingFor } from "@maxhq/shared/lib/os";
import { knowsSetupTokens, setupTokenQuestion } from "@maxhq/shared/settings/setup-tokens";
import { knowsShellIntegration } from "@maxhq/shared/settings/shell-integration";

import { Row, Section } from "../controls";
import { deviceCardId } from "../store";
import { WindowsShellRow } from "../windows-shell";
import type { DeviceCardProps } from "./card";

/** How terminals on the device start. */
export const TerminalsCard = ({ device, name, os, view, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	// The words name this device's system, not the app's.
	const wording = { context: wordingFor(os) };
	return (
		<Section
			title={translate("Terminals")}
			id={deviceCardId("terminals")}
			label={translate("Terminals on {{name}}", { name: name })}
			hint={translate("Shell integration on by default")}
		>
			<Row
				title={translate("Shell integration")}
				sub={
					why.shell.reason ??
					translate(
						"MaxHQ adds hooks to zsh, bash and fish so it can tell commands apart. Off starts shells exactly as your startup files say. Applies to terminals opened after the change.",
						wording
					)
				}
				note={noteFor("shell_integration")}
			>
				<Switch
					aria-label={translate("Shell integration")}
					checked={knowsShellIntegration(view, device) && shown.shell_integration}
					disabled={why.shell.off}
					onCheckedChange={(on) =>
						void save("shell_integration", { shell_integration: on })
					}
				/>
			</Row>
			<WindowsShellRow
				view={view}
				device={device}
				why={why.offline}
				value={shown.windows_shell}
				note={noteFor("windows_shell")}
				onSave={(shell) => void save("windows_shell", { windows_shell: shell })}
			/>
		</Section>
	);
};

/** Whether the device takes Claude setup-tokens. Turning it on says what that means first. */
export const SetupTokensCard = ({ device, name, view, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	const services = useServices();
	const takeTokens = async (on: boolean) => {
		if (on && !(await requestConfirm(services, setupTokenQuestion(name)))) return;
		await save("claude_setup_token", { claude_setup_token: on });
	};
	return (
		<Section
			title={translate("Claude setup-tokens")}
			id={deviceCardId("setup-tokens")}
			label={translate("Claude setup-tokens for {{name}}", { name: name })}
			hint={translate("Off by default. For personal use")}
		>
			<Row
				title={translate("Take setup-tokens")}
				sub={
					why.tokens.reason ??
					translate(
						"Stores the Claude setup-token you send here and gives it to Claude Code agents when they start. Without it, sign in with claude on this device."
					)
				}
				note={noteFor("claude_setup_token")}
			>
				<Switch
					aria-label={translate("Take setup-tokens")}
					checked={knowsSetupTokens(view, device) ? shown.claude_setup_token : true}
					disabled={why.tokens.off}
					onCheckedChange={(on) => void takeTokens(on)}
				/>
			</Row>
		</Section>
	);
};
