// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The sheet a commit is written in: the message with its buttons under it,
// above the keyboard, then every file that isn't committed, each with a
// tick. A file in conflict can't be ticked, and says why. Commit closes the
// sheet, and the bar under the list shows how the command goes. The message
// and the ticks stay until a commit goes through.

import { useI18n } from "@maxhq/shared/i18n";

import { memo, useCallback, useMemo, useState } from "react";
import {
	FlatList,
	type ListRenderItem,
	Modal,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import type { AgentId, ChangedFile, Changes } from "@maxhq/shared/bindings";
import { commitForm, commitSteps } from "@maxhq/shared/changes/git-form";
import type { GitRunner } from "@maxhq/shared/changes/git-state";
import { draftOf, leftOf } from "@maxhq/shared/changes/git-work";
import type { ChangesReader } from "@maxhq/shared/changes/reader";

import { useServices } from "../../services";
import { color, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { CheckBox } from "../../ui/CheckBox";
import { Input } from "../../ui/Field";
import { Header } from "../../ui/Header";
import { NeedsSwitch } from "../phone/everything";
import { FileChange, FileName } from "./FileWords";
import { gitWorkIn, whenPushAgreed } from "./git";
import { InPlace, Note, ReadError } from "./InPlace";

const TickRow = memo(
	({
		file,
		ticked,
		onTick,
	}: {
		file: ChangedFile;
		ticked: boolean;
		onTick: (path: string, on: boolean) => void;
	}) => {
		const { t } = useI18n();
		return (
			<Pressable
				accessibilityRole="checkbox"
				accessibilityLabel={t("Commit {{path}}", { path: file.path })}
				accessibilityHint={file.conflict ? t("Resolve its conflict first") : undefined}
				accessibilityState={{ checked: ticked, disabled: file.conflict }}
				disabled={file.conflict}
				onPress={() => onTick(file.path, !ticked)}
				style={({ pressed }) => [styles.row, pressed && styles.pressed]}
			>
				<View style={file.conflict && styles.off}>
					<CheckBox checked={ticked} />
				</View>
				<FileName
					file={file}
					note={file.conflict ? t("Resolve its conflict first") : undefined}
				/>
				<FileChange file={file} />
			</Pressable>
		);
	}
);
TickRow.displayName = "CommitTickRow";

const Form = ({
	agent,
	changes,
	runner,
	lets,
	onClose,
}: {
	agent: AgentId;
	changes: Changes;
	runner: Extract<GitRunner, { agent: AgentId }>;
	lets: boolean;
	onClose: () => void;
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const work = gitWorkIn(useServices());
	const { message } = useStore(work.store, (s) => draftOf(s, agent));
	const left = useStore(work.store, (s) => leftOf(s, agent));
	const [failure, setFailure] = useState<string | null>(null);
	const form = useMemo(() => commitForm(changes, left, message), [changes, left, message]);
	const { able, picked, conflicts, after } = form;
	const all = able.length > 0 && picked.size === able.length;
	const ready = form.ready && lets;

	const commit = (push: boolean) => {
		const { steps, failure } = commitSteps(runner, changes, form, message, push);
		setFailure(failure ?? null);
		if (!steps) return;
		const go = () => {
			onClose();
			work.run(agent, runner.agent, steps);
		};
		if (push && after.kind === "ready") whenPushAgreed(after, go);
		else go();
	};
	const onTick = useCallback(
		(path: string, on: boolean) => work.tick(agent, [path], on),
		[agent, work]
	);
	const renderItem = useCallback<ListRenderItem<ChangedFile>>(
		({ item }) => (
			<TickRow file={item} ticked={!item.conflict && !left.has(item.path)} onTick={onTick} />
		),
		[left, onTick]
	);
	const rest = changes.files_total - changes.files.length;

	return (
		<>
			<View style={styles.top}>
				<Input
					multiline
					autoFocus={message === ""}
					value={message}
					onChangeText={(text) => work.setMessage(agent, text)}
					placeholder={t("Commit message")}
					accessibilityLabel={t("Commit message")}
					style={styles.message}
				/>
				<View style={styles.buttons}>
					{after.kind === "ready" ? (
						<Button
							label={t("Commit and push")}
							// Its words are longer, in some languages by half.
							grow={1.6}
							disabled={!ready}
							onPress={() => commit(true)}
						/>
					) : null}
					<Button
						label={t("Commit")}
						tone="primary"
						grow={1}
						disabled={!ready}
						onPress={() => commit(false)}
					/>
				</View>
				{failure ? (
					<Text accessibilityRole="alert" style={styles.failure}>
						{failure}
					</Text>
				) : null}
				{lets ? (
					<Text style={styles.note}>{t("Runs the repository's commit hooks")}</Text>
				) : (
					<NeedsSwitch />
				)}
				{conflicts > 0 ? (
					<Text style={styles.note}>
						{t(
							"A file in conflict can't be committed. During a merge, git commits nothing until every conflict is resolved."
						)}
					</Text>
				) : null}
			</View>
			<FlatList
				style={styles.list}
				data={changes.files}
				extraData={left}
				keyExtractor={(file) => file.path}
				renderItem={renderItem}
				initialNumToRender={16}
				keyboardShouldPersistTaps="handled"
				keyboardDismissMode="on-drag"
				contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
				ListHeaderComponent={
					<Pressable
						accessibilityRole="checkbox"
						accessibilityLabel={t("Every file")}
						accessibilityState={{ checked: all, disabled: able.length === 0 }}
						disabled={able.length === 0}
						onPress={() =>
							work.tick(
								agent,
								able.map(({ path }) => path),
								!all
							)
						}
						style={({ pressed }) => [styles.row, pressed && styles.pressed]}
					>
						<CheckBox checked={all} />
						<Text style={styles.count}>
							{t("{{picked, number}} of {{total, number}} files", {
								picked: picked.size,
								total: changes.files.length,
							})}
						</Text>
					</Pressable>
				}
				ListFooterComponent={
					rest > 0 ? (
						<Text style={styles.rest}>
							{t("The first {{count, number}} of {{total, number}} changed files.", {
								count: changes.files.length,
								total: changes.files_total,
							})}
						</Text>
					) : undefined
				}
			/>
		</>
	);
};

/** The form, or why there's none: the files are being read, or nothing waits. */
const Body = ({
	agent,
	reader,
	runner,
	lets,
	onClose,
}: {
	agent: AgentId;
	reader: ChangesReader;
	runner: GitRunner;
	lets: boolean;
	onClose: () => void;
}) => {
	const { t } = useI18n();
	const shown = useStore(reader.store, (s) => s.shown);
	// The list may still be the branch's, which a commit doesn't take.
	const loose = useStore(reader.store, (s) => s.shownOf?.kind === "uncommitted");
	if (runner.blocked !== undefined) return <Note text={runner.blocked} />;
	if (shown?.kind === "files" && loose && shown.changes.files.length > 0)
		return (
			<Form
				agent={agent}
				changes={shown.changes}
				runner={runner}
				lets={lets}
				onClose={onClose}
			/>
		);
	return (
		<>
			<ReadError reader={reader} />
			{shown?.kind === "files" && !loose ? (
				<Note text={t("Reading the changes…")} />
			) : (
				<InPlace agent={agent} reader={reader} />
			)}
		</>
	);
};

/** The sheet a commit is written in, while `open`. */
export const CommitSheet = ({
	open,
	onClose,
	...body
}: {
	agent: AgentId;
	reader: ChangesReader;
	runner: GitRunner;
	/** Whether the device takes commands from this phone. */
	lets: boolean;
	open: boolean;
	onClose: () => void;
}) => {
	const { t } = useI18n();
	return (
		<Modal
			visible={open}
			animationType="slide"
			presentationStyle="pageSheet"
			onRequestClose={onClose}
		>
			<View style={styles.screen}>
				<Header
					title={t("Commit")}
					sheet
					back={{ label: t("Close"), onPress: onClose, close: true }}
				/>
				<Body {...body} onClose={onClose} />
			</View>
		</Modal>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	top: {
		gap: 10,
		padding: 14,
		borderBottomColor: color.border,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	message: { minHeight: 88, maxHeight: 150, textAlignVertical: "top" },
	buttons: { flexDirection: "row", gap: 10 },
	note: { color: color.mutedForeground, fontSize: size.meta },
	failure: { color: color.errorText, fontSize: size.small },
	list: { flex: 1 },
	row: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingHorizontal: 14,
		paddingVertical: 8,
		borderBottomColor: color.rowDivider,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	pressed: { backgroundColor: color.accent },
	off: { opacity: 0.4 },
	count: { flex: 1, color: color.foreground, fontSize: size.small, fontWeight: "500" },
	rest: { color: color.mutedForeground, fontSize: size.meta, padding: 14 },
});
