// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A device's agent CLIs, on the device itself and in each workspace MaxHQ
// made there, as the desktop shows them: the version each has, whether a
// newer one is out, how it updates, and what you can do about it now. The
// device's page and Settings both show it. What changes the device needs
// the Mac's switch for this phone.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { CliUpdateMode, DeviceId } from "@maxhq/shared/bindings";
import {
	checkedText,
	CLI_WORDS,
	type CliRow,
	type CliStatus,
	copyLines,
	othersLabel,
	restartIdleHint,
	rollBackLabel,
	rollBackQuestion,
} from "@maxhq/shared/fleet/clis";
import { TOOL_NAME } from "@maxhq/shared/fleet/update-view";
import {
	checkClis,
	type DeviceClis,
	updateClis,
	useDeviceClis,
} from "@maxhq/shared/fleet/use-clis";
import { useNow } from "@maxhq/shared/lib/clock";
import { useAction } from "@maxhq/shared/lib/use-action";
import {
	cliModeOptions,
	hasMode,
	MAX_RESTART_IDLE_MINUTES,
	restartIdleOptions,
} from "@maxhq/shared/settings/cli-updates";
import { settingsWhy } from "@maxhq/shared/settings/device-settings";
import type { ViewState } from "@maxhq/shared/view/replica";

