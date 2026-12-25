// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One changed file's diff. It's asked for only here, so a phone on a slow
// link reads the files it opens and no others. The diff draws as the feed
// draws a file change, in a list of chunks, so a long one mounts only what's
// near the screen, and the code scrolls sideways together while the screen
// stays. Hold a line to comment on it. A line with a comment is tinted, and
// a tap or a hold on it opens the comment. The bar under the diff goes on to
// the next file, so you can review them all without the list in between.

import { useI18n } from "@maxhq/shared/i18n";

import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo } from "react";
import { FlatList, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useStore } from "zustand";

import { extensionOf } from "@maxhq/shared/agent-view/viewer-files";
import type { AgentId, ChangedFile } from "@maxhq/shared/bindings";
import { commentsOf, quotedLines, sitsIn } from "@maxhq/shared/changes/comments";
import { changeStatus, emptyPatchText, noPatchText } from "@maxhq/shared/changes/look";
import type { ChangesReader, HeldPatch } from "@maxhq/shared/changes/reader";
import { nameOf } from "@maxhq/shared/folders/path";
import type { PatchLine } from "@maxhq/shared/timeline/diff";

import type { ScreenProps } from "../../navigation";
import { color, font, size } from "../../theme";
import { ConnectionBanner } from "../../ui/ConnectionBanner";
import { Header } from "../../ui/Header";
import { languageOf } from "../../ui/highlight";
import { PatchChunk, type PatchPick } from "../agent/PatchView";
import { PullSize } from "../pulls/look";
import { codeWidth } from "../viewer/file";
import { CommentsBar } from "./CommentsBar";
import { InPlace, Note, ReadError } from "./InPlace";
import { changesComments } from "./kept";
import { commentsByLine, type DrawnPatch, drawnPatch, spotOf } from "./lines";
import { ReviewBar } from "./ReviewBar";
import { useAgentChanges, useReadsChanges } from "./use-changes";

// The space each side of the code, as a patch's runs have it.
const SIDES = 20;

/** The diff itself. `base` is the branch it's compared with, or null for the last commit. */
const Diff = ({
	agent,
	path,
	base,
	held,
	patch,
	drawn,
}: {
	agent: AgentId;
	path: string;
	base: string | null;
	held: HeldPatch;
	patch: string;
	drawn: DrawnPatch;
}) => {
	const { lines, chunks, columns } = drawn;
	const { t } = useI18n();
	const { fontScale, width: screen } = useWindowDimensions();
	const lang = languageOf(extensionOf(path));
	const list = useStore(changesComments.store, (s) => commentsOf(s, agent));
	const pick = useMemo<PatchPick>(() => {
		const found = commentsByLine(
			lines,
			list.filter((one) => sitsIn(one, path, held))
		);
		const edit = (line: PatchLine): boolean => {
			const comment = found.get(line);
			if (comment) changesComments.edit(agent, comment.id);
			return comment !== undefined;
		};
		return {
			marked: new Set(found.keys()),
			onTap: edit,
			onHold: (first, last) => {
				void Haptics.selectionAsync();
				if (edit(first)) return;
				const [a, b] = [spotOf(first), spotOf(last)];
				const quoted = a && b && quotedLines(patch, a, b);
				if (!quoted) return;
				const { from, stamp, against } = held;
				changesComments.begin(agent, { ...quoted, path, base, from, stamp, against });
			},
		};
	}, [agent, base, held, lines, list, patch, path]);
	const renderItem = useCallback(
		({ item }: { item: readonly PatchLine[] }) => (
			<PatchChunk lines={item} lang={lang} pick={pick} />
		),
		[lang, pick]
	);
	// The least the code is wide, so it stays put as chunks come and go.
	const width = Math.max(screen, codeWidth(columns, size.tiny * fontScale) + SIDES);
	return (
		<>
			<Text style={styles.hint}>{t("Hold a line to comment on it.")}</Text>
			<ScrollView horizontal style={styles.fill} showsHorizontalScrollIndicator={false}>
				<FlatList
					style={{ minWidth: width }}
					data={chunks}
					// Chunks have no identity but their place in the patch.
					keyExtractor={(_, index) => String(index)}
					renderItem={renderItem}
					contentContainerStyle={styles.code}
					initialNumToRender={2}
					maxToRenderPerBatch={2}
					windowSize={5}
				/>
			</ScrollView>
		</>
	);
};

