// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's agent CLIs, on the device itself and in each workspace MaxHQ
// made there: the version each has, whether a newer one is out, how it
// updates, and what you can do about it now. With every CLI on Automatic
// there's nothing to do here. The device's page and Settings both show it.

import { useState } from "react";

import { Button, buttonLook } from "@/components/ui/button";
import { useServices } from "@/app/services";
import { Spinner } from "@/agent-view/icons";
import { requestConfirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { cn } from "@/lib/utils";
import { Row, Section, StatusNote } from "@/settings/controls";
import { PresetPick } from "@/settings/preset-pick";
import { SettingPicker } from "@/settings/setting-picker";
import type { CliUpdateMode, DeviceId } from "@maxhq/shared/bindings";
import {
	checkedText,
	CLI_WORDS,
	type CliDevice,
	type CliRow,
	type CliStatus,
	copyLines,
	othersLabel,
	restartIdleHint,
	rollBackLabel,
	rollBackQuestion,
} from "@maxhq/shared/fleet/clis";
import {
	type DeviceClis,
	checkClis,
	updateClis,
	useDeviceClis,
} from "@maxhq/shared/fleet/use-clis";
import { TOOL_NAME } from "@maxhq/shared/fleet/update-view";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { type Action, useAction } from "@maxhq/shared/lib/use-action";
import { cliModeOptions, hasMode, restartIdleOptions } from "@maxhq/shared/settings/cli-updates";
import { RANGES } from "@maxhq/shared/settings/custom-number";
import { settingsWhy } from "@maxhq/shared/settings/device-settings";
import type { ViewState } from "@maxhq/shared/view/replica";

/** The element ID of a device's card, for the settings to scroll to. */
export const cliCardId = (device: DeviceId): string => `clis-${device}`;

const QUIET =
	"hit rounded-[4px] text-xs text-secondary-foreground underline decoration-muted-foreground/50 underline-offset-3 enabled:hover:text-foreground disabled:opacity-50";

const TONE: Readonly<Record<CliStatus["tone"], string>> = {
	current: "text-muted-foreground",
	quiet: "text-muted-foreground",
	behind: "text-secondary-foreground",
	busy: "text-secondary-foreground",
	failed: "text-status-error-text",
};

/** The copies of a CLI on the device, folded away until you ask. */
const Copies = ({ row }: { row: CliRow }) => {
	useI18n();
	const [open, setOpen] = useState(false);
	return (
		<>
			<button
				type="button"
				aria-expanded={open}
				className={QUIET}
				onClick={() => setOpen((was) => !was)}
			>
				{othersLabel(row)}
			</button>
			{open ? (
				<ul className="selectable basis-full font-mono text-[11.5px] break-all text-muted-foreground">
					{copyLines(row).map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			) : null}
		</>
	);
};

/** What a CLI's row says under its name: how it stands, then the less common things to do. */
const RowDetail = ({
	row,
	device,
	action,
}: {
	row: CliRow;
	/** The device's name. */
	device: string;
	action: Action;
}) => {
	useI18n();
	const services = useServices();
	const { status } = row;
	const rollBack = async () => {
		if (!(await requestConfirm(services, rollBackQuestion(row, device)))) return;
		await action.run(translate("Sending"), () =>
			services.source.rollBackTool(row.device, row.target)
		);
	};
	return (
		<span className="flex flex-col gap-1">
			<span className={cn("flex items-center gap-1.5", TONE[status.tone])}>
				{status.tone === "busy" ? <Spinner size={10} /> : null}
				<span>
					{status.text}
					{row.command && row.newer ? (
						<>
							. {CLI_WORDS.yourself}{" "}
							<code className="font-mono text-foreground">{row.command}</code>
						</>
					) : null}
				</span>
			</span>
			{row.canRollBack || row.others.length > 0 ? (
				<span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
					{row.canRollBack ? (
						<button
							type="button"
							className={QUIET}
							disabled={action.busy}
							onClick={() => void rollBack()}
						>
							{rollBackLabel(row)}
						</button>
					) : null}
					{row.others.length > 0 ? <Copies row={row} /> : null}
				</span>
			) : null}
		</span>
	);
};

/** One CLI in one place, with how it updates and Update while a newer one is out. */
const CliRowView = ({
	row,
	device,
	view,
	saver,
}: {
	row: CliRow;
	/** The device's name. */
	device: string;
	view: ViewState;
	saver: Pick<DeviceClis, "clis" | "pickMode" | "noteFor">;
}) => {
	useI18n();
	const { source } = useServices();
	const action = useAction();
	const { tool } = row.target;
	return (
		<Row
			title={
				<span className="flex flex-wrap items-baseline gap-x-2">
					<span>{row.label}</span>
					{row.version ? (
						<span className="selectable font-mono text-[11.5px] text-muted-foreground">
							{row.version}
						</span>
					) : null}
				</span>
			}
			sub={<RowDetail row={row} device={device} action={action} />}
			note={action.note ?? (hasMode(tool) && row.picksMode ? saver.noteFor(tool) : null)}
		>
			{row.command && row.newer ? (
				<CopyButton
					text={row.command}
					label={CLI_WORDS.copyCommand}
					icon={false}
					className={buttonLook()}
				/>
			) : null}
			{row.canUpdate ? (
				<Button
					aria-label={translate("Update {{label}}", { label: row.label })}
					disabled={action.busy}
					onClick={() =>
						void action.run(translate("Sending"), () =>
							source.updateTools(row.device, [row.target])
						)
					}
				>
					{translate("Update")}
				</Button>
			) : null}
			{row.picksMode && row.mode !== null && hasMode(tool) ? (
				<SettingPicker<CliUpdateMode>
					label={translate("How {{cli}} updates on {{device}}", {
						cli: TOOL_NAME[tool],
						device,
					})}
					value={row.mode}
					options={cliModeOptions(view, row.device)}
					onChange={(mode) => saver.pickMode(tool, mode)}
					disabled={!saver.clis.live}
					wrapDetails
					className="w-[116px]"
				/>
			) : null}
		</Row>
	);
};

/** The idle time after which an agent on an old CLI moves to the new one. */
const IdleRow = ({ saver, why }: { saver: DeviceClis; why: string | null }) => {
	useI18n();
	const idle = saver.clis.updates?.restart_idle_minutes ?? null;
	return (
		<Row
			title={CLI_WORDS.idle}
			sub={idle === null ? why : (why ?? restartIdleHint(idle))}
			note={saver.noteFor("idle")}
		>
			{idle === null ? null : (
				<PresetPick
					label={CLI_WORDS.idleTime}
					value={idle}
					options={restartIdleOptions(idle)}
					range={RANGES.restartIdle}
					onPick={saver.pickIdle}
					disabled={why !== null}
				/>
			)}
		</Row>
	);
};

/** When the versions were last looked up, with Check now and Update all on a device's own page. */
const Header = ({ clis, own }: { clis: CliDevice; own: boolean }) => {
	useI18n();
	const { source } = useServices();
	const now = useNow(30_000);
	const action = useAction();
	return (
		<span className="flex items-center gap-2.5">
			{action.note ? <StatusNote note={action.note} /> : checkedText(clis, now)}
			{own && clis.canCheck ? (
				<button
					type="button"
					className={QUIET}
					disabled={action.busy}
					onClick={() =>
						void action.run(translate("Sending"), () => checkClis(source, [clis]))
					}
				>
					{translate("Check now")}
				</button>
			) : null}
			{own && clis.updatable.length > 1 ? (
				<button
					type="button"
					className={QUIET}
					disabled={action.busy}
					onClick={() =>
						void action.run(translate("Sending"), () => updateClis(source, [clis]))
					}
				>
					{translate("Update all")}
				</button>
			) : null}
		</span>
	);
};

/**
 * The card of one device's CLIs. The device's own page names the card for
 * what it holds and has its Check now and Update all. Settings lists the
 * devices, so there the card goes by the device's name and `own` is off.
 */
export const DeviceCliCard = ({
	device,
	name,
	view,
	own = false,
}: {
	device: DeviceId;
	name: string;
	view: ViewState;
	/** Whether it's on the device's own page. */
	own?: boolean;
}) => {
	useI18n();
	const { source } = useServices();
	const saver = useDeviceClis(source, view, device, name);
	const { rows, live } = saver.clis;
	return (
		<Section
			id={cliCardId(device)}
			title={own ? CLI_WORDS.title : name}
			label={translate("Agent CLIs on {{name}}", { name })}
			hint={live ? <Header clis={saver.clis} own={own} /> : translate("Not connected")}
		>
			{rows.length === 0 ? (
				<p className="px-4 py-3 text-xs text-muted-foreground">
					{live
						? translate("{{name}} reports no agent CLIs.", { name })
						: translate("Connect to {{name}} to see its CLIs.", { name })}
				</p>
			) : (
				<>
					{rows.map((row) => (
						<CliRowView
							key={row.key}
							row={row}
							device={name}
							view={view}
							saver={saver}
						/>
					))}
					<IdleRow saver={saver} why={settingsWhy(view, device, name, live).clis} />
				</>
			)}
		</Section>
	);
};
