// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The commands you ran with `!`, one row each as the agent's own steps have:
// whether it runs, waits for you or how it ended, with its output once it
// ended. One that ran on its own is one row. The ones in the agent's shell
// between two of your messages come as one item, so they show as a row each
// with a line under them that says whether they went with your message.
// What you typed by hand in that shell says so, and a longer run of it folds
// into one row. A command the agent may read says when the agent waits on it,
// and has a button that keeps it private or shares it again.

import { useI18n } from "@maxhq/shared/i18n";

import { type ReactNode, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useFold } from "@maxhq/shared/agent-view/find-context";
import type { DeviceId, ItemId, SessionBlock, Timestamp } from "@maxhq/shared/bindings";
import {
	awaitedLabel,
	cardSwitches,
	runSwitches,
	shareCommand,
	supportsFollowing,
} from "@maxhq/shared/terminal/follow";
import { handoffPhoneText } from "@maxhq/shared/terminal/handoff";
import { runStatus, type UserRunItem } from "@maxhq/shared/terminal/output";
import { type RunLook, runLook } from "@maxhq/shared/terminal/run-look";
import { terminalById } from "@maxhq/shared/terminal/select";
import {
	blockRunning,
	blockTyped,
	cardRows,
	cardState,
	type UserSessionItem,
} from "@maxhq/shared/terminal/session";
import { homeShort } from "@maxhq/shared/terminal/shell";

import { useServices, useView } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Terminal } from "../../ui/glyphs";
import { computerWordingNow } from "../macs/wording";
import { useLetsPhone } from "../phone/everything";
import { useFeed } from "./feed-context";
import { Output, Target, ToolRow } from "./ToolRows";

/**
 * Under a command your message took along: that the agent waits on it, and a
 * button that keeps it private or shares it again, when its device takes
 * that from this phone.
 */
const RunFollow = ({
	item,
	device,
	command,
	awaited,
	switches,
}: {
	item: ItemId;
	device: DeviceId;
	/** The command: a block of a card, or 0 for one that ran on its own. */
	command: Pick<SessionBlock, "id" | "private">;
	/** Whether the agent waits for it to end. */
	awaited: boolean;
	/** Whether it can be shared or kept private now, for a device whose agents can follow it or not. */
	switches: (follows: boolean) => boolean;
}) => {
	const { t } = useI18n();
	const { agent } = useFeed();
	const { source } = useServices();
	const follows = useView((s) => supportsFollowing(s.view, device));
	const lets = useLetsPhone(device);
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const shown = lets && switches(follows);
	if (!awaited && !shown) return null;

	const toggle = async () => {
		setBusy(true);
		setFailure(await shareCommand(source, agent, item, command));
		setBusy(false);
	};
	return (
		<View style={styles.follow}>
			{awaited ? <Text style={styles.note}>{awaitedLabel()}</Text> : null}
			{shown ? (
				<Button
					label={command.private ? t("Share with the agent") : t("Keep private")}
					small
					disabled={busy}
					onPress={() => void toggle()}
				/>
			) : null}
			{failure !== null ? (
				<Text style={styles.failed} accessibilityRole="alert">
					{failure}
				</Text>
			) : null}
		</View>
	);
};

/**
 * A command's row, which opens to its output once it ended, with `children`
 * under it while it runs or is open. A program that takes the whole screen,
 * or reads keys one at a time, says to open it on the Mac, since the phone
 * has no keys to give it.
 */
const RunRow = ({
	id,
	item,
	verb,
	command,
	hidden = false,
	look,
	since,
	output,
	truncated,
	opened,
	children,
}: {
	id: string;
	/** The item that holds the command, for find. */
	item: ItemId;
	verb: string;
	command: string;
	/** Whether the row says it's private. */
	hidden?: boolean;
	look: RunLook;
	since: Timestamp | null;
	output: string;
	truncated: boolean;
	/** Whether its output shows at first, once it ended. */
	opened?: boolean;
	children: ReactNode;
}) => {
	const { t } = useI18n();
	const [open, setOpen] = useFold(`open:${id}`, item, opened);
	const ended = look.state === "ended";
	return (
		<View style={styles.step}>
			<ToolRow
				icon={Terminal}
				verb={verb}
				target={
					<>
						<Target>{command.split("\n")[0] ?? ""}</Target>
						{hidden ? <Text style={styles.hidden}>{t("Private")}</Text> : null}
					</>
				}
				meta={
					look.state === "handoff" ? (
						handoffPhoneText(look.handoff, computerWordingNow())
					) : look.state === "waiting" ? (
						t("Waiting for you")
					) : look.state === "ended" ? (
						<Text style={look.failed ? styles.failed : undefined}>{look.text}</Text>
					) : null
				}
				since={since}
				running={look.state === "running"}
				open={ended ? open : undefined}
				onToggle={() => setOpen(!open)}
			>
				<Output id={id} item={item} command={command} text={output} truncated={truncated} />
			</ToolRow>
			{!ended || open ? children : null}
		</View>
	);
};