/** The file's diff, or a line that says why there's none. */
const FileBody = ({
	agent,
	file,
	base,
	reader,
}: {
	agent: AgentId;
	file: ChangedFile;
	base: string | null;
	reader: ChangesReader;
}) => {
	const { t } = useI18n();
	const held = useStore(reader.store, (s) => s.patches.get(file.path));
	const error = useStore(reader.store, (s) => s.patchError);
	const patch = held?.patch ?? null;
	const drawn = useMemo(() => (patch === null ? null : drawnPatch(patch)), [patch]);
	if (file.binary) return <Note text={noPatchText("binary")} />;
	if (!held)
		return error === null ? (
			<Note text={t("Reading the diff…")} />
		) : (
			<Note
				text={t("Couldn't read the diff. {{reason}}", { reason: error })}
				onRetry={reader.refresh}
			/>
		);
	if (held.missing) return <Note text={noPatchText(held.missing)} />;
	if (patch === null || !drawn || drawn.lines.length === 0)
		return <Note text={emptyPatchText(file)} />;
	return (
		<Diff agent={agent} path={file.path} base={base} held={held} patch={patch} drawn={drawn} />
	);
};

export const ChangedFileScreen = ({ navigation, route }: ScreenProps<"ChangedFile">) => {
	const { t } = useI18n();
	const { agent, path } = route.params;
	const reader = useAgentChanges(agent);
	useReadsChanges(agent, reader, true);
	// Only the open file's patch is read.
	useEffect(() => {
		reader.want([path]);
		return () => reader.want([]);
	}, [path, reader]);
	const shown = useStore(reader.store, (s) => s.shown);
	const of = useStore(reader.store, (s) => s.shownOf ?? s.of);
	const changes = shown?.kind === "files" ? shown.changes : null;
	const file = changes?.files.find((one) => one.path === path);
	useEffect(() => {
		if (changes) changesComments.judge(agent, changes);
	}, [agent, changes]);
	const commented = useStore(changesComments.store, (s) => commentsOf(s, agent).length > 0);
	const show = (next: string) => navigation.navigate("ChangedFile", { agent, path: next });

	return (
		<View style={styles.screen}>
			<Header
				title={nameOf(path)}
				back={{ label: t("Back"), onPress: () => navigation.goBack() }}
				subtitle={
					<Text numberOfLines={1} ellipsizeMode="head" style={styles.path}>
						{path}
					</Text>
				}
			/>
			<ConnectionBanner />
			{file ? (
				<View style={styles.meta}>
					<Text style={[styles.status, file.conflict && styles.conflict]}>
						{changeStatus(file)}
					</Text>
					<PullSize pull={file} />
					{file.from ? (
						<Text numberOfLines={1} ellipsizeMode="head" style={styles.from}>
							{t("moved from {{from}}", { from: file.from })}
						</Text>
					) : null}
				</View>
			) : null}
			<ReadError reader={reader} />
			<View style={styles.fill}>
				{file && changes ? (
					<FileBody
						key={path}
						agent={agent}
						file={file}
						base={changes.base}
						reader={reader}
					/>
				) : changes ? (
					<Note text={noPatchText("same")} />
				) : (
					<ScrollView>
						<InPlace agent={agent} reader={reader} />
					</ScrollView>
				)}
			</View>
			{file && changes ? (
				<ReviewBar
					agent={agent}
					files={changes.files}
					file={file}
					of={of}
					over={commented}
					onShow={show}
				/>
			) : null}
			<CommentsBar agent={agent} onShow={show} />
		</View>
	);
};

const styles = StyleSheet.create({
	screen: { flex: 1, backgroundColor: color.background },
	fill: { flex: 1 },
	code: { paddingTop: 8, paddingBottom: 16 },
	path: {
		color: color.mutedForeground,
		fontFamily: font.mono,
		fontSize: size.pill,
		marginTop: 1,
	},
	meta: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		paddingHorizontal: 14,
		paddingVertical: 8,
		borderBottomColor: color.border,
		borderBottomWidth: StyleSheet.hairlineWidth,
	},
	status: { color: color.secondaryForeground, fontSize: size.meta },
	conflict: { color: color.errorText },
	from: { flex: 1, color: color.mutedForeground, fontSize: size.meta },
	hint: {
		paddingHorizontal: 14,
		paddingVertical: 6,
		color: color.mutedForeground,
		fontSize: size.tiny,
	},
});
