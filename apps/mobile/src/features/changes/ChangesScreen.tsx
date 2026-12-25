// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an agent's git checkout holds that isn't committed, or what its
// branch adds to the branch it left, as the desktop's Changes pane shows
// it. The top says which branch, what it's compared with, how much changed
// and where the branch stands. Below are the files, each opening its diff
// and ticked once you've viewed it there,
// the next step for the work, such as Commit, and the comments waiting to
// go in a message. Pulling down reads again.

import { formatNumber, useI18n } from "@maxhq/shared/i18n";

import { memo, useCallback, useEffect, useMemo } from "react";
import { FlatList, type ListRenderItem, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";

import type { AgentId, ChangedFile, Changes } from "@maxhq/shared/bindings";
import { commentsOf } from "@maxhq/shared/changes/comments";
import {
	comparedWith,
	filesText,
	headText,
	pickedBase,
	standing,
} from "@maxhq/shared/changes/look";
import { type ChangesReader, sameOf } from "@maxhq/shared/changes/reader";
import { isViewed, viewedOf } from "@maxhq/shared/changes/viewed";

import type { ScreenProps } from "../../navigation";
import { useView } from "../../services";
import { color, font, size, TOUCH } from "../../theme";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Check, ChevronDown, GitBranch, MessageSquare } from "../../ui/glyphs";
import { Header } from "../../ui/Header";
import { Chevron } from "../../ui/Icon";
import { usePullToRefresh } from "../../ui/Refresh";
import { PullSize } from "../pulls/look";
import { Tabs } from "../pulls/Tabs";
import { CommentsBar } from "./CommentsBar";
import { FileChange, FileName } from "./FileWords";
import { GitBar } from "./GitBar";
import { InPlace, ReadError } from "./InPlace";
import { changesComments, changesViewed } from "./kept";
import { pickBranch } from "./pick-branch";
import { readAgain } from "./read";
import { useAgentChanges, useReadsChanges } from "./use-changes";

/** The branch, what it's compared with, how much changed and where it stands. */
const Summary = ({
	changes,
	reader,
	seen,
}: {
	changes: Changes;
	reader: ChangesReader;
	/** How many of the files you've viewed. */
	seen: number;
}) => {
	const { t } = useI18n();
	const of = useStore(reader.store, (s) => s.shownOf ?? s.of);
	const stands = standing(changes);
	return (
		<View style={styles.summary}>
			<View style={styles.line}>
				<GitBranch size={14} strokeWidth={2} color={color.mutedForeground} />
				<Text selectable numberOfLines={1} ellipsizeMode="middle" style={styles.branch}>
					{headText(changes)}
				</Text>
			</View>
			<Text style={styles.quiet}>
				{[comparedWith(of, changes.base), ...(stands ? [stands] : [])].join(" · ")}
			</Text>
			{changes.files_total > 0 ? (
				<View style={styles.line}>
					<Text style={styles.total}>{filesText(changes.files_total)}</Text>
					<PullSize pull={changes} />
					{seen > 0 ? (
						<Text style={styles.quiet}>
							{t("{{seen, number}} of {{total, number}} viewed", {
								seen,
								total: changes.files.length,
							})}
						</Text>
					) : null}
				</View>
			) : null}
		</View>
	);
};

/** The switch between the two comparisons, and the branch to compare with. */
const Comparison = ({ reader, changes }: { reader: ChangesReader; changes: Changes | null }) => {
	const { t } = useI18n();
	const of = useStore(reader.store, (s) => s.of);
	const bases = changes?.bases ?? [];
	const base = pickedBase(of, changes);
	const pickBase = () =>
		pickBranch(t("Compare with"), bases, base, (name) =>
			reader.compare({ kind: "branch", base: name })
		);
	return (
		<View style={styles.comparison}>
			<Tabs
				tabs={[
					{ value: "uncommitted", label: t("Not committed") },
					{ value: "branch", label: t("Branch") },
				]}
				value={of.kind}
				onChange={(kind) => {
					if (kind === of.kind) return;
					reader.compare(
						kind === "branch" ? { kind, base: null } : { kind: "uncommitted" }
					);
				}}
			/>
			{base !== null && bases.length > 0 ? (
				<Pressable
					accessibilityRole="button"
					onPress={pickBase}
					style={({ pressed }) => [styles.base, pressed && styles.pressed]}
				>
					<Text numberOfLines={1} ellipsizeMode="middle" style={styles.baseText}>
						{t("Compare with {{base}}", { base })}
					</Text>
					<ChevronDown size={14} strokeWidth={2.2} color={color.mutedForeground} />
				</Pressable>
			) : null}
		</View>
	);
};

const FileRow = memo(
	({
		file,
		viewed,
		comments,
		onOpen,
	}: {
		file: ChangedFile;
		/** Whether you've viewed it as it is now. */
		viewed: boolean;
		/** How many comments wait on it. */
		comments: number;
		onOpen: (path: string) => void;
	}) => {
		const { t } = useI18n();
		return (
			<Pressable
				accessibilityRole="button"
				onPress={() => onOpen(file.path)}
				style={({ pressed }) => [styles.row, pressed && styles.pressed]}
			>
				<FileName file={file} />
				{viewed ? (
					<View accessible accessibilityLabel={t("Viewed")}>
						<Check size={15} strokeWidth={2.6} color={color.primary} />
					</View>
				) : null}
				{comments > 0 ? (
					<View
						accessible
						accessibilityLabel={t("{{countText}} comments", {
							count: comments,
							countText: formatNumber(comments),
						})}
						style={styles.comments}
					>
						<MessageSquare size={12} strokeWidth={2} color={color.primary} />
						<Text style={styles.commentCount}>{formatNumber(comments)}</Text>
					</View>
				) : null}
				<FileChange file={file} />
				<Chevron dir="right" size={12} />
			</Pressable>
		);
	}
);
FileRow.displayName = "ChangedFileRow";

