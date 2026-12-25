// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The paperclip, and the photos, videos and files it added, in a row above
// the field, each with its picture or a file's mark, its name, a spinner while
// it gets ready on the agent's device, and an X that takes it out. A video
// says how long and how large it is. One that uploads says how far it has
// got under its name, and one that couldn't get ready shows in red with
// why. What you picked that's still on its way, such as a video coming
// from iCloud, holds a place at the end, and its X stops waiting for it.

import { useI18n } from "@maxhq/shared/i18n";

import { previewOf } from "@maxhq/shared/agent-view/pictures";
import { isVideo } from "@maxhq/shared/agent-view/viewer-files";
import { fittedNote } from "@maxhq/shared/composer/images";
import { type StagedFile, uploadText, videoText } from "@maxhq/shared/composer/staging";
import { fileLabel, middleTruncate } from "@maxhq/shared/pills/label";
import { memo, type ReactNode } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { color, radius, size, TOUCH } from "../../theme";
import { Spinner } from "../../ui/Dot";
import { File as FileGlyph, Film, Paperclip } from "../../ui/glyphs";
import { Close } from "../../ui/Icon";

const FACE = 36;
const CLIP = 32;

// One place in the strip: a face, some words, a spinner while it waits, and an X.
const Tile = ({
	face,
	children,
	waits,
	tall = false,
	failed = false,
	remove,
	disabled = false,
	onRemove,
}: {
	face: ReactNode;
	children: ReactNode;
	waits: boolean;
	/** Whether it keeps room for a line more, so it stays as tall when its upload ends. */
	tall?: boolean;
	failed?: boolean;
	/** What a screen reader calls the X. */
	remove: string;
	disabled?: boolean;
	onRemove: () => void;
}) => (
	<View style={[styles.file, tall && styles.tall, failed && styles.failedFile]}>
		{face}
		<View style={styles.words}>{children}</View>
		{waits ? <Spinner tone={color.mutedForeground} /> : null}
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={remove}
			accessibilityState={{ disabled }}
			disabled={disabled}
			onPress={onRemove}
			hitSlop={(TOUCH - 28) / 2}
			style={({ pressed }) => [styles.remove, pressed && styles.pressed]}
		>
			<Close size={12} />
		</Pressable>
	</View>
);

const Staged = memo(
	({
		file,
		number,
		disabled,
		onRemove,
	}: {
		file: StagedFile;
		/** Its number among the pasted pictures, for its label. */
		number: number | undefined;
		disabled: boolean;
		onRemove: (key: string) => void;
	}) => {
		const { t } = useI18n();
		const name = middleTruncate(
			fileLabel(
				{ name: file.ref?.name ?? file.name, kind: file.ref?.kind ?? file.kind },
				number
			)
		);
		const face = (file.ref && previewOf(file.ref)) ?? file.preview;
		const failed = file.state === "failed";
		const video = isVideo(file);
		const going = uploadText(file) ?? fittedNote(file.ref?.fitted);
		const lines = failed ? [] : [video ? videoText(file) : null, going];
		const Glyph = video ? Film : FileGlyph;
		return (
			<Tile
				face={
					face ? (
						<Image
							source={{ uri: face }}
							style={styles.face}
							accessibilityIgnoresInvertColors
						/>
					) : (
						<View style={[styles.face, styles.mark]}>
							<Glyph size={16} strokeWidth={1.8} color={color.mutedForeground} />
						</View>
					)
				}
				waits={file.state === "staging"}
				tall={video}
				failed={failed}
				remove={t("Remove {{name}}", { name })}
				disabled={disabled}
				onRemove={() => onRemove(file.key)}
			>
				<Text style={styles.name} numberOfLines={1}>
					{name}
				</Text>
				{failed ? (
					<Text style={styles.error} numberOfLines={2}>
						{file.error ?? t("Couldn't get it ready")}
					</Text>
				) : null}
				{lines.map((line, index) =>
					line ? (
						<Text key={index} style={styles.going} numberOfLines={1}>
							{line}
						</Text>
					) : null
				)}
			</Tile>
		);
	}
);
Staged.displayName = "Staged";

