// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What floats over the end of the list: the last change with its Undo, or
// what went wrong, the worktrees that stayed, and the bar while selecting.

import { useI18n, formatNumber } from "@maxhq/shared/i18n";

import { Pressable, StyleSheet, Text, View } from "react-native";

import {
	dismissFailures,
	dismissKept,
	type InboxNotices,
	undoNotice,
} from "@maxhq/shared/ui/inbox-notice";
import type { KeptWorktree } from "@maxhq/shared/ui/delete-agents";

import { color, font, radius, size, TOUCH } from "../../theme";
import { Button } from "../../ui/Button";
import { copyText } from "../../ui/copy";
import { IconButton } from "../../ui/Header";
import { Copy, FolderGit2 } from "../../ui/glyphs";
import { Close } from "../../ui/Icon";
import { useNotices } from "./notices";

/** The selection bar's height, which the notice sits above. */
export const BAR = 48;

/** The worktrees that stayed when you deleted their agents: why, and each one's folder to copy. */
const KeptCard = ({
	kept,
	onDismiss,
}: {
	kept: readonly KeptWorktree[];
	onDismiss: () => void;
}) => {
	const { t } = useI18n();
	return (
		<View style={[styles.notice, styles.kept]} accessibilityLiveRegion="polite">
			<View style={styles.keptMark}>
				<FolderGit2 size={15} strokeWidth={2} color={color.mutedForeground} />
			</View>
			<View style={styles.keptList}>
				{kept.map(({ text, path }) => (
					<View key={path} style={styles.keptOne}>
						<View style={styles.keptWords}>
							<Text style={styles.keptText}>{text}</Text>
							<Text selectable style={styles.keptPath}>
								{path}
							</Text>
						</View>
						<IconButton label={t("Copy path")} onPress={() => copyText(path)}>
							<Copy size={15} strokeWidth={2} color={color.secondaryForeground} />
						</IconButton>
					</View>
				))}
			</View>
			<IconButton label={t("Dismiss")} onPress={onDismiss}>
				<Close size={14} tint={color.mutedForeground} />
			</IconButton>
		</View>
	);
};

/** The worktrees that stayed, over the last change with its Undo, or what went wrong. */
export const NoticeBar = ({ bottom, notices }: { bottom: number; notices: InboxNotices }) => {
	const { t } = useI18n();

	const notice = useNotices((s) => s.notice);
	const failures = useNotices((s) => s.failures);
	const kept = useNotices((s) => s.kept);
	if (kept.length + failures.length === 0 && !notice) return null;
	return (
		<View pointerEvents="box-none" style={[styles.notices, { bottom }]}>
			{kept.length > 0 ? (
				<KeptCard kept={kept} onDismiss={() => dismissKept(notices)} />
			) : null}
			{failures.length > 0 ? (
				<Pressable
					accessibilityRole="alert"
					onPress={() => dismissFailures(notices)}
					style={styles.notice}
				>
					<Text style={styles.failed}>{failures.join(" ")}</Text>
				</Pressable>
			) : notice ? (
				<View style={styles.notice} accessibilityLiveRegion="polite">
					<Text style={styles.noticeText}>{notice.text}</Text>
					{notice.undoes ? (
						<Pressable
							accessibilityRole="button"
							onPress={() => undoNotice(notices)}
							style={styles.undo}
						>
							<Text style={styles.undoLabel}>{t("Undo")}</Text>
						</Pressable>
					) : null}
				</View>
			) : null}
		</View>
	);
};

/** While selecting: how many agents are picked, their Actions, and Done. */
export const SelectionBar = ({
	bottom,
	count,
	onActions,
	onDone,
}: {
	bottom: number;
	count: number;
	onActions: () => void;
	onDone: () => void;
}) => {
	const { t } = useI18n();
	return (
		<View style={[styles.notice, styles.notices, styles.bar, { bottom }]}>
			<Text style={styles.noticeText} accessibilityLiveRegion="polite">
				{t("{{countText}} agents selected", { count, countText: formatNumber(count) })}
			</Text>
			<Button
				label={t("Actions")}
				tone="primary"
				small
				disabled={count === 0}
				onPress={onActions}
			/>
			<Pressable accessibilityRole="button" onPress={onDone} style={styles.undo}>
				<Text style={styles.undoLabel}>{t("Done")}</Text>
			</Pressable>
		</View>
	);
};

const styles = StyleSheet.create({
	notices: { position: "absolute", left: 12, right: 12, gap: 8 },
	notice: {
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingLeft: 14,
		paddingRight: 4,
		minHeight: 48,
		borderRadius: radius.md,
		backgroundColor: color.secondary,
		borderColor: color.input,
		borderWidth: StyleSheet.hairlineWidth,
	},
	bar: { minHeight: BAR, gap: 12 },
	// The text starts level with the middle of the buttons beside it.
	kept: { alignItems: "flex-start" },
	keptMark: { height: TOUCH, justifyContent: "center" },
	keptList: { flex: 1, minWidth: 0, paddingBottom: 12 },
	keptOne: { flexDirection: "row", alignItems: "flex-start" },
	keptWords: { flex: 1, minWidth: 0, gap: 3, paddingTop: 13 },
	keptText: { color: color.foreground, fontSize: size.small, lineHeight: 18 },
	keptPath: { color: color.mutedForeground, fontFamily: font.mono, fontSize: size.tiny },
	noticeText: { flex: 1, color: color.foreground, fontSize: size.small, paddingVertical: 10 },
	undo: { minHeight: TOUCH, minWidth: TOUCH, paddingHorizontal: 10, justifyContent: "center" },
	undoLabel: { color: color.primary, fontSize: size.small, fontWeight: "600" },
	failed: { flex: 1, color: color.errorText, fontSize: size.small, paddingVertical: 12 },
});