const NO_FILES: readonly ChangedFile[] = [];

export const ChangesScreen = ({ navigation, route }: ScreenProps<"Changes">) => {
	const { t } = useI18n();
	const { agent } = route.params;
	const exists = useView((s) => s.view.tables.agent.has(agent));
	const back = { label: t("Back"), onPress: () => navigation.goBack() };
	if (exists) return <ChangesBody agent={agent} back={back} navigation={navigation} />;
	return (
		<View style={styles.screen}>
			<Header title={t("Changes")} back={back} />
			<ConnectionBanner />
			<Text style={styles.gone}>{t("This agent is gone.")}</Text>
		</View>
	);
};

const ChangesBody = ({
	agent,
	back,
	navigation,
}: {
	agent: AgentId;
	back: { label: string; onPress: () => void };
	navigation: ScreenProps<"Changes">["navigation"];
}) => {
	const { t } = useI18n();
	const insets = useSafeAreaInsets();
	const reader = useAgentChanges(agent);
	useReadsChanges(agent, reader);
	const refresh = usePullToRefresh(() => readAgain(reader));
	const title = useView((s) => s.view.tables.agent.get(agent)?.title ?? "");
	const shown = useStore(reader.store, (s) => s.shown);
	const of = useStore(reader.store, (s) => s.shownOf ?? s.of);
	const switching = useStore(reader.store, (s) => s.shownOf !== null && !sameOf(s.of, s.shownOf));
	const changes = shown?.kind === "files" ? shown.changes : null;
	useEffect(() => {
		if (changes) changesComments.judge(agent, changes);
	}, [agent, changes]);

	const list = useStore(changesComments.store, (s) => commentsOf(s, agent));
	const counts = useMemo(() => {
		const found = new Map<string, number>();
		for (const { path } of list) found.set(path, (found.get(path) ?? 0) + 1);
		return found;
	}, [list]);
	const marks = useStore(changesViewed.store, (s) => viewedOf(s, agent));
	const open = useCallback(
		(path: string) => navigation.navigate("ChangedFile", { agent, path }),
		[agent, navigation]
	);
	const renderItem = useCallback<ListRenderItem<ChangedFile>>(
		({ item }) => (
			<FileRow
				file={item}
				viewed={isViewed(marks, item, of)}
				comments={counts.get(item.path) ?? 0}
				onOpen={open}
			/>
		),
		[counts, marks, of, open]
	);
	const files = changes?.files ?? NO_FILES;
	const seen = files.filter((file) => isViewed(marks, file, of)).length;

	return (
		<View style={styles.screen}>
			<Header
				title={t("Changes")}
				back={back}
				subtitle={
					<Text numberOfLines={1} style={styles.subtitle}>
						{title}
					</Text>
				}
			/>
			<ConnectionBanner />
			{shown === null || changes ? (
				<View style={styles.top}>
					{changes ? <Summary changes={changes} reader={reader} seen={seen} /> : null}
					<Comparison reader={reader} changes={changes} />
				</View>
			) : null}
			<ReadError reader={reader} />
			<FlatList
				style={[styles.list, switching && styles.switching]}
				data={files}
				extraData={counts}
				keyExtractor={(file) => file.path}
				renderItem={renderItem}
				initialNumToRender={16}
				refreshControl={refresh}
				contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
				ListEmptyComponent={<InPlace agent={agent} reader={reader} />}
				ListFooterComponent={
					changes && changes.files_total > files.length ? (
						<Text style={styles.rest}>
							{t("The first {{count, number}} of {{total, number}} changed files.", {
								count: files.length,
								total: changes.files_total,
							})}
						</Text>
					) : undefined
				}
			/>
			<GitBar agent={agent} reader={reader} changes={changes} over={list.length > 0} />
			<CommentsBar agent={agent} onShow={open} />
		</View>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	subtitle: { color: color.mutedForeground, fontSize: size.meta, marginTop: 1 },
	gone: { color: color.mutedForeground, fontSize: size.small, padding: 16 },
	top: {
		gap: 10,
		paddingHorizontal: 14,
		paddingVertical: 12,
		borderBottomColor: color.border,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	summary: { gap: 4 },
	line: { flexDirection: "row", alignItems: "center", gap: 6 },
	branch: {
		flexShrink: 1,
		color: color.foregroundStrong,
		fontFamily: font.mono,
		fontSize: size.small,
		fontWeight: "600",
	},
	quiet: { color: color.mutedForeground, fontSize: size.meta },
	total: { color: color.foreground, fontSize: size.meta },
	comparison: { gap: 2 },
	base: {
		minHeight: TOUCH,
		flexDirection: "row",
		alignItems: "center",
		gap: 6,
		paddingHorizontal: 4,
		borderRadius: 6,
	},
	baseText: { flexShrink: 1, color: color.secondaryForeground, fontSize: size.small },
	pressed: { backgroundColor: color.accent },
	list: { flex: 1 },
	switching: { opacity: 0.5 },
	row: {
		minHeight: 52,
		flexDirection: "row",
		alignItems: "center",
		gap: 10,
		paddingHorizontal: 14,
		paddingVertical: 8,
		borderBottomColor: color.rowDivider,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	comments: { flexDirection: "row", alignItems: "center", gap: 3 },
	commentCount: { color: color.primary, fontSize: size.pill, fontVariant: ["tabular-nums"] },
	rest: { color: color.mutedForeground, fontSize: size.meta, padding: 14 },
});