/** A command that ran on its own. */
export const UserRunRow = ({
	item,
	opened,
}: {
	item: UserRunItem;
	/** Whether its output shows at first, once it ended. */
	opened?: boolean;
}) => {
	const { t } = useI18n();
	const terminal = useView((s) => terminalById(s.view, item.terminal));
	const look = runLook(runStatus(terminal, item) ?? item.process, item.duration_ms, terminal);
	return (
		<RunRow
			id={item.id}
			item={item.id}
			verb={t("You ran")}
			command={item.command}
			look={look}
			since={terminal?.started_at ?? item.started_at}
			output={item.output}
			truncated={item.output_truncated}
			opened={opened}
		>
			<RunFollow
				item={item.id}
				device={item.device}
				command={{ id: 0, private: item.private }}
				awaited={look.state !== "ended" && item.awaited === true}
				switches={(follows) => runSwitches(item, follows)}
			/>
		</RunRow>
	);
};

/** One command in the agent's shell, with the folder it moved the shell to under it. */
const BlockRow = ({
	item,
	block,
	typed = false,
}: {
	item: UserSessionItem;
	block: SessionBlock;
	/** Whether a line says you typed it there by hand. */
	typed?: boolean;
}) => {
	const { t } = useI18n();
	const { readOnly } = useFeed();
	const terminal = useView((s) => terminalById(s.view, item.terminal));
	const look = runLook(block.process, block.duration_ms, terminal);
	const folder = block.cwd_after !== block.cwd ? block.cwd_after : null;
	const notes = [
		...(typed ? [t("typed in the terminal")] : []),
		...(folder !== null ? [t("now in {{folder}}", { folder: homeShort(folder) })] : []),
	];
	return (
		<View style={styles.step}>
			<RunRow
				id={`${item.id}:${block.id}`}
				item={item.id}
				verb={t("You ran")}
				command={block.command}
				hidden={block.private}
				look={look}
				since={block.started_at}
				output={block.output}
				truncated={block.output_truncated}
			>
				<RunFollow
					item={item.id}
					device={item.device}
					command={block}
					awaited={look.state !== "ended" && block.awaited === true}
					switches={(follows) => !readOnly && cardSwitches(item, follows)}
				/>
			</RunRow>
			{notes.length > 0 ? (
				<Text style={[styles.note, styles.under]}>{notes.join(" · ")}</Text>
			) : null}
		</View>
	);
};

/** A run of commands you typed by hand in the agent's shell, folded into one row that opens to them. */
const TypedRow = ({ item, blocks }: { item: UserSessionItem; blocks: readonly SessionBlock[] }) => {
	const { t } = useI18n();
	const [open, setOpen] = useFold(`typed:${item.id}:${blocks[0]?.id}`, item.id);
	const shared = blocks.filter((block) => !block.private).length;
	return (
		<ToolRow
			icon={Terminal}
			verb={t("{{count, number}} commands typed in the terminal", { count: blocks.length })}
			meta={
				shared > 0
					? t("{{shared}} of {{total}} shared", { shared, total: blocks.length })
					: t("Private")
			}
			running={blocks.some(blockRunning)}
			open={open}
			onToggle={() => setOpen(!open)}
		>
			<View style={styles.typed}>
				{blocks.map((block) => (
					<BlockRow key={block.id} item={item} block={block} />
				))}
			</View>
		</ToolRow>
	);
};

/**
 * The commands you ran in the agent's shell between two of your messages. A
 * message from the phone never takes them along, so until one closes the
 * card its last line says they aren't in your next message.
 */
export const UserSessionRows = ({ item }: { item: UserSessionItem }) => {
	const { t } = useI18n();
	const state = cardState(item);
	return (
		<View style={styles.rows}>
			{cardRows(item.blocks).map((row) =>
				row.kind === "typed" ? (
					<TypedRow key={`typed-${row.index}`} item={item} blocks={row.blocks} />
				) : (
					<BlockRow
						key={row.block.id}
						item={item}
						block={row.block}
						typed={blockTyped(row.block)}
					/>
				)
			)}
			<Text style={[styles.note, styles.under]}>
				{state === "open"
					? t("Not in your next message")
					: state === "sent"
						? t("Sent with your message")
						: t("Not sent")}
			</Text>
		</View>
	);
};

const styles = StyleSheet.create({
	rows: { gap: 1 },
	step: { gap: 4 },
	follow: { marginLeft: 28, alignItems: "flex-start", gap: 6 },
	note: { color: color.mutedForeground, fontSize: size.tiny },
	under: { marginLeft: 28 },
	hidden: { flexShrink: 0, color: color.mutedForeground, fontSize: size.tiny },
	failed: { color: color.errorText },
	typed: { marginLeft: 14, gap: 1 },
});
