// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When a Mac's maxd starts, on the page of a Mac set up over SSH: after
// you log in at its screen, or with the Mac. Changing it takes one command
// you run there as an admin, shown with Copy. Below it the page says what
// doesn't work before a login, and what FileVault does to a restart. A Mac
// with the MaxHQ app only says the app starts its maxd.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";

import { CopyButton } from "@/components/copy-button";
import { Row, SECONDARY, Section } from "@/settings/controls";
import type { DeviceLink, MacService } from "@maxhq/shared/bindings";
import {
	adminNote,
	beforeLogin,
	filevaultNote,
	runByItsApp,
	startCommand,
	startsText,
} from "@maxhq/shared/status/mac-service";

/** A command to run on the Mac, with what running it means and Copy. */
export const MacCommand = ({ command, note }: { command: string; note: string }) => {
	const { t } = useI18n();
	return (
		<div className="flex flex-col gap-2 border-t border-sidebar-border bg-subpanel/50 px-4 py-3">
			<span className="selectable text-xs text-muted-foreground">{note}</span>
			<div className="flex items-start gap-2">
				<code className="selectable block min-w-0 flex-1 rounded-[6px] border border-border bg-subpanel px-2.5 py-1.5 font-mono text-[11.5px] break-all whitespace-pre-wrap text-foreground">
					{command}
				</code>
				<CopyButton
					text={command}
					label={t("Copy command")}
					icon={false}
					className={SECONDARY}
				/>
			</div>
		</div>
	);
};

/** When a Mac's maxd starts, with the command that changes it. */
export const DeviceStart = ({ link, service }: { link: DeviceLink; service: MacService }) => {
	const { t } = useI18n();
	const [changing, setChanging] = useState(false);
	const { name } = link;
	const other = service.starts === "login" ? "boot" : "login";
	const filevault = filevaultNote(service, name);
	const label = t("When maxd starts on {{name}}", { name });
	if (runByItsApp(service)) {
		// This computer's own page says so under maxd.
		if (link.route.type === "local") return null;
		return (
			<Section title={t("When maxd starts")} label={label}>
				<Row
					title={t("maxd comes with the MaxHQ app")}
					sub={t(
						"The app on {{name}} starts it after you log in there, and updates it.",
						{
							name,
						}
					)}
				/>
			</Section>
		);
	}
	return (
		<Section title={t("When maxd starts")} label={label}>
			<Row
				title={
					service.starts === "login" ? t("After you log in") : t("When the Mac starts")
				}
				sub={startsText(service.starts, name)}
			>
				<button
					type="button"
					className={SECONDARY}
					aria-expanded={changing}
					onClick={() => setChanging((on) => !on)}
				>
					{other === "boot" ? t("Start with the Mac") : t("Start after a login")}
				</button>
			</Row>
			{changing ? <MacCommand command={startCommand(other)} note={adminNote(name)} /> : null}
			{changing || service.starts === "boot" ? (
				<div className="flex flex-col gap-1.5 border-t border-sidebar-border px-4 py-3 text-xs text-muted-foreground">
					<h4 className="text-[12.5px] text-foreground">{t("Before anyone logs in")}</h4>
					<ul className="selectable flex list-disc flex-col gap-1 pl-4">
						{beforeLogin().map((line) => (
							<li key={line}>{line}</li>
						))}
					</ul>
				</div>
			) : null}
			{filevault ? (
				<p className="selectable border-t border-sidebar-border px-4 py-3 text-xs text-muted-foreground">
					{filevault}
				</p>
			) : null}
		</Section>
	);
};