import { useServices } from "../../services";
import { color, font, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { confirm } from "../../ui/choose";
import { Spinner } from "../../ui/Dot";
import { Buttons, CardBody, CopyTextButton, Muted, NoteLine } from "../devices/section";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { PresetRow } from "../settings/custom-value";
import { PickRow } from "../settings/device-parts";

const TONE: Readonly<Record<CliStatus["tone"], string>> = {
	current: color.mutedForeground,
	quiet: color.mutedForeground,
	behind: color.secondaryForeground,
	busy: color.secondaryForeground,
	failed: color.errorText,
};

/** Something you seldom need to do, quieter than a button. */
const QuietLink = ({
	label,
	disabled = false,
	expanded,
	onPress,
}: {
	label: string;
	disabled?: boolean;
	/** Whether what it folds out shows, for one that folds something out. */
	expanded?: boolean;
	onPress: () => void;
}) => (
	<Pressable
		accessibilityRole="button"
		accessibilityState={{ disabled, expanded }}
		disabled={disabled}
		hitSlop={10}
		onPress={onPress}
		style={styles.link}
	>
		<Text style={[styles.linkText, disabled && styles.off]}>{label}</Text>
	</Pressable>
);

/** The copies of a CLI on the device, folded away until you ask. */
const Copies = ({ row }: { row: CliRow }) => {
	const [open, setOpen] = useState(false);
	return (
		<View style={styles.copies}>
			<QuietLink
				label={othersLabel(row)}
				expanded={open}
				onPress={() => setOpen((was) => !was)}
			/>
			{open
				? copyLines(row).map((line) => (
						<Text key={line} selectable style={styles.path}>
							{line}
						</Text>
					))
				: null}
		</View>
	);
};

/** One CLI in one place. */
const CliRowView = ({
	row,
	device,
	lets,
}: {
	row: CliRow;
	/** The device's name. */
	device: string;
	/** Whether the Mac lets this phone change the device. */
	lets: boolean;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const { busy, note, run } = useAction();
	const { status } = row;
	const command = row.newer ? row.command : null;
	const rollBack = () => {
		const { action, ...question } = rollBackQuestion(row, device);
		confirm(
			{ ...question, icon: "alert" },
			action,
			() => void run(t("Sending"), () => source.rollBackTool(row.device, row.target))
		);
	};
	return (
		<CardBody>
			<View style={styles.name}>
				<Text style={styles.title}>{row.label}</Text>
				{row.version ? <Text style={styles.version}>{row.version}</Text> : null}
			</View>
			<View style={styles.status}>
				{status.tone === "busy" ? (
					<Spinner tone={color.busy} size={10} width={1.5} />
				) : null}
				<Text style={[styles.text, { color: TONE[status.tone] }]}>
					{status.text}
					{command ? (
						<>
							. {CLI_WORDS.yourself} <Text style={styles.command}>{command}</Text>
						</>
					) : null}
				</Text>
			</View>
			{command || row.canUpdate ? (
				<Buttons>
					{command ? (
						<CopyTextButton label={CLI_WORDS.copyCommand} text={command} />
					) : null}
					{row.canUpdate ? (
						<Button
							label={t("Update")}
							hint={t("Update {{label}}", { label: row.label })}
							small
							disabled={busy || !lets}
							onPress={() =>
								void run(t("Sending"), () =>
									source.updateTools(row.device, [row.target])
								)
							}
						/>
					) : null}
				</Buttons>
			) : null}
			{row.canRollBack ? (
				<QuietLink label={rollBackLabel(row)} disabled={busy || !lets} onPress={rollBack} />
			) : null}
			{row.others.length > 0 ? <Copies row={row} /> : null}
			<NoteLine note={note} />
		</CardBody>
	);
};

/** How one of the device's CLIs updates, on the device and in its workspaces. */
const ModeRow = ({
	row,
	view,
	saver,
	lets,
}: {
	row: CliRow;
	view: ViewState;
	saver: DeviceClis;
	lets: boolean;
}) => {
	const { t } = useI18n();
	const { tool } = row.target;
	if (!row.picksMode || row.mode === null || !hasMode(tool)) return null;
	const options = cliModeOptions(view, row.device);
	return (
		<PickRow
			label={t("How {{cli}} updates", { cli: TOOL_NAME[tool] })}
			sub={options.find((option) => option.value === row.mode)?.detail ?? null}
			value={row.mode}
			options={options}
			off={!saver.clis.live || !lets}
			note={saver.noteFor(tool)}
			onPick={(mode) => saver.pickMode(tool, mode as CliUpdateMode)}
		/>
	);
};

/** When the versions were last looked up, with Check now and Update all. */
const Checks = ({ saver, lets }: { saver: DeviceClis; lets: boolean }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const now = useNow(30_000);
	const { busy, note, run } = useAction();
	const { clis } = saver;
	const checked = checkedText(clis, now);
	if (!clis.canCheck && clis.updatable.length < 2) return null;
	return (
		<CardBody>
			{checked ? <Muted>{checked}</Muted> : null}
			<Buttons>
				{clis.canCheck ? (
					<Button
						label={t("Check now")}
						small
						disabled={busy || !lets}
						onPress={() => void run(t("Sending"), () => checkClis(source, [clis]))}
					/>
				) : null}
				{clis.updatable.length > 1 ? (
					<Button
						label={t("Update all")}
						small
						disabled={busy || !lets}
						onPress={() => void run(t("Sending"), () => updateClis(source, [clis]))}
					/>
				) : null}
			</Buttons>
			<NoteLine note={note} />
		</CardBody>
	);
};

/**
 * The card of one device's CLIs, which the device's own page names for what
 * it holds and Settings, with `own` off, by the device's name.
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
	const { t } = useI18n();
	const { source } = useServices();
	const lets = useLetsPhone(device);
	const saver = useDeviceClis(source, view, device, name);
	const { rows, live, updates } = saver.clis;
	const why = settingsWhy(view, device, name, live).clis;
	return (
		<Card
			title={own ? CLI_WORDS.title : name}
			label={t("Agent CLIs on {{name}}", { name })}
			note={live ? undefined : t("Not connected")}
		>
			{rows.length === 0 ? (
				<CardBody>
					<Muted>
						{live
							? t("{{name}} reports no agent CLIs.", { name })
							: t("Connect to {{name}} to see its CLIs.", { name })}
					</Muted>
				</CardBody>
			) : (
				<>
					{rows.map((row) => (
						<CliRowView key={row.key} row={row} device={name} lets={lets} />
					))}
					{rows.map((row) => (
						<ModeRow key={row.key} row={row} view={view} saver={saver} lets={lets} />
					))}
					{updates === null ? (
						<CardBody>{why ? <Muted>{why}</Muted> : null}</CardBody>
					) : (
						<PresetRow
							label={CLI_WORDS.idle}
							sub={restartIdleHint(updates.restart_idle_minutes)}
							value={updates.restart_idle_minutes}
							options={restartIdleOptions(updates.restart_idle_minutes)}
							range={{ unit: "minutes", low: 1, high: MAX_RESTART_IDLE_MINUTES }}
							off={!live || !lets}
							note={saver.noteFor("idle")}
							onSave={saver.pickIdle}
						/>
					)}
					<Checks saver={saver} lets={lets} />
				</>
			)}
			{live && !lets && rows.length > 0 ? (
				<CardBody>
					<NeedsSwitch />
				</CardBody>
			) : null}
		</Card>
	);
};

const styles = StyleSheet.create({
	name: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 8 },
	title: { color: color.foreground, fontSize: size.small, fontWeight: "600" },
	version: { color: color.mutedForeground, fontFamily: font.mono, fontSize: size.meta },
	status: { flexDirection: "row", alignItems: "center", gap: 6 },
	text: { flexShrink: 1, fontSize: size.small },
	command: { color: color.foreground, fontFamily: font.mono },
	copies: { gap: 4 },
	link: { alignSelf: "flex-start" },
	linkText: {
		color: color.secondaryForeground,
		fontSize: size.meta,
		textDecorationLine: "underline",
	},
	off: { opacity: 0.5 },
	path: { color: color.mutedForeground, fontFamily: font.mono, fontSize: size.meta },
});