/** A round button in the row under the words, such as the paperclip or Stop. */
export const RowButton = ({
	label,
	disabled = false,
	onPress,
	children,
}: {
	label: string;
	disabled?: boolean;
	onPress: () => void;
	children: ReactNode;
}) => (
	<Pressable
		accessibilityRole="button"
		accessibilityLabel={label}
		accessibilityState={{ disabled }}
		disabled={disabled}
		onPress={onPress}
		hitSlop={(TOUCH - CLIP) / 2}
		style={({ pressed }) => [styles.clip, pressed && styles.pressed, disabled && styles.off]}
	>
		{children}
	</Pressable>
);

/** The paperclip, which adds photos, videos and files. */
export const AttachClip = ({ disabled, onPress }: { disabled: boolean; onPress: () => void }) => {
	const { t } = useI18n();
	return (
		<RowButton label={t("Attach")} disabled={disabled} onPress={onPress}>
			<Paperclip size={18} strokeWidth={1.8} color={color.mutedForeground} />
		</RowButton>
	);
};

/** The files in the strip, in the order you added them. */
export const AttachStrip = ({
	files,
	numbers,
	disabled,
	onRemove,
	onStopWaiting,
}: {
	files: readonly StagedFile[];
	numbers: ReadonlyMap<string, number>;
	/** Whether the X's wait, such as while the message sends. */
	disabled: boolean;
	onRemove: (key: string) => void;
	/** Stops waiting for what you picked, while the strip holds a place for it, or null. */
	onStopWaiting: (() => void) | null;
}) => {
	const { t } = useI18n();
	if (files.length === 0 && !onStopWaiting) return null;
	return (
		<ScrollView
			horizontal
			showsHorizontalScrollIndicator={false}
			keyboardShouldPersistTaps="handled"
			contentContainerStyle={styles.row}
		>
			{files.map((file) => (
				<Staged
					key={file.key}
					file={file}
					number={numbers.get(file.key)}
					disabled={disabled}
					onRemove={onRemove}
				/>
			))}
			{onStopWaiting ? (
				<Tile
					face={null}
					waits
					remove={t("Cancel")}
					disabled={disabled}
					onRemove={onStopWaiting}
				>
					<Text accessibilityLiveRegion="polite" style={styles.waiting}>
						{t("Getting it ready")}
					</Text>
				</Tile>
			) : null}
		</ScrollView>
	);
};

const styles = StyleSheet.create({
	clip: {
		width: CLIP,
		height: CLIP,
		marginLeft: -6,
		borderRadius: CLIP / 2,
		alignItems: "center",
		justifyContent: "center",
	},
	off: { opacity: 0.4 },
	row: { gap: 6 },
	file: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		maxWidth: 220,
		paddingLeft: 4,
		paddingRight: 4,
		paddingVertical: 4,
		borderRadius: radius.md,
		borderWidth: StyleSheet.hairlineWidth,
		borderColor: color.input,
		backgroundColor: color.secondary,
	},
	tall: { minHeight: 52 },
	failedFile: { borderColor: color.destructive },
	face: { width: FACE, height: FACE, borderRadius: radius.sm },
	mark: { alignItems: "center", justifyContent: "center", backgroundColor: color.accent },
	words: { flexShrink: 1, minWidth: 0 },
	// As tall as a file's face, so the strip keeps its height once the file takes the place.
	waiting: {
		height: FACE,
		paddingLeft: 6,
		color: color.mutedForeground,
		fontSize: size.meta,
		lineHeight: FACE,
	},
	name: { color: color.foreground, fontSize: size.meta },
	error: { color: color.errorText, fontSize: size.tiny },
	going: { color: color.mutedForeground, fontSize: size.tiny, fontVariant: ["tabular-nums"] },
	remove: {
		width: 28,
		height: 28,
		borderRadius: 14,
		alignItems: "center",
		justifyContent: "center",
	},
	pressed: { backgroundColor: color.accent },
});
