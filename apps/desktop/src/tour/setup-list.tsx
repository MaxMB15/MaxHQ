// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent CLIs on this computer for someone who hasn't started an agent
// yet: which are ready, and a button for what's missing. Install runs the
// vendor's own installer, and Sign in the CLI's own sign-in, as they do
// everywhere else in the app.

import { CircleCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { cn } from "@/lib/utils";
import { openCliSignIn } from "@/settings/cli-sign-in";
import { SECONDARY } from "@/settings/controls";
import { openSettings } from "@/settings/store";
import type { DeviceId } from "@maxhq/shared/bindings";
import { failureOf } from "@maxhq/shared/data/failure";
import { useI18n } from "@maxhq/shared/i18n";
import { type SetupRow, setupRows, type SetupVendor } from "@maxhq/shared/tour/setup";

import { tourMark } from "./mark";

const Line = ({ device, row }: { device: DeviceId; row: SetupRow }) => {
	const { t } = useI18n();
	const services = useServices();
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const install = async () => {
		setBusy(true);
		setFailure(null);
		try {
			setFailure(
				failureOf(
					await services.source.installTool(
						device,
						{ type: "host" },
						{ type: "agent", tool: row.vendor }
					)
				)
			);
		} catch (error) {
			console.warn("Couldn't install the CLI", error);
			setFailure(t("Couldn't reach it. Try again."));
		} finally {
			setBusy(false);
		}
	};
	const signIn = () =>
		row.account
			? openCliSignIn(services, row.account.id)
			: openSettings(services, { kind: "login", login: row.vendor, device });
	const bad = failure !== null || row.failed;
	return (
		<li className="flex min-h-[46px] items-center gap-3 border-t border-row-divider px-3.5 py-1.5 first:border-t-0">
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="text-[12.5px] font-[600] text-foreground">{row.name}</span>
				<span
					role={bad ? "alert" : undefined}
					className={cn(
						"selectable text-[11.5px]",
						bad ? "text-status-error-text" : "truncate text-muted-foreground"
					)}
				>
					{failure ?? row.detail}
				</span>
			</span>
			{row.state === "ready" ? (
				<span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-status-ready-text">
					<CircleCheck aria-hidden size={13} strokeWidth={2.2} />
					{t("Ready")}
				</span>
			) : row.state === "installing" ? null : (
				<button
					type="button"
					className={cn(SECONDARY, "h-7 px-2.5")}
					disabled={busy}
					aria-label={
						row.state === "signed_out"
							? t("Sign in to {{name}}", { name: row.name })
							: t("Install {{name}}", { name: row.name })
					}
					onClick={row.state === "signed_out" ? signIn : () => void install()}
				>
					{row.state === "signed_out" ? t("Sign in") : t("Install")}
				</button>
			)}
		</li>
	);
};

/** Each agent CLI on `device`, with Install or Sign in where it needs one. */
export const SetupList = ({ device }: { device: DeviceId }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const rows = setupRows(useSteadyView(), device);
	// The device looks at its logins every few minutes. One whose CLI just
	// came in is looked at right away.
	const installing = rows
		.filter((row) => row.state === "installing")
		.map((row) => row.vendor)
		.join(" ");
	const before = useRef<string>("");
	useEffect(() => {
		const came = before.current
			.split(" ")
			.filter((vendor) => vendor !== "" && !installing.split(" ").includes(vendor));
		before.current = installing;
		if (came.length > 0) void source.refreshUsage(null);
	}, [installing, source]);
	return (
		<ul
			{...tourMark("agent-setup")}
			aria-label={t("Agents on this computer")}
			className="overflow-hidden rounded-[11px] border border-border bg-card"
		>
			{rows.map((row) => (
				<Line key={row.vendor satisfies SetupVendor} device={device} row={row} />
			))}
		</ul>
	);
};
