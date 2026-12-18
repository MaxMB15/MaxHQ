// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A changed file's two parts in a row, the same in the list, in the commit
// sheet and among the files that go back with a conversation: its name over
// its folder, and how it changed over its counts.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text, View } from "react-native";

import type { ChangedFile } from "@maxhq/shared/bindings";
import { changeStatus } from "@maxhq/shared/changes/look";

import { color, font, size } from "../../theme";
import { PullSize } from "../pulls/look";

/** The file's name, its folder, and where it moved from. */
export const FileName = ({
	file,
	note,
}: {
	file: Pick<ChangedFile, "path" | "status" | "from">;
	note?: string;
}) => {
	const { t } = useI18n();
	const cut = file.path.lastIndexOf("/") + 1;
	const folder = file.path.slice(0, Math.max(0, cut - 1));
	return (
		<View style={styles.words}>
			<Text
				numberOfLines={1}
				ellipsizeMode="middle"
				style={[styles.name, file.status === "removed" && styles.removed]}
			>
				{file.path.slice(cut)}
			</Text>
			{folder ? (
				<Text numberOfLines={1} ellipsizeMode="head" style={styles.folder}>
					{folder}
				</Text>
			) : null}
			{file.from ? (
				<Text numberOfLines={1} ellipsizeMode="head" style={styles.folder}>
					{t("moved from {{from}}", { from: file.from })}
				</Text>
			) : null}
			{note ? <Text style={styles.note}>{note}</Text> : null}
		</View>
	);
};

/** How the file changed, and its added and removed lines. */
export const FileChange = ({ file }: { file: ChangedFile }) => {
	useI18n();
	return (
		<View style={styles.change}>
			<Text style={[styles.status, file.conflict && styles.conflict]}>
				{changeStatus(file)}
			</Text>
			<PullSize pull={file} />
		</View>
	);
};

const styles = StyleSheet.create({
	words: { flex: 1, minWidth: 0, gap: 1 },
	name: { color: color.foreground, fontFamily: font.mono, fontSize: size.small },
	removed: { textDecorationLine: "line-through" },
	folder: { color: color.mutedForeground, fontFamily: font.mono, fontSize: size.pill },
	note: { color: color.mutedForeground, fontSize: size.meta },
	change: { alignItems: "flex-end", gap: 1 },
	status: { color: color.mutedForeground, fontSize: size.pill },
	conflict: { color: color.errorText },
});
